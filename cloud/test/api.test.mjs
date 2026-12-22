import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createLocalServer } from "../local.mjs";
import { makeMockWeights } from "../scripts/make_mock_weights.mjs";
import { LABELS } from "../lib/model.js";

let server;
let baseUrl;
let dataDir;
let previousDataDir;

function dataFile(name) {
  return path.join(dataDir, name);
}

function writeData(name, value) {
  fs.writeFileSync(dataFile(name), typeof value === "string" ? value : JSON.stringify(value));
}

async function request(pathname, { method = "GET", body, headers = {}, rawBody } = {}) {
  const init = { method, headers: { ...headers } };
  if (rawBody !== undefined) {
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + pathname, init);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vanta-cloud-test-"));
  previousDataDir = process.env.VANTA_DATA_DIR;
  process.env.VANTA_DATA_DIR = dataDir;
  server = createLocalServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (previousDataDir === undefined) delete process.env.VANTA_DATA_DIR;
  else process.env.VANTA_DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("health, stats, bench and inference report pending with no weights", async () => {
  const health = await request("/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { ok: true, service: "vanta-cloud", model: "VANTA-S1", has_weights: false, has_triage: false });

  const stats = await request("/api/stats");
  assert.equal(stats.status, 200);
  assert.deepEqual(stats.json, { pending: true });

  const bench = await request("/api/bench");
  assert.equal(bench.status, 200);
  assert.deepEqual(bench.json, { pending: true });

  const triage = await request("/api/triage", { method: "POST", body: { code: "x = 1" } });
  assert.equal(triage.status, 503);
  assert.equal(triage.json.error.message, "VANTA-S1 weights not loaded yet");

  const generate = await request("/api/generate", { method: "POST", body: { prompt: "abc" } });
  assert.equal(generate.status, 503);
  assert.equal(generate.json.error.message, "VANTA-S1 weights not loaded yet");
});

test("methods are checked and allowed methods are advertised", async () => {
  for (const route of ["/api/health", "/api/stats", "/api/bench"]) {
    const res = await request(route, { method: "POST", body: {} });
    assert.equal(res.status, 405, route);
    assert.equal(res.headers.get("allow"), "GET");
  }
  for (const route of ["/api/generate", "/api/triage"]) {
    const res = await request(route, { method: "GET" });
    assert.equal(res.status, 405, route);
    assert.equal(res.headers.get("allow"), "POST");
  }
});

test("loads mock weights, metrics and bench data", async () => {
  writeData("weights.json", makeMockWeights({ seed: 7 }));
  writeData("metrics.json", { model: "VANTA-S1", params: 123, lm: { steps: 10 }, triage: { test_accuracy: 0.5 } });
  writeData("bench.json", { updated: "2026-12-22", lm: { val_bpb: 1.5 } });

  const health = await request("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.has_weights, true);
  assert.equal(health.json.has_triage, true);

  const stats = await request("/api/stats");
  assert.equal(stats.status, 200);
  assert.equal(stats.json.params, 123);
  assert.equal(stats.headers.get("cache-control"), "no-store");

  const bench = await request("/api/bench");
  assert.equal(bench.status, 200);
  assert.equal(bench.json.lm.val_bpb, 1.5);
});

test("triage returns label, confidence and normalized probabilities", async () => {
  const res = await request("/api/triage", {
    method: "POST",
    body: { code: "cur.execute(\"SELECT * FROM users WHERE name = '\" + name + \"'\")" }
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.model, "VANTA-S1");
  assert.ok(LABELS.includes(res.json.label));
  assert.deepEqual(Object.keys(res.json.probs).sort(), LABELS.slice().sort());
  const values = Object.values(res.json.probs);
  assert.ok(values.every((p) => typeof p === "number" && p >= 0 && p <= 1));
  const total = values.reduce((sum, p) => sum + p, 0);
  assert.ok(Math.abs(total - 1) < 1e-6, `probabilities sum to ${total}`);
  assert.ok(Math.abs(res.json.confidence - Math.max(...values)) < 1e-9);
});

test("generate validates, clamps and returns deterministic output", async () => {
  const first = await request("/api/generate", {
    method: "POST",
    body: { prompt: "Security review finding: ", tokens: 8, temperature: 0, seed: 1337 }
  });
  assert.equal(first.status, 200);
  assert.equal(first.json.model, "VANTA-S1");
  assert.equal(first.json.tokens, 8);
  assert.equal(typeof first.json.text, "string");
  assert.equal(typeof first.json.latency_ms, "number");

  const second = await request("/api/generate", {
    method: "POST",
    body: { prompt: "Security review finding: ", tokens: 8, temperature: 0, seed: 1337 }
  });
  assert.equal(second.json.text, first.json.text);

  const clampedHigh = await request("/api/generate", { method: "POST", body: { prompt: "abc", tokens: 500, temperature: 0 } });
  assert.equal(clampedHigh.status, 200);
  assert.equal(clampedHigh.json.tokens, 64);

  const clampedLow = await request("/api/generate", { method: "POST", body: { prompt: "abc", tokens: -3, temperature: 0 } });
  assert.equal(clampedLow.status, 200);
  assert.equal(clampedLow.json.tokens, 1);

  const clampedTemp = await request("/api/generate", { method: "POST", body: { prompt: "abc", tokens: 2, temperature: 99 } });
  assert.equal(clampedTemp.status, 200);

  const longPrompt = await request("/api/generate", { method: "POST", body: { prompt: "z".repeat(4000), tokens: 4, temperature: 0 } });
  assert.equal(longPrompt.status, 200);
  assert.equal(longPrompt.json.tokens, 4);
});

test("generate rejects bad input with useful status codes", async () => {
  const badJson = await request("/api/generate", { method: "POST", rawBody: "{oops", headers: { "content-type": "application/json" } });
  assert.equal(badJson.status, 400);
  assert.match(badJson.json.error.message, /valid JSON/);

  const arrayBody = await request("/api/generate", { method: "POST", body: ["x"] });
  assert.equal(arrayBody.status, 400);

  const cases = [
    [{}, /prompt must be a string/],
    [{ prompt: 5 }, /prompt must be a string/],
    [{ prompt: "" }, /must not be empty/],
    [{ prompt: "a".repeat(4001) }, /at most 4000 bytes/],
    [{ prompt: "a", tokens: "10" }, /tokens must be a number/],
    [{ prompt: "a", temperature: "hot" }, /temperature must be a number/],
    [{ prompt: "a", seed: 1.5 }, /seed must be an integer/]
  ];
  for (const [body, pattern] of cases) {
    const res = await request("/api/generate", { method: "POST", body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.match(res.json.error.message, pattern);
  }

  const big = await request("/api/generate", { method: "POST", body: { prompt: "a", pad: "p".repeat(17 * 1024) } });
  assert.equal(big.status, 413);
  assert.match(big.json.error.message, /too large/);
});

test("triage rejects bad input", async () => {
  const cases = [
    [{}, /code must be a string/],
    [{ code: 7 }, /code must be a string/],
    [{ code: "" }, /must not be empty/],
    [{ code: "c".repeat(2001) }, /at most 2000 bytes/]
  ];
  for (const [body, pattern] of cases) {
    const res = await request("/api/triage", { method: "POST", body });
    assert.equal(res.status, 400);
    assert.match(res.json.error.message, pattern);
  }
  const big = await request("/api/triage", { method: "POST", body: { code: "c".repeat(9000) } });
  assert.equal(big.status, 413);
  const bad = await request("/api/triage", { method: "POST", rawBody: "not json", headers: { "content-type": "application/json" } });
  assert.equal(bad.status, 400);
});

test("POST endpoints require an application/json content type", async () => {
  for (const pathname of ["/api/triage", "/api/generate"]) {
    const plain = await request(pathname, { method: "POST", rawBody: '{"code":"x","prompt":"x"}', headers: { "content-type": "text/plain" } });
    assert.equal(plain.status, 415, pathname);
    assert.match(plain.json.error.message, /application\/json/);
    const implicit = await fetch(baseUrl + pathname, { method: "POST", body: '{"code":"x","prompt":"x"}' });
    assert.equal(implicit.status, 415, `${pathname} without explicit content type`);
    const json = await request(pathname, { method: "POST", rawBody: '{"code":"x","prompt":"x"}', headers: { "content-type": "application/json; charset=UTF-8" } });
    assert.equal(json.status, 200, `${pathname} with charset should pass the content-type check`);
  }
});

test("weight states: missing triage head and corrupt weights file", async () => {
  const noCls = makeMockWeights({ hasCls: false });
  writeData("weights.json", noCls);
  const health = await request("/api/health");
  assert.equal(health.json.has_weights, true);
  assert.equal(health.json.has_triage, false);
  const triage = await request("/api/triage", { method: "POST", body: { code: "x=1" } });
  assert.equal(triage.status, 503);
  assert.match(triage.json.error.message, /triage head/);

  writeData("weights.json", "{broken json");
  const broken = await request("/api/health");
  assert.equal(broken.status, 200);
  assert.equal(broken.json.has_weights, false);
  const gen = await request("/api/generate", { method: "POST", body: { prompt: "a" } });
  assert.equal(gen.status, 503);

  writeData("weights.json", makeMockWeights({ seed: 7 }));
  const restored = await request("/api/health");
  assert.equal(restored.json.has_weights, true);
});

test("corrupt metrics returns generic 500 without leaking details", async () => {
  const saved = fs.readFileSync(dataFile("metrics.json"), "utf8");
  writeData("metrics.json", "{broken");
  const res = await request("/api/stats");
  assert.equal(res.status, 500);
  assert.deepEqual(res.json, { error: { message: "Internal server error" } });
  assert.ok(!res.text.includes("JSON"));
  writeData("metrics.json", saved);
});

test("static site serves page assets and blocks traversal", async () => {
  const index = await request("/");
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type"), /text\/html/);
  assert.match(index.text, /VANTA/);
  assert.match(index.text, /Top 1 forever/);

  const css = await request("/style.css");
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /text\/css/);

  const js = await request("/app.js");
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);

  const head = await request("/", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.text, "");

  const encodedTraversal = await request("/..%2f..%2fpackage.json");
  assert.ok([403, 404].includes(encodedTraversal.status), `traversal status ${encodedTraversal.status}`);

  const missing = await request("/nope.txt");
  assert.equal(missing.status, 404);

  const badApi = await request("/api/nope");
  assert.equal(badApi.status, 404);
  assert.equal(badApi.json.error.message, "Not found");

  const postStatic = await request("/", { method: "POST", body: {} });
  assert.equal(postStatic.status, 405);
});
