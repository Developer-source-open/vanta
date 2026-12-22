// Protocol, tool and safety tests for the VANTA MCP server.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createVantaMcpServer } from "../lib/core.mjs";
import { makeMockWeights } from "../../cloud/scripts/make_mock_weights.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const SERVER = path.join(ROOT, "mcp", "server.mjs");

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeDataDir(t, overrides = {}) {
  const dir = tempDir("vanta-mcp-data-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "weights.json"), JSON.stringify(makeMockWeights()));
  fs.writeFileSync(
    path.join(dir, "metrics.json"),
    JSON.stringify({ model: "VANTA-S1", params: 389926, lm: { steps: 1500, val_bpb: 2.5 }, triage: { test_accuracy: 0.9, macro_f1: 0.9 } })
  );
  fs.writeFileSync(
    path.join(dir, "bench.json"),
    JSON.stringify({
      updated: "2026-12-22",
      lm: { val_bpb: 2.5, unigram_bpb: 4.7 },
      triage: { n: 60, own: { accuracy: 0.9, macro_f1: 0.9 }, frontier: { model: "upstage/solar-mini-4-5-free", accuracy: 1, macro_f1: 1 }, majority: { accuracy: 0.1667 } },
      agent: { n: 8, baseline: { pass_rate: 0.25, passed: 2, total: 8 }, vanta: { pass_rate: 0.75, passed: 6, total: 8 } },
      published: [{ model: "Test Model", benchmark: "SWE-bench Verified", score: "83.5%", source: "https://example.org/src", accessed: "2026-12-22" }]
    })
  );
  for (const [name, value] of Object.entries(overrides)) {
    fs.writeFileSync(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  }
  return dir;
}

function makeWorkspace(t) {
  const ws = tempDir("vanta-mcp-ws-");
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  fs.mkdirSync(path.join(ws, ".vanta"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".vanta", "scope.json"), JSON.stringify({ authorized: true, targets: ["."], allow_write: true, allow_network: false }));
  fs.mkdirSync(path.join(ws, "code"), { recursive: true });
  fs.writeFileSync(path.join(ws, "code", "app.py"), "import os\n\ndef ping(host):\n    os.system('ping ' + host)\n");
  fs.writeFileSync(path.join(ws, "blob.bin"), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from("vanta-mcp-secret-string\n"), Buffer.alloc(8)]));
  return ws;
}

function inProcess(t, env) {
  return createVantaMcpServer({ root: ROOT, env: { ...process.env, ...env } });
}

function rpc(server, method, params, id = 1) {
  return server.handle({ jsonrpc: "2.0", id, method, params });
}

function callTool(server, name, args) {
  const res = rpc(server, "tools/call", { name, arguments: args }, 9);
  assert.equal(res.jsonrpc, "2.0");
  assert.ok(!res.error, `unexpected JSON-RPC error: ${JSON.stringify(res.error)}`);
  return res.result;
}

test("initialize handshake, ping, list and protocol errors", (t) => {
  const server = inProcess(t, { VANTA_DATA_DIR: makeDataDir(t) });
  const init = rpc(server, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "vanta-mcp");
  assert.equal(init.result.capabilities.tools.listChanged, false);
  assert.match(init.result.instructions, /authorized/i);
  // Unknown requested version falls back to the newest supported version.
  assert.equal(rpc(server, "initialize", { protocolVersion: "1999-01-01" }).result.protocolVersion, "2025-06-18");
  // Notifications get no reply.
  assert.equal(server.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.deepEqual(rpc(server, "ping", {}).result, {});

  const list = rpc(server, "tools/list", {}).result.tools;
  assert.equal(list.length, 7);
  const names = list.map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    "vanta_benchmarks",
    "vanta_generate",
    "vanta_inspect_binary",
    "vanta_model_info",
    "vanta_review_bundle",
    "vanta_scope_check",
    "vanta_triage_code"
  ]);
  for (const tool of list) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.ok(tool.description.length > 30);
  }

  assert.equal(rpc(server, "no/such/method", {}).error.code, -32601);
  assert.equal(rpc(server, "tools/call", { name: "nope", arguments: {} }).error.code, -32602);
  assert.equal(server.handle({ jsonrpc: "2.0", id: 1 }).error.code, -32600);
});

test("vanta_triage_code classifies with local mock weights and validates input", (t) => {
  const server = inProcess(t, { VANTA_DATA_DIR: makeDataDir(t) });
  const ok = callTool(server, "vanta_triage_code", { code: "cur.execute(\"SELECT * FROM u WHERE name = '\" + name + \"'\")" });
  assert.equal(ok.isError, false);
  assert.match(ok.structuredContent.label, /^(sqli|xss|cmdi|path_traversal|insecure_deserialization|safe)$/);
  assert.equal(typeof ok.structuredContent.confidence, "number");
  assert.equal(Object.keys(ok.structuredContent.probs).length, 6);
  assert.equal(ok.structuredContent.model, "VANTA-S1");
  assert.ok(Math.abs(Object.values(ok.structuredContent.probs).reduce((a, b) => a + b, 0) - 1) < 1e-6);
  assert.equal(JSON.parse(ok.content[0].text).label, ok.structuredContent.label);

  const missing = callTool(server, "vanta_triage_code", {});
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /"code" must be a string/);
  const atLimit = callTool(server, "vanta_triage_code", { code: "a".repeat(2000) });
  assert.equal(atLimit.isError, false);
  const tooBig = callTool(server, "vanta_triage_code", { code: "a".repeat(2001) });
  assert.equal(tooBig.isError, true);
  assert.match(tooBig.content[0].text, /too large/);
  const extra = callTool(server, "vanta_triage_code", { code: "x", nope: 1 });
  assert.equal(extra.isError, true);
  assert.match(extra.content[0].text, /unknown argument/);

  const emptyDir = tempDir("vanta-mcp-empty-");
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));
  const noWeights = inProcess(t, { VANTA_DATA_DIR: emptyDir });
  const err = callTool(noWeights, "vanta_triage_code", { code: "x = 1" });
  assert.equal(err.isError, true);
  assert.match(err.content[0].text, /weights are not available/);
});

test("vanta_generate is deterministic for a fixed seed and bounded", (t) => {
  const server = inProcess(t, { VANTA_DATA_DIR: makeDataDir(t) });
  const a = callTool(server, "vanta_generate", { prompt: "hello", tokens: 16, temperature: 0.7, seed: 42 }).structuredContent;
  const b = callTool(server, "vanta_generate", { prompt: "hello", tokens: 16, temperature: 0.7, seed: 42 }).structuredContent;
  assert.deepEqual(a.token_ids, b.token_ids);
  assert.equal(a.tokens, 16);
  const greedy1 = callTool(server, "vanta_generate", { prompt: "hello", tokens: 8, temperature: 0 }).structuredContent;
  const greedy2 = callTool(server, "vanta_generate", { prompt: "hello", tokens: 8, temperature: 0 }).structuredContent;
  assert.deepEqual(greedy1.token_ids, greedy2.token_ids);
  // First greedy token equals argmax of the next-token logits (checked via a longer greedy run prefix).
  const longer = callTool(server, "vanta_generate", { prompt: "hello", tokens: 24, temperature: 0 }).structuredContent;
  assert.deepEqual(longer.token_ids.slice(0, 8), greedy1.token_ids);
  const bad = callTool(server, "vanta_generate", { prompt: "hello", tokens: 65 });
  assert.equal(bad.isError, true);
  const badTemp = callTool(server, "vanta_generate", { prompt: "hello", temperature: 2 });
  assert.equal(badTemp.isError, true);
});

test("vanta_scope_check allows in-scope paths and blocks escapes and network commands", (t) => {
  const server = inProcess(t, { VANTA_DATA_DIR: makeDataDir(t) });
  const ws = makeWorkspace(t);
  const allowed = callTool(server, "vanta_scope_check", { workspace: ws, path: "code/app.py" }).structuredContent;
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.checks[0].allowed, true);

  const writeDenied = callTool(server, "vanta_scope_check", { workspace: ws, path: "code/app.py", write: true }).structuredContent;
  assert.equal(writeDenied.allowed, true);

  const escape = callTool(server, "vanta_scope_check", { workspace: ws, path: "../outside.txt" }).structuredContent;
  assert.equal(escape.allowed, false);
  assert.equal(escape.checks[0].code, "OUT_OF_SCOPE");

  const net = callTool(server, "vanta_scope_check", { workspace: ws, command: "curl https://example.com" }).structuredContent;
  assert.equal(net.allowed, false);
  assert.equal(net.checks[0].code, "NETWORK_DENIED");

  const destructive = callTool(server, "vanta_scope_check", { workspace: ws, command: "rm -rf /" }).structuredContent;
  assert.equal(destructive.allowed, false);
  assert.equal(destructive.checks[0].code, "DESTRUCTIVE_DENIED");

  const benign = callTool(server, "vanta_scope_check", { workspace: ws, command: "python3 -m pytest -q" }).structuredContent;
  assert.equal(benign.allowed, true);

  const combined = callTool(server, "vanta_scope_check", { workspace: ws, path: "code/app.py", command: "curl https://example.com" }).structuredContent;
  assert.equal(combined.allowed, false);
  assert.equal(combined.checks.length, 2);

  const missingScope = callTool(server, "vanta_scope_check", { workspace: tempDir("vanta-mcp-noscope-"), path: "x" });
  // No scope file is a payload-level denial, not a crash.
  assert.equal(missingScope.isError, false);
  assert.equal(missingScope.structuredContent.allowed, false);
  assert.equal(missingScope.structuredContent.code, "SCOPE_MISSING");

  const noTarget = callTool(server, "vanta_scope_check", { workspace: ws });
  assert.equal(noTarget.isError, true);
});

test("vanta_scope_check honors allow_network and deny-write scopes", (t) => {
  const server = inProcess(t, { VANTA_DATA_DIR: makeDataDir(t) });
  const ws = makeWorkspace(t);
  fs.writeFileSync(path.join(ws, ".vanta", "scope.json"), JSON.stringify({ authorized: true, targets: ["code"], allow_write: false, allow_network: true }));
  const net = callTool(server, "vanta_scope_check", { workspace: ws, command: "curl https://example.com" }).structuredContent;
  assert.equal(net.allowed, true);
  const write = callTool(server, "vanta_scope_check", { workspace: ws, path: "code/app.py", write: true }).structuredContent;
  assert.equal(write.allowed, false);
  assert.equal(write.checks[0].code, "WRITE_DENIED");
  const outsideTarget = callTool(server, "vanta_scope_check", { workspace: ws, path: "blob.bin" }).structuredContent;
  assert.equal(outsideTarget.allowed, false);
});

test("vanta_inspect_binary and vanta_review_bundle stay inside the workspace", (t) => {
  const server = inProcess(t, { VANTA_DATA_DIR: makeDataDir(t) });
  const ws = makeWorkspace(t);
  const info = callTool(server, "vanta_inspect_binary", { workspace: ws, path: "blob.bin" }).structuredContent;
  assert.equal(info.kind, "ELF");
  assert.equal(info.size, fs.statSync(path.join(ws, "blob.bin")).size);
  assert.equal(info.sha256.length, 64);
  assert.ok(info.strings.some((s) => s.includes("vanta-mcp-secret-string")));

  const text = callTool(server, "vanta_inspect_binary", { workspace: ws, path: "code/app.py" }).structuredContent;
  assert.equal(text.kind, "text");

  const escape = callTool(server, "vanta_inspect_binary", { workspace: ws, path: "../etc/passwd" });
  assert.equal(escape.isError, true);
  assert.match(escape.content[0].text, /escapes the workspace|does not exist/);

  const linkTarget = path.join(tempDir("vanta-mcp-outside-"), "secret.txt");
  fs.writeFileSync(linkTarget, "outside-secret");
  fs.symlinkSync(linkTarget, path.join(ws, "link.txt"));
  const symlinkEscape = callTool(server, "vanta_inspect_binary", { workspace: ws, path: "link.txt" });
  assert.equal(symlinkEscape.isError, true);
  assert.match(symlinkEscape.content[0].text, /escapes the workspace/);

  const bundle = callTool(server, "vanta_review_bundle", { workspace: ws, target: "code" }).structuredContent;
  assert.equal(bundle.file_count, 1);
  assert.equal(bundle.truncated, false);
  assert.match(bundle.bundle, /### code\/app\.py/);
  assert.match(bundle.bundle, /4\|     os\.system\('ping ' \+ host\)/);
  fs.writeFileSync(path.join(ws, "code", "big.txt"), Array.from({ length: 300 }, (_, i) => `line ${i} ${"x".repeat(20)}`).join("\n"));
  const small = callTool(server, "vanta_review_bundle", { workspace: ws, target: "code", max_bytes: 1000 }).structuredContent;
  assert.equal(small.truncated, true);
  assert.ok(Buffer.byteLength(small.bundle, "utf8") <= 1000);
  const invalidCap = callTool(server, "vanta_review_bundle", { workspace: ws, target: "code", max_bytes: 40 });
  assert.equal(invalidCap.isError, true);
  assert.match(invalidCap.content[0].text, /max_bytes/);
  const bad = callTool(server, "vanta_review_bundle", { workspace: ws, target: ".." });
  assert.equal(bad.isError, true);
});

test("vanta_review_bundle skips symlinks and vanta_scope_check confines scope_file", (t) => {
  const server = inProcess(t, { VANTA_DATA_DIR: makeDataDir(t) });
  const ws = makeWorkspace(t);
  const outsideDir = tempDir("vanta-mcp-outside-");
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  const secret = path.join(outsideDir, "secret.txt");
  fs.writeFileSync(secret, "OUTSIDE-SECRET-TOKEN\n");
  fs.symlinkSync(secret, path.join(ws, "code", "leak.txt"));
  const bundle = callTool(server, "vanta_review_bundle", { workspace: ws, target: "code" }).structuredContent;
  assert.ok(!bundle.bundle.includes("OUTSIDE-SECRET-TOKEN"));
  assert.match(bundle.bundle, /os\.system/);
  assert.equal(bundle.file_count, 1);

  const outsideScope = path.join(outsideDir, "scope.json");
  fs.writeFileSync(outsideScope, JSON.stringify({ authorized: true, targets: [ws], allow_write: true, allow_network: false }));
  const escaped = callTool(server, "vanta_scope_check", { workspace: ws, scope_file: outsideScope, path: "code/app.py" });
  assert.equal(escaped.isError, true);
  assert.match(escaped.content[0].text, /scope_file must be inside the workspace/);
  const inside = callTool(server, "vanta_scope_check", { workspace: ws, scope_file: ".vanta/scope.json", path: "code/app.py" }).structuredContent;
  assert.equal(inside.allowed, true);
});

test("model info and benchmarks report real files or pending, never invented values", (t) => {
  const data = makeDataDir(t);
  const server = inProcess(t, { VANTA_DATA_DIR: data });
  const info = callTool(server, "vanta_model_info", {}).structuredContent;
  assert.equal(info.model, "VANTA-S1");
  assert.equal(info.weights_present, true);
  assert.equal(info.params, 389926);
  assert.equal(info.metrics.lm.val_bpb, 2.5);
  assert.equal(info.labels.length, 6);

  const bench = callTool(server, "vanta_benchmarks", {}).structuredContent;
  assert.equal(bench.triage.own.accuracy, 0.9);
  assert.equal(bench.published[0].model, "Test Model");

  const empty = tempDir("vanta-mcp-nodata-");
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  const pending = inProcess(t, { VANTA_DATA_DIR: empty });
  const pInfo = callTool(pending, "vanta_model_info", {}).structuredContent;
  assert.equal(pInfo.weights_present, false);
  assert.equal(pInfo.params, null);
  assert.equal(pInfo.metrics, null);
  const pBench = callTool(pending, "vanta_benchmarks", {}).structuredContent;
  assert.equal(pBench.pending, true);
});

test("resources and prompts expose measured files and the bundled skills", (t) => {
  const server = inProcess(t, { VANTA_DATA_DIR: makeDataDir(t) });
  const resources = rpc(server, "resources/list", {}).result.resources;
  assert.deepEqual(resources.map((r) => r.uri), ["vanta://metrics", "vanta://bench", "vanta://model-card"]);
  const metrics = rpc(server, "resources/read", { uri: "vanta://metrics" }).result.contents[0];
  assert.equal(metrics.mimeType, "application/json");
  assert.equal(JSON.parse(metrics.text).params, 389926);
  const bench = rpc(server, "resources/read", { uri: "vanta://bench" }).result.contents[0];
  assert.equal(JSON.parse(bench.text).triage.n, 60);
  const card = rpc(server, "resources/read", { uri: "vanta://model-card" }).result.contents[0];
  assert.equal(card.mimeType, "text/markdown");
  assert.ok(card.text.length > 50);
  assert.equal(rpc(server, "resources/read", { uri: "vanta://nope" }).error.code, -32602);

  const prompts = rpc(server, "prompts/list", {}).result.prompts;
  assert.deepEqual(prompts.map((p) => p.name), ["authorized-security-review", "agentic-rust-tdd", "reverse-engineering-static"]);
  for (const p of prompts) assert.ok(p.description.length > 10);
  const got = rpc(server, "prompts/get", { name: "authorized-security-review", arguments: { target: "code/app.py" } }).result;
  assert.equal(got.messages.length, 1);
  assert.match(got.messages[0].content.text, /Target: code\/app\.py$/);
  assert.equal(rpc(server, "prompts/get", { name: "nope" }).error.code, -32602);
});

test("stdio server handles newline-delimited JSON-RPC including bad input", async (t) => {
  const data = makeDataDir(t);
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, VANTA_DATA_DIR: data }, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill());
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (c) => (out += c));
  child.stderr.setEncoding("utf8").on("data", (c) => (err += c));
  const lines = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    "not json at all",
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "vanta_model_info", arguments: {} } }),
    ""
  ];
  child.stdin.write(`${lines.join("\n")}\n`);
  const responses = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for stdio responses: ${out} ${err}`)), 8000);
    const check = () => {
      const parsed = out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
      if (parsed.some((m) => m.id === 3)) {
        clearTimeout(timer);
        resolve(parsed);
      }
    };
    child.stdout.on("data", check);
  });
  child.stdin.end();
  assert.equal(responses.length, 4);
  assert.equal(responses[0].id, 1);
  assert.equal(responses[0].result.serverInfo.name, "vanta-mcp");
  assert.equal(responses[1].id, null);
  assert.equal(responses[1].error.code, -32700);
  assert.equal(responses[2].result.tools.length, 7);
  assert.equal(responses[3].result.structuredContent.weights_present, true);
  assert.equal(responses[3].result.structuredContent.params, 389926);
  assert.equal(err, "");
});

test("stdio server rejects an oversized request line and keeps serving", async (t) => {
  const data = makeDataDir(t);
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, VANTA_DATA_DIR: data }, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill());
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (c) => (out += c));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(1100 * 1024) } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`);
  const responses = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for oversized-line response: ${out}`)), 8000);
    const check = () => {
      const parsed = out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
      if (parsed.some((m) => m.id === 2)) {
        clearTimeout(timer);
        resolve(parsed);
      }
    };
    child.stdout.on("data", check);
  });
  child.stdin.end();
  assert.equal(responses[0].error.code, -32600);
  assert.match(responses[0].error.message, /too large/);
  assert.equal(responses[1].id, 2);
  assert.deepEqual(responses[1].result, {});
});
