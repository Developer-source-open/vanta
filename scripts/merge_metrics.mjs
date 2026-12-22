#!/usr/bin/env node
// Merge Rust trainer outputs (LM metrics + classifier metrics + cloud run metadata)
// into artifacts/metrics.json, the shape the cloud API and page read.
// Usage: node scripts/merge_metrics.mjs [--lm path] [--cls path] [--run path] [--out path]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const lmPath = path.resolve(arg("--lm", path.join(ROOT, "artifacts", "lm_metrics.json")));
const clsPath = path.resolve(arg("--cls", path.join(ROOT, "artifacts", "cls_metrics.json")));
const runPath = path.resolve(arg("--run", path.join(ROOT, "artifacts", "run.json")));
const outPath = path.resolve(arg("--out", path.join(ROOT, "artifacts", "metrics.json")));

const lm = JSON.parse(readFileSync(lmPath, "utf8"));
const cls = JSON.parse(readFileSync(clsPath, "utf8"));
if (lm.model !== "VANTA-S1" || cls.model !== "VANTA-S1") {
  throw new Error("metrics inputs must both be VANTA-S1");
}
if (JSON.stringify(lm.config) !== JSON.stringify(cls.config)) {
  throw new Error("LM and classifier configs differ; cannot merge");
}
const run = existsSync(runPath) ? JSON.parse(readFileSync(runPath, "utf8")) : {};

const metrics = {
  model: "VANTA-S1",
  config: lm.config,
  params: cls.params,
  lm: lm.lm,
  triage: cls.triage,
  cloud: {
    runner: run.runner || "local",
    runner_name: run.runner_name || null,
    run_url: run.run_url || null,
    commit: run.commit || null,
    started_at: run.started_at || null,
    completed_at: run.completed_at || new Date().toISOString()
  }
};

mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
console.log(
  JSON.stringify({
    out: outPath,
    params: metrics.params,
    val_bpb: metrics.lm.val_bpb,
    triage_test_accuracy: metrics.triage.test_accuracy,
    triage_macro_f1: metrics.triage.macro_f1
  })
);
