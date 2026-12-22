import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_UNCENSORED_MODEL } from "../lib/providers.mjs";

const BIN = fileURLToPath(new URL("../bin/vanta.mjs", import.meta.url));

function runCli(args, { cwd, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function makeWorkspace(t, { scope = true } = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "vanta-cli-"));
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  fs.mkdirSync(path.join(ws, "src"), { recursive: true });
  fs.writeFileSync(path.join(ws, "app.js"), "const q = `SELECT * FROM users WHERE id = ${req.query.id}`;\ndb.query(q);\n");
  if (scope) {
    fs.mkdirSync(path.join(ws, ".vanta"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".vanta", "scope.json"), JSON.stringify({ authorized: true, targets: ["."], allow_write: true, allow_network: false }));
  }
  return ws;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("--help prints usage and exits 0; no command exits 2", async () => {
  const help = await runCli(["--help"]);
  assert.equal(help.code, 0);
  for (const word of ["doctor", "triage", "review", "code", "re", "investigate", "ask", "--uncensored", "scope.json"]) {
    assert.ok(help.stdout.includes(word), `help should mention ${word}`);
  }
  const empty = await runCli([]);
  assert.equal(empty.code, 2);
  const unknown = await runCli(["frobnicate"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown command/);
});

test("doctor reports config and scope without network calls", async (t) => {
  const ws = makeWorkspace(t);
  const result = await runCli(["doctor"], {
    cwd: ws,
    env: { VANTA_BASE_URL: "http://127.0.0.1:9/v1", VANTA_MODEL: "local/test-model", VANTA_API_URL: "" },
  });
  assert.equal(result.code, 0);
  assert.match(result.stdout, /VANTA agent doctor/);
  assert.match(result.stdout, /scope: ok/);
  assert.match(result.stdout, /allow_write: true/);
  assert.match(result.stdout, /skills: 3\/3 found/);
  assert.match(result.stdout, /local\/test-model/);
  assert.match(result.stdout, /own model API: \(not set/);
});

test("review without a scope file fails before any model call", async (t) => {
  const ws = makeWorkspace(t, { scope: false });
  const result = await runCli(["review", "app.js"], { cwd: ws, env: { VANTA_BASE_URL: "http://127.0.0.1:9/v1" } });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /scope error: scope file is missing/);
});

test("ask calls the OpenAI-compatible route and --uncensored selects the heretic model", async (t) => {
  const seen = [];
  await withServer(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    seen.push({ url: req.url, model: body.model, messages: body.messages });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: body.model, choices: [{ message: { role: "assistant", content: "MOCK ANSWER" }, finish_reason: "stop" }] }));
  }, async (root) => {
    const env = { VANTA_BASE_URL: `${root}/v1`, VANTA_MODEL: "test/model" };
    const ws = makeWorkspace(t);
    const plain = await runCli(["ask", "What is SQLi?"], { cwd: ws, env });
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal(plain.stdout.trim(), "MOCK ANSWER");
    assert.equal(seen[0].url, "/v1/chat/completions");
    assert.equal(seen[0].model, "test/model");

    const unc = await runCli(["ask", "hi", "--uncensored"], { cwd: ws, env });
    assert.equal(unc.code, 0, unc.stderr);
    assert.equal(seen[1].model, DEFAULT_UNCENSORED_MODEL);
  });
});

test("triage posts file contents to the VANTA Cloud API", async (t) => {
  let seenUrl = null;
  let seenCode = null;
  await withServer(async (req, res) => {
    seenUrl = req.url;
    seenCode = JSON.parse(await readBody(req)).code;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ label: "sqli", confidence: 0.88, probs: [0.88, 0.02, 0.02, 0.02, 0.02, 0.04], model: "VANTA-S1" }));
  }, async (root) => {
    const ws = makeWorkspace(t);
    const result = await runCli(["triage", "app.js"], { cwd: ws, env: { VANTA_API_URL: root } });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(seenUrl, "/api/triage");
    assert.match(seenCode, /SELECT \* FROM users/);
    assert.match(result.stdout, /"label": "sqli"/);
    assert.match(result.stdout, /VANTA-S1/);
  });
});

test("triage rejects files larger than 2000 bytes", async (t) => {
  const ws = makeWorkspace(t);
  fs.writeFileSync(path.join(ws, "big.js"), "x".repeat(2001));
  const result = await runCli(["triage", "big.js"], { cwd: ws, env: { VANTA_API_URL: "http://127.0.0.1:9" } });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /limit 2000 bytes/);
});

test("review runs the agent loop against a mock route and writes audit + transcript", async (t) => {
  let call = 0;
  await withServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      call++;
      res.writeHead(200, { "content-type": "application/json" });
      const content = call === 1
        ? JSON.stringify({ thought: "read app.js", action: { tool: "read_file", args: { path: "app.js" } } })
        : JSON.stringify({ thought: "report", final: "## Security review: app.js\n\n#### [VULN-001] SQL injection (Critical)\n- Location: `app.js:1`" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
    });
  }, async (root) => {
    const ws = makeWorkspace(t);
    const result = await runCli(["review", "app.js", "--json"], { cwd: ws, env: { VANTA_BASE_URL: `${root}/v1`, VANTA_MODEL: "test/model" } });
    assert.equal(result.code, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.status, "completed");
    assert.equal(summary.steps, 2);
    assert.match(summary.final, /VULN-001/);
    assert.ok(fs.existsSync(summary.transcript));
    const audit = fs.readFileSync(path.join(ws, ".vanta", "audit.log"), "utf8");
    assert.match(audit, /"tool":"read_file","allowed":true/);
  });
});

test("re inspects the artifact locally and asks the route for static analysis", async (t) => {
  let systemContent = null;
  let userContent = null;
  await withServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      systemContent = body.messages[0].content;
      userContent = body.messages[1].content;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "STATIC ANALYSIS" }, finish_reason: "stop" }] }));
    });
  }, async (root) => {
    const ws = makeWorkspace(t);
    fs.writeFileSync(path.join(ws, "blob.bin"), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("hello-vanta-string\n")]));
    const result = await runCli(["re", "blob.bin"], { cwd: ws, env: { VANTA_BASE_URL: `${root}/v1`, VANTA_MODEL: "test/model" } });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.trim(), "STATIC ANALYSIS");
    assert.match(systemContent, /reverse-engineering-static/);
    assert.match(userContent, /"kind": "ELF"/);
    assert.match(userContent, /hello-vanta-string/);
    const audit = fs.readFileSync(path.join(ws, ".vanta", "audit.log"), "utf8");
    assert.match(audit, /"tool":"inspect_binary","allowed":true/);
    assert.match(audit, /"tool":"model_analysis","allowed":true/);
  });
});

test("investigate runs a read-only agent loop and returns the final answer", async (t) => {
  let call = 0;
  await withServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      call++;
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const content = call === 1
        ? JSON.stringify({ thought: "search", action: { tool: "search", args: { pattern: "SELECT" } } })
        : JSON.stringify({ thought: "done", final: '{"file":"app.js","line":1}' });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: body.model, choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
    });
  }, async (root) => {
    const ws = makeWorkspace(t);
    const result = await runCli(["investigate", "Find the SQL query in app.js", "--json"], { cwd: ws, env: { VANTA_BASE_URL: `${root}/v1`, VANTA_MODEL: "test/model" } });
    assert.equal(result.code, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.status, "completed");
    assert.equal(summary.steps, 2);
    assert.equal(summary.final, '{"file":"app.js","line":1}');
    const audit = fs.readFileSync(path.join(ws, ".vanta", "audit.log"), "utf8");
    assert.match(audit, /"tool":"search","allowed":true/);
  });
});

test("generate calls the own-model endpoint with bounded tokens", async (t) => {
  let seenBody = null;
  await withServer(async (req, res) => {
    seenBody = JSON.parse(await readBody(req));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ text: "hello-vanta", tokens: 4, latency_ms: 12, model: "VANTA-S1" }));
  }, async (root) => {
    const ws = makeWorkspace(t, { scope: false });
    const result = await runCli(["generate", "vanta", "--tokens", "999"], { cwd: ws, env: { VANTA_API_URL: root } });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /hello-vanta/);
    assert.equal(seenBody.prompt, "vanta");
    assert.equal(seenBody.tokens, 64);
  });
});
