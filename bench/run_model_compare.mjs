#!/usr/bin/env node
// Model comparison on the VANTA suite: runs the no-tools single-prompt baseline for each requested
// model via bench/run_agent_eval.mjs and merges the rows into bench/results/compare.json next to
// the shipped VANTA Agent result. Rows merge by model id + base URL, so frontier models can be
// added later with another base URL and an API key.
// Usage: node bench/run_model_compare.mjs --models <id,id> [options]
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { argValue, hasFlag, sleep } from "./lib/common.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const EVAL_SCRIPT = path.join(HERE, "run_agent_eval.mjs");
const KINDS = ["coding", "review", "re", "data"];
const RATE_LIMIT_RE = /PROMOTION_MODEL_LIMIT_REACHED|provider returned 429|rate_limit|HTTP 429|rate limit exceeded/i;
const HELP = [
  "VANTA model comparison (single-prompt baseline for each model vs the shipped VANTA Agent result)",
  "  node bench/run_model_compare.mjs --models <id,id> [options]",
  "",
  "Options:",
  "  --models <a,b>            comma-separated model ids to test (required)",
  "  --base-url <url>          OpenAI-compatible base URL (default https://ai-gateway.kilo.ai/api/v1)",
  "  --api-key-env <ENV_NAME>  read an optional bearer token for the endpoint from this env var (value is never logged)",
  "  --out <path>              comparison JSON (default bench/results/compare.json); rows merge by model id + base URL",
  "  --agent-ref <path>        shipped agent result for the VANTA Agent row (default bench/results/agent.json)",
  "  --delay-ms <n>            delay between baseline calls (default 1500)",
  "  --model-timeout-ms <n>    max time for one model run (default 900000)",
  "  --fresh                   ignore an existing comparison file and start from empty",
  "  --help",
].join("\n");

function round4(n) {
  return typeof n === "number" && Number.isFinite(n) ? Math.round(n * 10000) / 10000 : null;
}

export function modelKey(id, baseUrl) {
  return `${id}@${String(baseUrl || "").trim().replace(/\/+$/, "")}`;
}

/** Only rows with a usable score (ok or partial) are ranked. */
export function isRankedModel(m) {
  return Boolean(m) && (m.status === "ok" || m.status === "partial");
}

/** Turn one run_agent_eval.mjs baseline result into a comparison model row. */
export function entryFromEvalResult({ id, baseUrl, result }) {
  const tasks = (result?.tasks || []).map((t) => {
    const m = t.modes?.baseline || {};
    return {
      id: t.id,
      kind: t.kind,
      pass: Boolean(m.pass),
      detail: String(m.detail || "").slice(0, 240),
      duration_ms: typeof m.duration_ms === "number" ? m.duration_ms : null,
      responded_model: m.responded_model || null,
    };
  });
  const n = tasks.length;
  const passed = tasks.filter((t) => t.pass).length;
  const errors = tasks.filter((t) => /^error:/i.test(t.detail)).length;
  const status = n === 0 ? "error" : errors === 0 ? "ok" : errors === n ? "error" : "partial";
  const responded = [...new Set(tasks.map((t) => t.responded_model).filter(Boolean))];
  const byKind = {};
  for (const kind of KINDS) {
    const k = tasks.filter((t) => t.kind === kind);
    if (!k.length) continue;
    const kp = k.filter((t) => t.pass).length;
    byKind[kind] = { n: k.length, passed: kp, pass_rate: round4(kp / k.length) };
  }
  const firstError = tasks.find((t) => /^error:/i.test(t.detail))?.detail || null;
  return {
    key: modelKey(id, baseUrl),
    id,
    base_url: baseUrl,
    status,
    n,
    passed,
    pass_rate: n ? round4(passed / n) : null,
    errors,
    by_kind: byKind,
    responded_models: responded,
    error: status === "ok" ? null : firstError,
    tasks,
  };
}

/** Merge model rows and build the ranked leaderboard. Pure; used by tests. */
export function buildCompare({ existing = null, runs = [], agentRef = null, updated = new Date().toISOString().slice(0, 10) } = {}) {
  const byKey = new Map();
  for (const m of existing?.models || []) if (m && m.key) byKey.set(m.key, m);
  for (const m of runs) if (m && m.key) byKey.set(m.key, m);
  const models = [...byKey.values()].sort(
    (a, b) =>
      (b.passed ?? -1) - (a.passed ?? -1) ||
      String(a.id).localeCompare(String(b.id)) ||
      String(a.base_url).localeCompare(String(b.base_url)),
  );
  const ranked = [];
  const ref = agentRef?.summary?.agent;
  const agentModel = agentRef?.config?.model || null;
  if (ref && typeof ref.passed === "number" && typeof ref.n === "number" && ref.n > 0) {
    ranked.push({
      entry: `VANTA Agent (harness + tools, ${agentModel || "routed model"})`,
      kind: "agent",
      model: agentModel,
      passed: ref.passed,
      n: ref.n,
      pass_rate: ref.pass_rate ?? round4(ref.passed / ref.n),
      by_kind: ref.by_kind || {},
    });
  }
  const base = agentRef?.summary?.baseline;
  if (base && typeof base.passed === "number" && typeof base.n === "number" && base.n > 0) {
    ranked.push({
      entry: `${agentModel || "routed model"} (no tools, single prompt; same model as VANTA Agent)`,
      kind: "baseline",
      status: "ok",
      errors: 0,
      model: agentModel,
      passed: base.passed,
      n: base.n,
      pass_rate: base.pass_rate ?? round4(base.passed / base.n),
      by_kind: base.by_kind || {},
    });
  }
  for (const m of models) {
    if (!isRankedModel(m)) continue;
    const responded = Array.isArray(m.responded_models) && m.responded_models.length ? m.responded_models.join(", ") : m.id;
    const partialNote = m.status === "partial" ? `, partial: ${m.errors} task errors` : "";
    ranked.push({
      entry: `${m.id} (no tools, single prompt${partialNote})`,
      kind: "baseline",
      status: m.status,
      errors: m.errors || 0,
      model: responded,
      passed: m.passed,
      n: m.n,
      pass_rate: m.pass_rate ?? (m.n ? round4(m.passed / m.n) : null),
      by_kind: m.by_kind || {},
    });
  }
  ranked.sort(
    (a, b) =>
      b.passed - a.passed ||
      (b.pass_rate ?? 0) - (a.pass_rate ?? 0) ||
      (a.errors ?? 0) - (b.errors ?? 0) ||
      (a.kind === b.kind ? 0 : a.kind === "agent" ? -1 : 1) ||
      a.entry.localeCompare(b.entry),
  );
  const leaderboard = ranked.map((r, i) => ({ rank: i + 1, ...r }));
  const suiteN = leaderboard.length ? Math.max(...leaderboard.map((r) => r.n)) : (models[0]?.n ?? null);
  return {
    schema: 1,
    updated,
    suite: { n: suiteN, areas: KINDS },
    protocol:
      "Other entries: one model call, no tools, same tasks and prompts as the shipped baseline (bench/run_agent_eval.mjs --mode baseline). VANTA Agent and same-model baseline entries: shipped result from bench/results/agent.json on the same suite.",
    reference_agent: ref
      ? {
          model: agentRef?.config?.model || null,
          passed: ref.passed,
          n: ref.n,
          pass_rate: ref.pass_rate ?? round4(ref.passed / ref.n),
          by_kind: ref.by_kind || {},
          source: "bench/results/agent.json",
        }
      : null,
    models,
    leaderboard,
    notes: [
      "Models with status ok or partial are ranked; partial rows show how many tasks errored and count those tasks as not passed. rate_limited, timeout and error rows (no usable score) stay in models and are listed as unranked.",
      "Other entries use no tools. The VANTA Agent entry has a tool loop in coding mode and read-only tools in review and investigate modes, so this compares the shipped agent with strong single-prompt models, not with frontier-lab agent products. Rows with the same score rank clean runs (no task errors) ahead of partial runs.",
      "Frontier-lab flagship models need a paid API key: set the repository secret FRONTIER_API_KEY and dispatch .github/workflows/eval-compare.yml with the provider base URL and model ids to add rows.",
    ],
  };
}

function kindCell(row, kind) {
  const k = row.by_kind?.[kind];
  return k && typeof k.passed === "number" && typeof k.n === "number" ? `${k.passed}/${k.n}` : "—";
}

function pctText(rate) {
  return typeof rate === "number" && Number.isFinite(rate) ? `${Math.round(rate * 1000) / 10}%` : "—";
}

/** Markdown table for logs and docs. Pure; used by tests. */
export function renderMarkdown(compare) {
  const lines = [
    `Model comparison on the VANTA ${compare?.suite?.n ?? ""}-task suite (updated ${compare?.updated || "unknown"})`,
    "",
    "| Rank | Entry | Passed | Pass rate | Coding | Review | RE | Data |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of compare?.leaderboard || []) {
    lines.push(
      `| ${r.rank} | ${r.entry} | ${r.passed}/${r.n} | ${pctText(r.pass_rate)} | ${kindCell(r, "coding")} | ${kindCell(r, "review")} | ${kindCell(r, "re")} | ${kindCell(r, "data")} |`,
    );
  }
  const unranked = (compare?.models || []).filter((m) => !isRankedModel(m));
  if (unranked.length) {
    lines.push("", "Unranked (not counted as a score):");
    for (const m of unranked) {
      lines.push(`- ${m.id} @ ${m.base_url}: ${m.status}${m.error ? ` (${String(m.error).slice(0, 160)})` : ""}`);
    }
  }
  return lines.join("\n");
}

function runChild(script, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, Math.max(1000, timeoutMs));
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
      process.stderr.write(d);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}\n${error.message}`, timedOut });
    });
  });
}

async function runOneModel({ id, baseUrl, apiKeyEnv, delayMs, timeoutMs, dir, index, total }) {
  const outFile = path.join(dir, `model-${index}.json`);
  const args = [
    "--mode", "baseline",
    "--only", "all",
    "--model", id,
    "--fallback", "none",
    "--base-url", baseUrl,
    "--out", outFile,
    "--delay-ms", String(delayMs),
  ];
  if (apiKeyEnv) args.push("--api-key-env", apiKeyEnv);
  console.error(`[compare] ${index + 1}/${total} start ${id} @ ${baseUrl}`);
  const run = await runChild(EVAL_SCRIPT, args, { env: process.env, timeoutMs });
  if (existsSync(outFile)) {
    try {
      const result = JSON.parse(await readFile(outFile, "utf8"));
      const entry = entryFromEvalResult({ id, baseUrl, result });
      if (entry.status !== "ok" && !entry.error) {
        entry.error = (run.stderr || "").trim().split("\n").slice(-3).join(" ").slice(0, 400) || `exit ${run.code}`;
      }
      console.error(`[compare] ${index + 1}/${total} done ${id} status=${entry.status} passed=${entry.passed}/${entry.n}`);
      return entry;
    } catch {
      // fall through to a failure record
    }
  }
  const blob = `${run.stderr}\n${run.stdout}`;
  const status = run.timedOut ? "timeout" : RATE_LIMIT_RE.test(blob) ? "rate_limited" : "error";
  const tail = run.timedOut ? `model run exceeded ${timeoutMs} ms` : blob.trim().split("\n").slice(-4).join(" ").slice(0, 400) || `exit ${run.code}`;
  console.error(`[compare] ${index + 1}/${total} done ${id} status=${status}`);
  return {
    key: modelKey(id, baseUrl),
    id,
    base_url: baseUrl,
    status,
    n: 0,
    passed: 0,
    pass_rate: null,
    errors: 0,
    by_kind: {},
    responded_models: [],
    error: tail,
    tasks: [],
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    console.log(HELP);
    return;
  }
  const models = String(argValue(args, "--models", "") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!models.length) {
    console.error("--models is required (comma-separated model ids)");
    process.exit(2);
  }
  const baseUrl = String(argValue(args, "--base-url", "https://ai-gateway.kilo.ai/api/v1") || "").trim();
  if (!baseUrl) {
    console.error("--base-url must not be empty");
    process.exit(2);
  }
  const apiKeyEnvArg = argValue(args, "--api-key-env");
  const apiKeyEnv = typeof apiKeyEnvArg === "string" && apiKeyEnvArg.trim() ? apiKeyEnvArg.trim() : null;
  if (apiKeyEnv && !String(process.env[apiKeyEnv] || "").trim()) {
    console.error(`--api-key-env ${apiKeyEnv}: environment variable is empty or not set`);
    process.exit(2);
  }
  const outPath = path.resolve(String(argValue(args, "--out", path.join(HERE, "results", "compare.json")) || ""));
  const agentRefPath = path.resolve(String(argValue(args, "--agent-ref", path.join(HERE, "results", "agent.json")) || ""));
  const delayMs = Number(String(argValue(args, "--delay-ms", "1500"))) || 0;
  const timeoutMs = Number(String(argValue(args, "--model-timeout-ms", "900000"))) || 900000;
  const fresh = hasFlag(args, "--fresh");
  let existing = null;
  if (!fresh && existsSync(outPath)) {
    try {
      existing = JSON.parse(await readFile(outPath, "utf8"));
    } catch {
      existing = null;
    }
  }
  let agentRef = null;
  if (existsSync(agentRefPath)) {
    try {
      agentRef = JSON.parse(await readFile(agentRefPath, "utf8"));
    } catch {
      agentRef = null;
    }
  } else {
    console.error(`[compare] warning: no agent reference at ${agentRefPath}`);
  }
  const work = await mkdtemp(path.join(os.tmpdir(), "vanta-compare-"));
  const runs = [];
  try {
    for (let i = 0; i < models.length; i++) {
      runs.push(await runOneModel({ id: models[i], baseUrl, apiKeyEnv, delayMs, timeoutMs, dir: work, index: i, total: models.length }));
      if (i + 1 < models.length && delayMs > 0) await sleep(delayMs);
    }
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
  const compare = buildCompare({ existing, runs, agentRef });
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(compare, null, 2)}\n`, "utf8");
  console.error(`[compare] wrote ${outPath}`);
  console.log(renderMarkdown(compare));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error(`[compare] fatal: ${e?.stack || e}`);
    process.exit(1);
  });
}
