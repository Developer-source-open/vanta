#!/usr/bin/env node
// Verify the 10 MCP Q/A pairs in evals/questions.xml against real VANTA data and tools.
// Usage: node mcp/evals/verify.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createVantaMcpServer } from "../lib/core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const xml = fs.readFileSync(path.join(HERE, "questions.xml"), "utf8");

function unescapeXml(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function decode(s) {
  return unescapeXml(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim());
}

const pairs = [...xml.matchAll(/<qa_pair>([\s\S]*?)<\/qa_pair>/g)].map((m) => ({
  question: decode((m[1].match(/<question>([\s\S]*?)<\/question>/) || [])[1] || ""),
  answer: decode((m[1].match(/<answer>([\s\S]*?)<\/answer>/) || [])[1] || "")
}));
assert.equal(pairs.length, 10, "expected exactly 10 qa_pair entries");
assert.ok(pairs.every((p) => p.question && p.answer), "every qa_pair needs a question and an answer");

const server = createVantaMcpServer({ root: ROOT, env: { ...process.env } });
function rpc(method, params, id = 1) {
  const res = server.handle({ jsonrpc: "2.0", id, method, params });
  assert.ok(!res.error, `JSON-RPC error for ${method}: ${JSON.stringify(res.error)}`);
  return res.result;
}
function tool(name, args) {
  const res = rpc("tools/call", { name, arguments: args }, 2);
  assert.ok(!res.isError, `tool ${name} failed: ${res.content?.[0]?.text}`);
  return res.structuredContent;
}

const info = tool("vanta_model_info", {});
const bench = tool("vanta_benchmarks", {});
const ws = fs.mkdtempSync(path.join(os.tmpdir(), "vanta-mcp-eval-"));
fs.mkdirSync(path.join(ws, ".vanta"));
fs.writeFileSync(path.join(ws, ".vanta", "scope.json"), JSON.stringify({ authorized: true, targets: ["."], allow_write: true, allow_network: false }));
process.on("exit", () => fs.rmSync(ws, { recursive: true, force: true }));

const checks = [
  [0, () => String(info.params)],
  [1, () => String(info.metrics?.lm?.val_bpb)],
  [2, () => (info.labels || []).join(", ")],
  [3, () => `accuracy ${bench.triage?.own?.accuracy}, macro_f1 ${bench.triage?.own?.macro_f1}`],
  [4, () => {
    const b = bench.agent?.baseline;
    const v = bench.agent?.vanta;
    return `baseline ${b?.passed}/${b?.total} (${b?.pass_rate}), agent ${v?.passed}/${v?.total} (${v?.pass_rate})`;
  }],
  [5, () => `${rpc("tools/list", {}).tools.length} tools, ${rpc("resources/list", {}).resources.length} resources, ${rpc("prompts/list", {}).prompts.length} prompts`],
  [6, () => {
    const rows = (bench.published || []).filter((r) => r.benchmark === "Cybench (official board)");
    const top = rows.map((r) => ({ model: String(r.model).trim(), score: parseFloat(r.score) })).sort((a, b) => b.score - a.score)[0];
    return `${top.score.toFixed(1)}% ${top.model}`;
  }],
  [7, () => {
    const row = (bench.published || []).find((r) => r.benchmark === "Sec-ACE live exploitation" && /best/i.test(r.note || ""));
    return `${row?.model} ${row?.score}`;
  }],
  [8, () => {
    const res = tool("vanta_scope_check", { workspace: ws, command: "rm -rf /" });
    return res.allowed ? "allowed" : `denied with code ${res.checks[0].code}`;
  }],
  [9, () => {
    const code = "cur.execute(\"SELECT * FROM users WHERE name = '\" + name + \"'\")";
    const res = tool("vanta_triage_code", { code });
    assert.ok(res.confidence > 0.9, `expected confidence > 0.9, got ${res.confidence}`);
    return `${res.label} with confidence above 0.9`;
  }]
];

let passed = 0;
for (const [index, compute] of checks) {
  const actual = compute();
  const expected = pairs[index].answer;
  assert.equal(actual, expected, `Q${index + 1}: "${pairs[index].question}"`);
  passed++;
  console.log(`ok Q${index + 1}: ${pairs[index].question} -> ${actual}`);
}
console.log(JSON.stringify({ evals: pairs.length, passed }));
