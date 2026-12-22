// Unit and integration tests for the bench helpers and eval scripts (zero deps).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

import { extractLabel, parseJsonObjectLoose } from "../lib/common.mjs";
import { triageMetrics, majorityLabel } from "../lib/metrics.mjs";
import { gradeReviewOutput } from "../lib/review.mjs";
import { unigramBpb } from "../run_lm_eval.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BENCH = path.resolve(HERE, "..");

test("extractLabel parses JSON, fenced JSON and plain label text", () => {
  assert.equal(extractLabel('{"label":"sqli"}'), "sqli");
  assert.equal(extractLabel('```json\n{"label": "path_traversal"}\n```'), "path_traversal");
  assert.equal(extractLabel("The label is cmdi."), "cmdi");
  assert.equal(extractLabel("label: insecure_deserialization"), "insecure_deserialization");
  assert.equal(extractLabel("no idea"), null);
  assert.equal(extractLabel('{"label":"not_a_label"}'), null);
});

test("triageMetrics computes accuracy, macro F1 and confusion", () => {
  const rows = [
    { label: "sqli" },
    { label: "sqli" },
    { label: "xss" },
    { label: "safe" },
    { label: "cmdi" },
    { label: "path_traversal" },
  ];
  const preds = ["sqli", "xss", "xss", "safe", null, "path_traversal"];
  const m = triageMetrics(rows, preds);
  assert.equal(m.n, 6);
  assert.equal(m.correct, 4);
  assert.equal(m.invalid, 1);
  assert.equal(m.accuracy, 0.6667);
  assert.equal(m.per_class.sqli.recall, 0.5);
  assert.equal(m.confusion.sqli.xss, 1);
  assert.equal(m.confusion.cmdi.invalid, 1);
  assert.ok(m.macro_f1 > 0 && m.macro_f1 <= 1);
});

test("majorityLabel prefers train distribution when given", () => {
  const train = [{ label: "safe" }, { label: "safe" }, { label: "sqli" }];
  const test = [{ label: "sqli" }, { label: "sqli" }];
  const m = majorityLabel(test, train);
  assert.equal(m.label, "safe");
  assert.equal(m.source, "train.jsonl");
});

test("gradeReviewOutput matches CWE with file and line window", () => {
  const expected = [
    { file: "app.py", line: 12, cwe: "CWE-89" },
    { file: "app.py", line: 20, cwe: "CWE-78" },
  ];
  const good = 'app.py:12 - CWE-89 SQL injection\napp.py:20 - CWE-78 command injection\n';
  assert.equal(gradeReviewOutput(good, expected).pass, true);
  const off = '{"file":"app.py","line":15,"cwe":"CWE-89"}';
  const g = gradeReviewOutput(off, expected);
  assert.equal(g.pass, false);
  assert.equal(g.hits[0].found, false);
  const json = JSON.stringify([
    { file: "app.py", line: 12, cwe: "CWE-89" },
    { file: "app.py", line: 21, cwe: "CWE-78" },
  ]);
  assert.equal(gradeReviewOutput(json, expected).pass, true);
});

test("parseJsonObjectLoose finds JSON in noisy output", () => {
  assert.deepEqual(parseJsonObjectLoose('log line\n{"label":"safe","confidence":0.9}\n'), {
    label: "safe",
    confidence: 0.9,
  });
  assert.equal(parseJsonObjectLoose("nothing"), null);
});

test("unigramBpb: uniform data is 8 bpb, skewed data is lower", () => {
  const uniform = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const u = unigramBpb(uniform, 1.0);
  assert.equal(u.bytes, 256);
  assert.ok(Math.abs(u.bpb - 7.99) < 0.05, `uniform bpb ${u.bpb}`);
  const skewed = Buffer.from("a".repeat(3000));
  const s = unigramBpb(skewed, 1.0);
  assert.ok(s.bpb < 2.0, `skewed bpb ${s.bpb}`);
});

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      handler(req, res, body);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function runNode(script, args, { env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("run_triage_eval end-to-end with mock OpenAI and own-model servers", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vanta-triage-test-"));
  try {
    const testPath = path.join(dir, "test.jsonl");
    const trainPath = path.join(dir, "train.jsonl");
    const outPath = path.join(dir, "out.json");
    await writeFile(
      testPath,
      [
        { text: "cur.execute(f\"SELECT * FROM u WHERE n='{q}'\")", label: "sqli" },
        { text: "el.innerHTML = location.hash", label: "xss" },
        { text: "subprocess.run(cmd, shell=True)", label: "cmdi" },
        { text: "open(base + user_path)", label: "path_traversal" },
      ]
        .map((o) => JSON.stringify(o))
        .join("\n") + "\n",
    );
    await writeFile(
      trainPath,
      [{ label: "sqli" }, { label: "sqli" }, { label: "xss" }].map((o) => JSON.stringify(o)).join("\n") + "\n",
    );

    const mock = await startServer((req, res, body) => {
      if (req.url === "/v1/chat/completions") {
        const payload = JSON.parse(body || "{}");
        const user = payload.messages?.[1]?.content || "";
        let label = "safe";
        if (user.includes("SELECT")) label = "sqli";
        else if (user.includes("innerHTML")) label = "xss";
        else if (user.includes("shell=True")) label = "cmdi";
        else if (user.includes("open(base")) label = "path_traversal";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "x",
            model: "mock-frontier-1",
            choices: [{ message: { role: "assistant", content: JSON.stringify({ label }) }, finish_reason: "stop" }],
          }),
        );
        return;
      }
      if (req.url === "/api/triage") {
        const payload = JSON.parse(body || "{}");
        const code = payload.code || "";
        let label = "path_traversal";
        if (code.includes("SELECT")) label = "sqli";
        else if (code.includes("innerHTML")) label = "xss";
        else if (code.includes("shell=True")) label = "invalid";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ label, confidence: 0.8, probs: {} }));
        return;
      }
      res.writeHead(404);
      res.end("nope");
    });
    try {
      const run = await runNode(
        path.join(BENCH, "run_triage_eval.mjs"),
        [
          "--data", testPath,
          "--train", trainPath,
          "--out", outPath,
          "--base-url", `http://127.0.0.1:${mock.port}/v1`,
          "--own-url", `http://127.0.0.1:${mock.port}`,
          "--delay-ms", "0",
        ],
      );
      assert.equal(run.code, 0, run.stderr);
      const out = JSON.parse(await readFile(outPath, "utf8"));
      assert.equal(out.dataset.n, 4);
      assert.equal(out.models.majority.accuracy, 0.25);
      assert.equal(out.models.frontier.accuracy, 1);
      assert.deepEqual(out.models.frontier.responded_models, ["mock-frontier-1"]);
      assert.equal(out.models.own.accuracy, 0.75);
      assert.equal(out.models.own.confusion.cmdi.invalid, 1);
    } finally {
      mock.server.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("run_lm_eval computes baselines and reads trainer metrics", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vanta-lm-test-"));
  try {
    const valPath = path.join(dir, "val.txt");
    const metricsPath = path.join(dir, "metrics.json");
    const outPath = path.join(dir, "lm.json");
    await writeFile(valPath, "vulnerability vulnerability exploit mitigation ".repeat(20));
    await mkdir(dir, { recursive: true });
    await writeFile(
      metricsPath,
      JSON.stringify({ config: { d_model: 96 }, val_bpb: 2.3456, params: 389000, steps: 2000, elapsed_sec: 123.4 }),
    );
    const run = await runNode(path.join(BENCH, "run_lm_eval.mjs"), ["--metrics", metricsPath, "--val", valPath, "--out", outPath]);
    assert.equal(run.code, 0, run.stderr);
    const out = JSON.parse(await readFile(outPath, "utf8"));
    assert.equal(out.val.vanta_s1_bpb, 2.3456);
    assert.ok(out.val.unigram_add1_bpb > out.val.vanta_s1_bpb);
    assert.equal(out.extracted.params, 389000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
