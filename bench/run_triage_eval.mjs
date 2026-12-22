#!/usr/bin/env node
// VANTA triage eval: majority baseline, frontier prompt via Nitrogen Cloud, and VANTA-S1 (own model).
// Usage: node bench/run_triage_eval.mjs [options]
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LABELS,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  DEFAULT_FALLBACKS,
  sleep,
  argValue,
  hasFlag,
  readJsonl,
  postJson,
  chatCompletion,
  extractLabel,
  parseJsonObjectLoose,
  printHelp,
} from "./lib/common.mjs";
import { majorityLabel, triageMetrics } from "./lib/metrics.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

const HELP = [
  "VANTA triage eval",
  "  node bench/run_triage_eval.mjs [options]",
  "",
  "Options:",
  "  --data <path>        test JSONL (default vanta/data/triage/test.jsonl)",
  "  --train <path>       train JSONL for majority label (default vanta/data/triage/train.jsonl)",
  "  --out <path>         result JSON (default bench/results/triage.json)",
  "  --base-url <url>     OpenAI-compatible base (default env VANTA_BASE_URL or Nitrogen Cloud)",
  "  --model <id>         frontier model (default upstage/solar-mini-4-5-free)",
  "  --fallback <a,b>     fallback model ids (default deepseek/deepseek-v4:free)",
  "  --own-url <url>      VANTA Cloud base URL; calls POST /api/triage (env VANTA_API_URL)",
  "  --own-cmd <cmd>      shell command; snippet on stdin; prints JSON with a label field",
  "  --own-name <name>    label for own model in results (default VANTA-S1)",
  "  --delay-ms <n>       pause between frontier calls (default 300)",
  "  --limit <n>          only first n test rows (debug)",
  "  --skip-frontier      do not call the frontier route",
  "  --skip-own           do not call the own model",
  "  --skip-majority      do not compute the majority baseline",
  "  --help               show this help",
].join("\n");

if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
  console.log(HELP);
  process.exit(0);
}

const asString = (v) => (typeof v === "string" && v.length ? v : null);
const dataPath = path.resolve(asString(argValue(args, "--data")) || path.join(HERE, "..", "data", "triage", "test.jsonl"));
const trainPath = path.resolve(asString(argValue(args, "--train")) || path.join(HERE, "..", "data", "triage", "train.jsonl"));
const outPath = path.resolve(asString(argValue(args, "--out")) || path.join(HERE, "results", "triage.json"));
const baseUrl = asString(argValue(args, "--base-url")) || DEFAULT_BASE_URL;
const primaryModel = asString(argValue(args, "--model")) || DEFAULT_MODEL;
const fallbackRaw = asString(argValue(args, "--fallback")) || DEFAULT_FALLBACKS.join(",");
const frontierModels = [...new Set([primaryModel, ...fallbackRaw.split(",").map((s) => s.trim()).filter(Boolean)])];
const delayMs = Number(asString(argValue(args, "--delay-ms")) ?? 300);
const limitRaw = asString(argValue(args, "--limit"));
const limit = limitRaw ? Number(limitRaw) : null;
const skipFrontier = hasFlag(args, "--skip-frontier");
const skipOwn = hasFlag(args, "--skip-own");
const skipMajority = hasFlag(args, "--skip-majority");
const ownUrl = asString(argValue(args, "--own-url")) || asString(process.env.VANTA_API_URL);
const ownCmd = asString(argValue(args, "--own-cmd"));
const ownName = asString(argValue(args, "--own-name")) || "VANTA-S1";

const SYSTEM_PROMPT =
  'You are a security code classifier. Classify the code snippet into exactly one label from: ' +
  "sqli, xss, cmdi, path_traversal, insecure_deserialization, safe. " +
  'Reply with exactly one JSON object and nothing else: {"label":"<label>"}.';

function triageMessages(code) {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `Classify this code snippet:\n\`\`\`\n${code}\n\`\`\`` },
  ];
}

async function classifyOwnHttp(code) {
  const { status, ok, json, text } = await postJson(`${ownUrl.replace(/\/$/, "")}/api/triage`, { code }, { timeoutMs: 30000 });
  if (!ok || !json) throw new Error(`HTTP ${status}: ${String(text || "").slice(0, 200)}`);
  const label = String(json.label ?? "").trim().toLowerCase();
  return {
    label: LABELS.includes(label) ? label : "invalid",
    confidence: json.confidence ?? null,
    probs: json.probs ?? null,
    raw: text.slice(0, 500),
  };
}

async function classifyOwnCmd(code) {
  const { runCmdWithInput } = await import("./lib/rust.mjs");
  const res = await runCmdWithInput("sh", ["-c", ownCmd], { input: `${code}\n`, timeoutMs: 60000 });
  if (!res.ok && !res.stdout.trim()) {
    throw new Error(`own-cmd failed (exit ${res.code}${res.timed_out ? ", timeout" : ""}): ${(res.stderr || res.error || "").slice(0, 300)}`);
  }
  const obj = parseJsonObjectLoose(res.stdout);
  if (!obj) throw new Error(`own-cmd printed no JSON object: ${res.stdout.slice(0, 200)}`);
  const label = String(obj.label ?? obj.prediction ?? obj.class ?? "").trim().toLowerCase();
  return {
    label: LABELS.includes(label) ? label : "invalid",
    confidence: obj.confidence ?? null,
    probs: obj.probs ?? null,
    raw: res.stdout.slice(0, 500),
  };
}

function countLabels(rows) {
  const counts = {};
  for (const lab of LABELS) counts[lab] = 0;
  for (const r of rows) counts[r.label] = (counts[r.label] || 0) + 1;
  return counts;
}

async function main() {
  const rowsRaw = await readJsonl(dataPath);
  const rows = limit && Number.isFinite(limit) ? rowsRaw.slice(0, limit) : rowsRaw;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (typeof r.text !== "string" || !r.text.length) throw new Error(`${dataPath}: row ${i + 1} has no text`);
    if (!LABELS.includes(r.label)) throw new Error(`${dataPath}: row ${i + 1} has bad label ${JSON.stringify(r.label)}`);
  }
  if (!rows.length) throw new Error(`${dataPath}: no rows`);

  let trainRows = null;
  let trainNote = null;
  if (existsSync(trainPath)) {
    try {
      trainRows = await readJsonl(trainPath);
    } catch (e) {
      trainNote = `could not read train file: ${e.message}`;
    }
  } else {
    trainNote = `train file not found: ${trainPath}`;
  }

  const startedAt = new Date().toISOString();
  console.error(`[triage] n=${rows.length} data=${dataPath}`);

  const result = {
    schema: 1,
    generated_at: startedAt,
    finished_at: null,
    dataset: {
      test_path: dataPath,
      train_path: existsSync(trainPath) ? trainPath : null,
      n: rows.length,
      label_counts: countLabels(rows),
      train_rows: trainRows ? trainRows.length : 0,
      train_note: trainNote,
    },
    labels: LABELS,
    models: {},
    command: `node bench/run_triage_eval.mjs ${args.join(" ")}`,
  };

  let majority = null;
  if (!skipMajority) {
    majority = majorityLabel(rows, trainRows);
    const preds = rows.map(() => majority.label);
    result.models.majority = {
      model: `majority:${majority.label}`,
      label: majority.label,
      label_source: majority.source,
      train_label_counts: majority.counts,
      ...triageMetrics(rows, preds),
    };
    console.error(`[triage] majority (${majority.label}) accuracy=${result.models.majority.accuracy}`);
  }

  if (!skipFrontier) {
    const preds = [];
    const raw = [];
    const responded = new Set();
    const errors = [];
    let consecutiveFailures = 0;
    let aborted = false;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const entry = {
        id: i,
        truth: r.label,
        pred: "invalid",
        requested_model: null,
        responded_model: null,
        raw_content: null,
        error: null,
      };
      if (aborted) {
        entry.error = "aborted after 5 consecutive failures";
        preds.push("invalid");
        raw.push(entry);
        continue;
      }
      try {
        const res = await chatCompletion({
          baseUrl,
          models: frontierModels,
          messages: triageMessages(r.text),
          maxTokens: 600,
          temperature: 0,
          timeoutMs: 60000,
          retryDelays: [2000, 6000],
        });
        entry.requested_model = res.requested_model;
        entry.responded_model = res.model;
        entry.raw_content = String(res.content).slice(0, 500);
        const label = extractLabel(res.content);
        entry.pred = label ?? "invalid";
        if (!label) entry.error = "unparseable label";
        responded.add(res.model);
        consecutiveFailures = 0;
      } catch (e) {
        entry.error = String(e.message || e).slice(0, 500);
        errors.push({ id: i, error: entry.error });
        consecutiveFailures += 1;
        if (consecutiveFailures >= 5) aborted = true;
      }
      preds.push(entry.pred);
      raw.push(entry);
      if ((i + 1) % 10 === 0 || i + 1 === rows.length) {
        const acc = preds.filter((p, j) => p === rows[j].label).length / (i + 1);
        console.error(`[triage] frontier ${i + 1}/${rows.length} running_accuracy=${acc.toFixed(3)}`);
      }
      if (i + 1 < rows.length && delayMs > 0) await sleep(delayMs);
    }
    result.models.frontier = {
      requested_models: frontierModels,
      responded_models: [...responded],
      aborted,
      errors,
      ...triageMetrics(rows, preds),
      raw,
    };
    console.error(
      `[triage] frontier accuracy=${result.models.frontier.accuracy} macro_f1=${result.models.frontier.macro_f1} responded=${[...responded].join(",") || "none"}`,
    );
  }

  if (!skipOwn && (ownUrl || ownCmd)) {
    const source = ownUrl ? `http:${ownUrl}` : "cmd";
    const preds = [];
    const raw = [];
    const errors = [];
    let consecutiveFailures = 0;
    let aborted = false;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const entry = { id: i, truth: r.label, pred: "invalid", confidence: null, error: null };
      if (aborted) {
        entry.error = "aborted after 5 consecutive failures";
        preds.push("invalid");
        raw.push(entry);
        continue;
      }
      try {
        const res = ownUrl ? await classifyOwnHttp(r.text) : await classifyOwnCmd(r.text);
        entry.pred = res.label;
        entry.confidence = res.confidence;
        entry.probs = res.probs;
        consecutiveFailures = 0;
      } catch (e) {
        entry.error = String(e.message || e).slice(0, 400);
        errors.push({ id: i, error: entry.error });
        consecutiveFailures += 1;
        if (consecutiveFailures >= 5) aborted = true;
      }
      preds.push(entry.pred);
      raw.push(entry);
      if ((i + 1) % 10 === 0 || i + 1 === rows.length) console.error(`[triage] own ${i + 1}/${rows.length}`);
    }
    result.models.own = {
      model: ownName,
      source,
      aborted,
      errors,
      ...triageMetrics(rows, preds),
      raw,
    };
    console.error(`[triage] own accuracy=${result.models.own.accuracy} macro_f1=${result.models.own.macro_f1}`);
  } else {
    result.models.own = {
      model: ownName,
      skipped: true,
      reason: skipOwn ? "--skip-own set" : "no --own-url, --own-cmd or VANTA_API_URL",
      ...triageMetrics(rows, []),
    };
    delete result.models.own.n;
  }

  result.finished_at = new Date().toISOString();
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(result, null, 2) + "\n", "utf8");
  console.error(`[triage] wrote ${outPath}`);
  const summary = {};
  for (const [k, v] of Object.entries(result.models)) {
    if (v && typeof v.accuracy === "number") summary[k] = { accuracy: v.accuracy, macro_f1: v.macro_f1 };
    else summary[k] = { skipped: true };
  }
  console.log(JSON.stringify(summary));
}

main().catch((e) => {
  console.error(`[triage] fatal: ${e?.stack || e}`);
  process.exit(1);
});
