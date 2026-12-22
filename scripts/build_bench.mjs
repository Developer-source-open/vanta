#!/usr/bin/env node
// Build cloud/data/bench.json from measured bench results and sourced published rows.
// Usage: node scripts/build_bench.mjs [--out cloud/data/bench.json]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isRankedModel } from "../bench/run_model_compare.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

function readJson(rel) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) throw new Error(`missing required file: ${rel}`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

const lm = readJson("bench/results/lm.json");
const triage = readJson("bench/results/triage.json");
const agent = readJson("bench/results/agent.json");
const published = readJson("bench/published_rows.json");
const compareFile = path.join(ROOT, "bench/results/compare.json");
const compare = fs.existsSync(compareFile) ? JSON.parse(fs.readFileSync(compareFile, "utf8")) : null;

const own = triage.models?.own;
if (!own || typeof own.accuracy !== "number") {
  throw new Error("triage.json has no measured own-model result (run with --own-url or --own-cmd)");
}
const frontier = triage.models?.frontier;
const majority = triage.models?.majority;
if (!frontier || typeof frontier.accuracy !== "number" || !majority || typeof majority.accuracy !== "number") {
  throw new Error("triage.json is missing frontier or majority results");
}
const baseline = agent.summary?.baseline;
const vanta = agent.summary?.agent;
if (!baseline || !vanta || baseline.n === undefined || vanta.n === undefined) {
  throw new Error("agent.json is missing baseline or agent summaries (run bench/run_agent_eval.mjs --mode both)");
}
if (!Array.isArray(published) || published.length === 0) throw new Error("published_rows.json is empty");
for (const row of published) {
  for (const key of ["model", "benchmark", "score", "source", "accessed"]) {
    if (typeof row[key] !== "string" || !row[key].trim()) throw new Error(`published row missing ${key}: ${JSON.stringify(row)}`);
  }
}
if (lm.val.vanta_s1_bpb !== lm.extracted?.val_bpb) {
  throw new Error("lm.json val_bpb mismatch between val and extracted sections");
}

const responded = Array.isArray(frontier.responded_models) ? frontier.responded_models.filter(Boolean) : [];
const agentModel = agent.config?.model || vanta.model || baseline.model || null;
const AREA_LABELS = [
  ["coding", "Agentic coding"],
  ["review", "Security review"],
  ["data", "Data-breach response"],
  ["re", "Reverse engineering"],
];
const areas = AREA_LABELS.filter(([kind]) => vanta.by_kind && vanta.by_kind[kind]).map(([kind, label]) => ({
  kind,
  label,
  n: vanta.by_kind[kind].n,
  baseline_passed: baseline.by_kind?.[kind]?.passed ?? null,
  vanta_passed: vanta.by_kind[kind].passed,
}));

const bench = {
  schema: "vanta.bench.v1",
  updated: new Date().toISOString().slice(0, 10),
  lm: {
    model: "VANTA-S1",
    val_bpb: lm.val.vanta_s1_bpb,
    unigram_bpb: lm.val.unigram_add1_bpb,
    uniform_bpb: lm.val.uniform_bpb,
    n_val_bytes: lm.val.bytes,
    params: lm.extracted.params,
    tokens_seen: lm.extracted.tokens_seen,
    train_seconds: lm.extracted.elapsed_sec,
    runner: lm.run_metadata?.runner || lm.trainer_metrics?.cloud?.runner || "unknown"
  },
  triage: {
    n: own.n,
    labels: triage.labels || [],
    own: { model: "VANTA-S1 (own weights, live /api/triage)", accuracy: own.accuracy, macro_f1: own.macro_f1 },
    frontier: {
      model: responded.length ? responded[0] : (frontier.requested_models?.[0] || "unknown"),
      requested_models: [...new Set(frontier.requested_models || [])],
      accuracy: frontier.accuracy,
      macro_f1: frontier.macro_f1
    },
    majority: { label: majority.label, accuracy: majority.accuracy, macro_f1: majority.macro_f1 }
  },
  agent: {
    n: vanta.n,
    model: agentModel,
    suite: agent.suite || null,
    baseline: {
      model: baseline.model || agentModel,
      passed: baseline.passed,
      total: baseline.n,
      pass_rate: baseline.pass_rate,
      by_kind: baseline.by_kind || null
    },
    vanta: {
      model: agentModel,
      passed: vanta.passed,
      total: vanta.n,
      pass_rate: vanta.pass_rate,
      by_kind: vanta.by_kind || null
    },
    areas
  },
  ...(compare
    ? {
        compare: {
          updated: compare.updated || null,
          protocol: compare.protocol || null,
          leaderboard: Array.isArray(compare.leaderboard)
            ? compare.leaderboard.map((r) => ({
                rank: r.rank,
                entry: r.entry,
                kind: r.kind,
                model: r.model || null,
                passed: r.passed,
                n: r.n,
                pass_rate: r.pass_rate,
                by_kind: r.by_kind || null
              }))
            : [],
          unranked: Array.isArray(compare.models)
            ? compare.models
                .filter((m) => !isRankedModel(m))
                .map((m) => ({ id: m.id, base_url: m.base_url, status: m.status }))
            : [],
          notes: Array.isArray(compare.notes) ? compare.notes : []
        }
      }
    : {}),
  published,
  notes: [
    "All VANTA numbers are measured from bench/results/*.json; none are estimated.",
    "VANTA-S1 is a 2.17M-parameter model trained from scratch on CPU and is not comparable to the published frontier tables.",
    "Published rows quote released models from public sources with access dates; harnesses and subsets differ.",
    "Unreleased models have no public data and are not listed."
  ]
};

const outPath = path.resolve(ROOT, flag("--out", "cloud/data/bench.json"));
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(bench, null, 2)}\n`, "utf8");
console.log(
  JSON.stringify({
    out: path.relative(ROOT, outPath),
    lm_bpb: bench.lm.val_bpb,
    triage_own: bench.triage.own.accuracy,
    triage_frontier: bench.triage.frontier.accuracy,
    agent_baseline: bench.agent.baseline.pass_rate,
    agent_vanta: bench.agent.vanta.pass_rate,
    compare_models: bench.compare ? bench.compare.leaderboard.length : 0,
    published_rows: bench.published.length
  })
);
