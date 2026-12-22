#!/usr/bin/env node
// VANTA-S1 LM eval: compares trainer val bits-per-byte with real baselines on the same val.txt.
// Usage: node bench/run_lm_eval.mjs [--metrics path] [--val path] [--train path] [--out path]
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { argValue, hasFlag, printHelp, round } from "./lib/common.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const HELP = [
  "VANTA-S1 LM eval",
  "  node bench/run_lm_eval.mjs [options]",
  "  --metrics <path>  trainer metrics JSON (default vanta/artifacts/metrics.json)",
  "  --val <path>      held-out text file (default vanta/data/corpus/val.txt)",
  "  --train <path>    text used to fit the unigram baseline (default vanta/data/corpus/train.txt, falls back to --val)",
  "  --out <path>      result JSON (default bench/results/lm.json)",
  "  --help",
].join("\n");
if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
  console.log(HELP);
  process.exit(0);
}
const asString = (v) => (typeof v === "string" && v.length ? v : null);
const metricsPath = path.resolve(asString(argValue(args, "--metrics")) || path.join(HERE, "..", "artifacts", "metrics.json"));
const valPath = path.resolve(asString(argValue(args, "--val")) || path.join(HERE, "..", "data", "corpus", "val.txt"));
const trainPath = path.resolve(asString(argValue(args, "--train")) || path.join(HERE, "..", "data", "corpus", "train.txt"));
const outPath = path.resolve(asString(argValue(args, "--out")) || path.join(HERE, "results", "lm.json"));

function findNumbers(obj, names, pathPrefix = "", out = []) {
  if (!obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj)) {
    const keyPath = pathPrefix ? `${pathPrefix}.${k}` : k;
    if (typeof v === "number" && names.includes(k.toLowerCase())) out.push({ path: keyPath, value: v });
    else if (v && typeof v === "object" && !Array.isArray(v)) findNumbers(v, names, keyPath, out);
  }
  return out;
}

// Add-1 smoothed byte unigram. Counts are fit on trainBuf when given, then scored on buf.
export function unigramBpb(buf, alpha = 1.0, trainBuf = null) {
  const fitBuf = trainBuf && trainBuf.length ? trainBuf : buf;
  const counts = new Array(256).fill(0);
  for (let i = 0; i < fitBuf.length; i++) counts[fitBuf[i]] += 1;
  const n = fitBuf.length;
  if (!buf.length || !n) return { bpb: null, bytes: buf.length, distinct: 0, alpha, fit_bytes: n, fit: trainBuf && trainBuf.length ? "train" : "target" };
  const denom = n + 256 * alpha;
  let nllBits = 0;
  for (let i = 0; i < buf.length; i++) {
    const p = (counts[buf[i]] + alpha) / denom;
    nllBits += -Math.log2(p);
  }
  return {
    bpb: round(nllBits / buf.length),
    bytes: buf.length,
    distinct: counts.filter((c) => c > 0).length,
    alpha,
    fit_bytes: n,
    fit: trainBuf && trainBuf.length ? "train" : "target",
  };
}

async function main() {
  const valBuf = await readFile(valPath);
  if (!valBuf.length) throw new Error(`val file is empty: ${valPath}`);
  const trainBuf = existsSync(trainPath) ? await readFile(trainPath) : null;
  const uni = unigramBpb(valBuf, 1.0, trainBuf);
  if (!existsSync(metricsPath)) throw new Error(`trainer metrics not found: ${metricsPath} (run the Rust trainer first)`);
  let metrics;
  try {
    metrics = JSON.parse(await readFile(metricsPath, "utf8"));
  } catch (e) {
    throw new Error(`invalid metrics JSON at ${metricsPath}: ${e.message}`);
  }

  const bpbHits = findNumbers(metrics, ["val_bpb", "val_bits_per_byte", "bits_per_byte"]);
  const preferred = bpbHits.find((h) => /val/.test(h.path.toLowerCase())) || bpbHits[0] || null;
  if (!preferred) {
    throw new Error(
      `no val_bpb-like number in ${metricsPath}; top-level keys: ${Object.keys(metrics || {}).join(", ")}`,
    );
  }
  const paramHits = findNumbers(metrics, ["params", "n_params", "num_params", "parameter_count"]);
  const stepHits = findNumbers(metrics, ["steps", "step"]);
  const tokenHits = findNumbers(metrics, ["tokens_seen", "tokens", "train_tokens"]);
  const elapsedHits = findNumbers(metrics, ["elapsed_sec", "elapsed_seconds", "wall_sec", "seconds"]);
  const trainLossHits = findNumbers(metrics, ["train_loss", "final_train_loss", "loss"]);

  let runMeta = null;
  for (const name of ["cloud-run.json", "run.json", "training-run.json"]) {
    const p = path.join(path.dirname(metricsPath), name);
    if (existsSync(p)) {
      try {
        runMeta = { path: p, data: JSON.parse(await readFile(p, "utf8")) };
        break;
      } catch {
        // ignore unreadable metadata
      }
    }
  }

  const result = {
    schema: 1,
    generated_at: new Date().toISOString(),
    model: "VANTA-S1",
    val: {
      path: valPath,
      bytes: valBuf.length,
      uniform_bpb: 8.0,
      unigram_add1_bpb: uni.bpb,
      unigram_fit: uni.fit,
      train_bytes: uni.fit_bytes,
      unigram: uni,
      vanta_s1_bpb: preferred.value,
      vanta_s1_bpb_source: `trainer metrics: ${preferred.path}`,
    },
    extracted: {
      val_bpb: preferred.value,
      params: paramHits[0]?.value ?? null,
      steps: stepHits[0]?.value ?? null,
      tokens_seen: tokenHits[0]?.value ?? null,
      elapsed_sec: elapsedHits[0]?.value ?? null,
      train_loss: trainLossHits[0]?.value ?? null,
    },
    trainer_metrics: metrics,
    run_metadata: runMeta,
    delta_vs_unigram: typeof preferred.value === "number" && typeof uni.bpb === "number" ? round(uni.bpb - preferred.value) : null,
    notes: [
      "bits-per-byte on the same held-out val.txt; lower is better",
      "unigram baseline is add-1 smoothed over 256 byte values; counts fit on data/corpus/train.txt when present and scored on val.txt",
      "this is a tiny from-scratch model; bpb is not comparable to frontier model benchmarks",
    ],
    command: `node bench/run_lm_eval.mjs ${args.join(" ")}`,
  };
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(result, null, 2) + "\n", "utf8");
  console.log(
    JSON.stringify({
      vanta_s1_bpb: result.val.vanta_s1_bpb,
      unigram_add1_bpb: result.val.unigram_add1_bpb,
      uniform_bpb: 8.0,
      delta_vs_unigram: result.delta_vs_unigram,
      val_bytes: result.val.bytes,
      out: outPath,
    }),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`[lm] fatal: ${e?.message || e}`);
    process.exit(1);
  });
}
