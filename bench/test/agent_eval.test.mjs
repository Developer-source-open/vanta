// Integration test: baseline mode of run_agent_eval.mjs against a local mock OpenAI server.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BENCH = path.resolve(HERE, "..");

const SLUGIFY_SOLUTION = [
  "```rust",
  "pub fn slugify(input: &str) -> String {",
  "    let mut out = String::new();",
  "    let mut pending = false;",
  "    for ch in input.chars() {",
  "        if ch.is_ascii_alphanumeric() {",
  "            if pending && !out.is_empty() { out.push('-'); }",
  "            pending = false;",
  "            out.push(ch.to_ascii_lowercase());",
  "        } else {",
  "            pending = true;",
  "        }",
  "    }",
  "    out",
  "}",
  "```",
].join("\n");

const REVIEW_ANSWER = JSON.stringify([
  { file: "loader.py", line: 10, cwe: "CWE-502", evidence: "pickle.loads on request body" },
  { file: "loader.py", line: 16, cwe: "CWE-918", evidence: "requests.get with user URL" },
]);

function startServer() {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body || "{}");
      seen.push(payload.model);
      const user = payload.messages?.[1]?.content || "";
      const content = user.includes("parse_duration") || user.includes("header_value") || user.includes("normalize_rel_path")
        ? "```rust\n// not implemented\n```"
        : user.includes("Review these files")
          ? REVIEW_ANSWER
          : SLUGIFY_SOLUTION;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "mock", model: "mock-model", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, seen }));
  });
}

function runNode(script, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("run_agent_eval baseline: coding pass/fail and review pass with mock model", async () => {
  const mock = await startServer();
  const dir = await mkdtemp(path.join(os.tmpdir(), "vanta-agent-eval-test-"));
  try {
    const codingOut = path.join(dir, "coding.json");
    const coding = await runNode(path.join(BENCH, "run_agent_eval.mjs"), [
      "--mode", "baseline",
      "--only", "coding-01-slugify",
      "--out", codingOut,
      "--base-url", `http://127.0.0.1:${mock.port}/v1`,
      "--delay-ms", "0",
    ]);
    assert.equal(coding.code, 0, coding.stderr);
    const c = JSON.parse(await readFile(codingOut, "utf8"));
    assert.equal(c.summary.baseline.n, 1);
    assert.equal(c.summary.baseline.pass_rate, 1);
    assert.equal(c.tasks[0].modes.baseline.pass, true);
    assert.equal(c.tasks[0].modes.baseline.grade_stage, "pass");

    const reviewOut = path.join(dir, "review.json");
    const review = await runNode(path.join(BENCH, "run_agent_eval.mjs"), [
      "--mode", "baseline",
      "--only", "review-04-py-deser-ssrf",
      "--out", reviewOut,
      "--base-url", `http://127.0.0.1:${mock.port}/v1`,
      "--delay-ms", "0",
    ]);
    assert.equal(review.code, 0, review.stderr);
    const r = JSON.parse(await readFile(reviewOut, "utf8"));
    assert.equal(r.summary.baseline.pass_rate, 1);
    assert.equal(r.tasks[0].modes.baseline.review_grade.matched, 2);

    // Sanity: a wrong answer must fail. Mock returns a non-working stub for other coding tasks.
    const wrongOut = path.join(dir, "wrong.json");
    const wrong = await runNode(path.join(BENCH, "run_agent_eval.mjs"), [
      "--mode", "baseline",
      "--only", "coding-02-parse-duration",
      "--out", wrongOut,
      "--base-url", `http://127.0.0.1:${mock.port}/v1`,
      "--delay-ms", "0",
    ]);
    assert.equal(wrong.code, 0, wrong.stderr);
    const w = JSON.parse(await readFile(wrongOut, "utf8"));
    assert.equal(w.summary.baseline.passed, 0);
    assert.equal(w.tasks[0].modes.baseline.pass, false);
  } finally {
    mock.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
