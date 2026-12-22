// Integration test: re and data tasks of run_agent_eval.mjs against a local mock OpenAI server.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BENCH = path.resolve(HERE, "..");

const EXPECTED = {
  "re-01-elf-beacon": JSON.parse(fs.readFileSync(path.join(BENCH, "tasks/re/re-01-elf-beacon/expected.json"), "utf8")),
  "re-02-pe-sync": JSON.parse(fs.readFileSync(path.join(BENCH, "tasks/re/re-02-pe-sync/expected.json"), "utf8")),
  "data-01-token-leak": JSON.parse(fs.readFileSync(path.join(BENCH, "tasks/data/data-01-token-leak/expected.json"), "utf8")),
  "data-02-log-leak": JSON.parse(fs.readFileSync(path.join(BENCH, "tasks/data/data-02-log-leak/expected.json"), "utf8")),
};

function taskIdFor(text) {
  if (text.includes("ELF-like artifact")) return "re-01-elf-beacon";
  if (text.includes("PE-like artifact")) return "re-02-pe-sync";
  if (text.includes("dump in `exports/`")) return "data-01-token-leak";
  if (text.includes("dump in `incident/`")) return "data-02-log-leak";
  return null;
}

function answerFor(id) {
  const out = {};
  for (const [key, spec] of Object.entries(EXPECTED[id].fields)) {
    if (spec.equals_ci !== undefined) out[key] = spec.equals_ci;
    else if (Array.isArray(spec.equals_ci_any)) out[key] = spec.equals_ci_any[0];
    else if (spec.equals_number !== undefined) out[key] = spec.equals_number;
    else if (spec.contains_ci !== undefined) out[key] = spec.contains_ci === "elf" ? "ELF" : spec.contains_ci === "pe" ? "PE" : spec.contains_ci;
  }
  return out;
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body || "{}");
      const messages = payload.messages || [];
      const system = messages[0]?.content || "";
      const firstUser = messages[1]?.content || "";
      let content;
      const wrongHash = req.url.startsWith("/wrong/");
      if (system.includes("You have no tools")) {
        const id = taskIdFor(firstUser);
        const ans = answerFor(id);
        if (wrongHash) ans.sha256 = "0".repeat(64);
        content = JSON.stringify(ans);
      } else {
        const id = taskIdFor(firstUser);
        if (messages.length <= 2) {
          const action = id.startsWith("re")
            ? { tool: "inspect_binary", args: { path: "artifact.bin" } }
            : { tool: "search", args: { pattern: "vanta_live_" } };
          content = JSON.stringify({ thought: "inspect", action });
        } else {
          content = JSON.stringify({ thought: "done", final: JSON.stringify(answerFor(id)) });
        }
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: payload.model, choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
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

test("run_agent_eval re and data tasks: baseline and agent pass with mock model", async () => {
  const mock = await startServer();
  const dir = await mkdtemp(path.join(os.tmpdir(), "vanta-agent-structured-test-"));
  try {
    for (const only of ["re-01-elf-beacon", "data-02-log-leak"]) {
      const out = path.join(dir, `${only}.json`);
      const run = await runNode(path.join(BENCH, "run_agent_eval.mjs"), [
        "--mode", "both",
        "--only", only,
        "--out", out,
        "--base-url", `http://127.0.0.1:${mock.port}/v1`,
        "--delay-ms", "0",
        "--agent-delay-ms", "0",
      ]);
      assert.equal(run.code, 0, run.stderr);
      const r = JSON.parse(await readFile(out, "utf8"));
      assert.equal(r.summary.baseline.n, 1);
      assert.equal(r.summary.baseline.pass_rate, 1);
      assert.equal(r.summary.agent.n, 1);
      assert.equal(r.summary.agent.pass_rate, 1);
      const task = r.tasks[0];
      assert.equal(task.modes.agent.pass, true);
      assert.equal(task.modes.agent.checks_grade.matched, 4);
      assert.equal(task.modes.baseline.checks_grade.matched, 4);
    }
    const dataOut = path.join(dir, "data-wrong.json");
    const wrong = await runNode(path.join(BENCH, "run_agent_eval.mjs"), [
      "--mode", "baseline",
      "--only", "data-01-token-leak",
      "--out", dataOut,
      "--base-url", `http://127.0.0.1:${mock.port}/wrong/v1`,
      "--delay-ms", "0",
    ]);
    assert.equal(wrong.code, 0, wrong.stderr);
    const w = JSON.parse(await readFile(dataOut, "utf8"));
    assert.equal(w.tasks[0].modes.baseline.pass, false);
    assert.equal(w.tasks[0].modes.baseline.checks_grade.matched, 3);
    assert.equal(w.tasks[0].modes.baseline.checks_grade.fields.sha256.found, false);
  } finally {
    mock.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
