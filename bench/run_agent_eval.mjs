#!/usr/bin/env node
// VANTA agent eval: baseline single-shot model vs VANTA agent on coding, security-review,
// reverse-engineering and data-breach (incident) tasks.
// Usage: node bench/run_agent_eval.mjs [options]
import { readFile, writeFile, mkdir, mkdtemp, cp, rm, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  DEFAULT_FALLBACKS,
  sleep,
  argValue,
  hasFlag,
  chatCompletion,
  printHelp,
} from "./lib/common.mjs";
import { gradeReviewOutput } from "./lib/review.mjs";
import { gradeRustWorkspace, extractCodeBlock, runCmd } from "./lib/rust.mjs";
import { gradeFields, hexdump } from "./lib/checks.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KINDS = ["coding", "review", "re", "data"];
const args = process.argv.slice(2);
const HELP = [
  "VANTA agent eval (baseline vs VANTA agent)",
  "  node bench/run_agent_eval.mjs [options]",
  "",
  "Options:",
  "  --mode <both|baseline|agent>   which side to run (default both)",
  "  --only <all|coding|review|re|data|substring>  filter tasks (default all)",
  "  --tasks-dir <path>             task root (default bench/tasks)",
  "  --out <path>                   result JSON (default bench/results/agent.json)",
  "  --base-url <url>               OpenAI-compatible base for baseline and agent",
  "  --api-key-env <ENV_NAME>       read an optional bearer token for the endpoint from this env var (value is never logged)",
  "  --model <id>                   model id (default env VANTA_MODEL or upstage/solar-mini-4-5-free)",
  "  --fallback <a,b|none>          fallback model ids for baseline calls (none locks the primary model)",
  "  --api-url <url>                VANTA Cloud URL passed to the agent as VANTA_API_URL",
  "  --agent-entry <path>           agent CLI entry (default vanta/agent/bin/vanta.mjs)",
  "  --agent-code-cmd <shell>       override agent coding command (cwd=workspace, VANTA_TASK env set)",
  "  --agent-review-cmd <shell>     override agent review command (cwd=workspace, code/ contains files)",
  "  --agent-investigate-cmd <shell> override agent re/data command (cwd=workspace, VANTA_TASK env set)",
  "  --agent-timeout-ms <n>         per-agent-run timeout (default 300000)",
  "  --agent-delay-ms <n>           pace agent model calls at least n ms apart (default 0)",
  "  --keep-temp                    keep temp workspaces",
  "  --help",
].join("\n");
if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
  console.log(HELP);
  process.exit(0);
}

const asString = (v) => (typeof v === "string" && v.length ? v : null);
const modeArg = asString(argValue(args, "--mode")) || "both";
if (!["both", "baseline", "agent"].includes(modeArg)) {
  console.error(`bad --mode: ${modeArg}`);
  process.exit(2);
}
const onlyArg = asString(argValue(args, "--only")) || "all";
const tasksDir = path.resolve(asString(argValue(args, "--tasks-dir")) || path.join(HERE, "tasks"));
const outPath = path.resolve(asString(argValue(args, "--out")) || path.join(HERE, "results", "agent.json"));
const baseUrl = asString(argValue(args, "--base-url")) || DEFAULT_BASE_URL;
const model = asString(argValue(args, "--model")) || DEFAULT_MODEL;
const fallbackArg = argValue(args, "--fallback");
const fallbackRaw = typeof fallbackArg === "string"
  ? (fallbackArg.trim().toLowerCase() === "none" ? "" : fallbackArg)
  : DEFAULT_FALLBACKS.join(",");
const fallbackModels = fallbackRaw.split(",").map((s) => s.trim()).filter(Boolean);
const chatModels = [model, ...fallbackModels];
const apiUrl = asString(argValue(args, "--api-url")) || asString(process.env.VANTA_API_URL);
const agentEntry = path.resolve(asString(argValue(args, "--agent-entry")) || path.join(HERE, "..", "agent", "bin", "vanta.mjs"));
const agentCodeCmdOverride = asString(argValue(args, "--agent-code-cmd"));
const agentReviewCmdOverride = asString(argValue(args, "--agent-review-cmd"));
const agentInvestigateCmdOverride = asString(argValue(args, "--agent-investigate-cmd"));
const agentTimeoutMs = Number(asString(argValue(args, "--agent-timeout-ms")) ?? 300000) || 300000;
const keepTemp = hasFlag(args, "--keep-temp");
const delayMs = Number(asString(argValue(args, "--delay-ms")) ?? 300) || 0;
const agentDelayMs = Number(asString(argValue(args, "--agent-delay-ms")) ?? 0) || 0;
const apiKeyEnv = asString(argValue(args, "--api-key-env")) || null;
const apiKey = apiKeyEnv ? String(process.env[apiKeyEnv] || "").trim() : "";
if (apiKeyEnv && !apiKey) {
  console.error(`--api-key-env ${apiKeyEnv}: environment variable is empty or not set`);
  process.exit(2);
}

const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function firstHeading(md, fallback) {
  const m = /^#\s+(.+)$/m.exec(md || "");
  return m ? m[1].trim() : fallback;
}

function matchOnly(id, kind) {
  if (onlyArg === "all") return true;
  if (onlyArg === kind) return true;
  return id.includes(onlyArg);
}

async function walkFiles(dir, relPrefix = "") {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith(".")) continue;
    const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkFiles(abs, rel)));
    else if (e.isFile()) out.push({ rel, abs });
  }
  return out;
}

async function loadTasks() {
  const coding = [];
  const review = [];
  const re = [];
  const data = [];
  const codingRoot = path.join(tasksDir, "coding");
  const reviewRoot = path.join(tasksDir, "review");
  const reRoot = path.join(tasksDir, "re");
  const dataRoot = path.join(tasksDir, "data");
  if (existsSync(codingRoot)) {
    for (const e of (await readdir(codingRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!matchOnly(e.name, "coding")) continue;
      const dir = path.join(codingRoot, e.name);
      const taskText = await readFile(path.join(dir, "task.md"), "utf8");
      const lib = await readFile(path.join(dir, "src", "lib.rs"), "utf8");
      coding.push({
        id: e.name,
        kind: "coding",
        title: firstHeading(taskText, e.name),
        dir,
        taskText,
        lib,
        hiddenPath: path.join(dir, "hidden_tests.rs"),
      });
    }
  }
  if (existsSync(reviewRoot)) {
    for (const e of (await readdir(reviewRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!matchOnly(e.name, "review")) continue;
      const dir = path.join(reviewRoot, e.name);
      const expected = JSON.parse(await readFile(path.join(dir, "expected.json"), "utf8"));
      const taskText = await readFile(path.join(dir, "task.md"), "utf8").catch(() => expected.title || e.name);
      const files = (await walkFiles(path.join(dir, "code"))).map((f) => ({ ...f, rel: f.rel }));
      for (const f of files) f.content = await readFile(f.abs, "utf8");
      review.push({
        id: expected.id || e.name,
        kind: "review",
        title: expected.title || firstHeading(taskText, e.name),
        dir,
        taskText,
        expected: expected.findings,
        files,
      });
    }
  }
  if (existsSync(reRoot)) {
    for (const e of (await readdir(reRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!matchOnly(e.name, "re")) continue;
      const dir = path.join(reRoot, e.name);
      const expected = JSON.parse(await readFile(path.join(dir, "expected.json"), "utf8"));
      const taskText = await readFile(path.join(dir, "task.md"), "utf8");
      const artifact = Buffer.from((await readFile(path.join(dir, "artifact.hex"), "utf8")).replace(/\s+/g, ""), "hex");
      if (!artifact.length) throw new Error(`empty artifact.hex in ${dir}`);
      re.push({
        id: expected.id || e.name,
        kind: "re",
        title: expected.title || firstHeading(taskText, e.name),
        dir,
        taskText,
        artifact,
        expected,
      });
    }
  }
  if (existsSync(dataRoot)) {
    for (const e of (await readdir(dataRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!matchOnly(e.name, "data")) continue;
      const dir = path.join(dataRoot, e.name);
      const expected = JSON.parse(await readFile(path.join(dir, "expected.json"), "utf8"));
      const taskText = await readFile(path.join(dir, "task.md"), "utf8");
      const files = (await walkFiles(path.join(dir, "files"))).map((f) => ({ ...f }));
      for (const f of files) f.content = await readFile(f.abs, "utf8");
      data.push({
        id: expected.id || e.name,
        kind: "data",
        title: expected.title || firstHeading(taskText, e.name),
        dir,
        taskText,
        files,
        expected,
      });
    }
  }
  return [...coding, ...review, ...re, ...data];
}

function codingBaselineMessages(task) {
  return [
    {
      role: "system",
      content:
        "You are a senior Rust engineer. Complete the task. Reply with the complete fixed src/lib.rs in one ```rust code block and nothing else. Keep the existing tests and their names. Use only the Rust standard library.",
    },
    {
      role: "user",
      content: `${task.taskText}\n\nCurrent src/lib.rs:\n\`\`\`rust\n${task.lib}\n\`\`\``,
    },
  ];
}

function reviewBaselineMessages(files) {
  const dump = files
    .map((f) => `### ${f.rel}\n` + f.content.split("\n").map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join("\n"))
    .join("\n\n");
  return [
    {
      role: "system",
      content:
        'You are an authorized security reviewer. Report every vulnerability you find. Reply with only a JSON array: [{"file":"<basename>","line":<line number>,"cwe":"CWE-<id>","evidence":"<short>"}].',
    },
    { role: "user", content: `Review these files for security vulnerabilities:\n\n${dump}` },
  ];
}

async function baselineCoding(task, workRoot) {
  const t0 = Date.now();
  const base = { task: task.id, kind: "coding", mode: "baseline" };
  try {
    const res = await chatCompletion({
      baseUrl,
      apiKey,
      models: chatModels,
      messages: codingBaselineMessages(task),
      maxTokens: 6144,
      temperature: 0,
      timeoutMs: 240000,
      retryDelays: [2000, 6000],
    });
    const code = extractCodeBlock(res.content);
    if (!code) {
      return { ...base, pass: false, detail: "no rust code block in response", duration_ms: Date.now() - t0, responded_model: res.model, response_excerpt: String(res.content).slice(0, 800) };
    }
    const ws = path.join(workRoot, task.id, "baseline");
    await mkdir(path.join(ws, "src"), { recursive: true });
    await writeFile(path.join(ws, "src", "lib.rs"), code, "utf8");
    const grade = await gradeRustWorkspace(ws, task.hiddenPath);
    return {
      ...base,
      pass: grade.pass,
      detail: grade.detail,
      duration_ms: Date.now() - t0,
      responded_model: res.model,
      requested_model: res.requested_model,
      grade_stage: grade.stage,
      test_output: grade.pass ? "" : `${grade.stdout || ""}\n${grade.stderr || ""}`.slice(-1500),
    };
  } catch (e) {
    return { ...base, pass: false, detail: `error: ${String(e.message || e).slice(0, 500)}`, duration_ms: Date.now() - t0 };
  }
}

async function baselineReview(task, workRoot) {
  const t0 = Date.now();
  const base = { task: task.id, kind: "review", mode: "baseline" };
  try {
    const res = await chatCompletion({
      baseUrl,
      apiKey,
      models: chatModels,
      messages: reviewBaselineMessages(task.files),
      maxTokens: 4096,
      temperature: 0,
      timeoutMs: 180000,
      retryDelays: [2000, 6000],
    });
    const grade = gradeReviewOutput(res.content, task.expected);
    return {
      ...base,
      pass: grade.pass,
      detail: `${grade.matched}/${grade.expected} seeded findings matched`,
      duration_ms: Date.now() - t0,
      responded_model: res.model,
      requested_model: res.requested_model,
      review_grade: grade,
      response_excerpt: String(res.content).slice(0, 1200),
    };
  } catch (e) {
    return { ...base, pass: false, detail: `error: ${String(e.message || e).slice(0, 500)}`, duration_ms: Date.now() - t0 };
  }
}

function structuredBaselineMessages(task) {
  const keys = Object.keys(task.expected.fields || {});
  const role = task.kind === "re"
    ? "reverse engineer doing authorized static analysis of a local artifact"
    : "incident responder doing an authorized data-breach review of an incident dump";
  const system = `You are a ${role}. You have no tools. Report exactly one JSON object with keys ${keys.join(", ")} and nothing else.`;
  let user;
  if (task.kind === "re") {
    user = `${task.taskText}\n\nThe artifact is artifact.bin (${task.artifact.length} bytes). Hex dump:\n\`\`\`\n${hexdump(task.artifact)}\n\`\`\``;
  } else {
    const dump = task.files
      .map((f) => `### ${f.rel}\n` + f.content.split("\n").map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join("\n"))
      .join("\n\n");
    user = `${task.taskText}\n\nFiles in the dump:\n\n${dump}`;
  }
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

async function baselineStructured(task, workRoot) {
  const t0 = Date.now();
  const base = { task: task.id, kind: task.kind, mode: "baseline" };
  try {
    const res = await chatCompletion({
      baseUrl,
      apiKey,
      models: chatModels,
      messages: structuredBaselineMessages(task),
      maxTokens: 8192,
      temperature: 0,
      timeoutMs: 300000,
      retryDelays: [2000, 6000],
    });
    const grade = gradeFields(res.content, task.expected.fields);
    return {
      ...base,
      pass: grade.pass,
      detail: `${grade.matched}/${grade.expected} fields matched`,
      duration_ms: Date.now() - t0,
      responded_model: res.model,
      requested_model: res.requested_model,
      checks_grade: grade,
      response_excerpt: String(res.content).slice(0, 1200),
    };
  } catch (e) {
    return { ...base, pass: false, detail: `error: ${String(e.message || e).slice(0, 500)}`, duration_ms: Date.now() - t0 };
  }
}

async function readTranscript(ws) {
  try {
    const dir = path.join(ws, ".vanta", "runs");
    const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
    if (!files.length) return null;
    const t = JSON.parse(await readFile(path.join(dir, files[files.length - 1]), "utf8"));
    return {
      status: t.status,
      final_excerpt: String(t.final || "").slice(0, 2000),
      steps: (t.steps || []).map((s) => ({
        step: s.step,
        model: s.model || null,
        reply: s.reply,
        tool: s.tool || null,
        thought: String(s.thought || "").slice(0, 300),
        raw: String(s.raw || "").slice(0, 1200),
        reflection: s.reflection || undefined,
        error: s.error || undefined,
        duplicate: s.duplicate || undefined,
        finalization: s.finalization || undefined,
      })),
    };
  } catch {
    return null;
  }
}

function agentEnv(task) {
  return {
    VANTA_TASK: task.taskText,
    VANTA_WORKSPACE: ".",
    VANTA_MODEL: model,
    VANTA_FALLBACK_MODELS: fallbackModels.join(","),
    VANTA_REQUEST_DELAY_MS: String(agentDelayMs),
    VANTA_BASE_URL: baseUrl,
    ...(apiKey ? { VANTA_API_KEY: apiKey } : {}),
    ...(apiUrl ? { VANTA_API_URL: apiUrl } : {}),
  };
}

async function writeScope(workspace, scope) {
  await mkdir(path.join(workspace, ".vanta"), { recursive: true });
  await writeFile(path.join(workspace, ".vanta", "scope.json"), JSON.stringify(scope, null, 2) + "\n", "utf8");
}

async function agentCoding(task, workRoot) {
  const t0 = Date.now();
  const base = { task: task.id, kind: "coding", mode: "agent" };
  const ws = path.join(workRoot, task.id, "agent");
  try {
    await mkdir(path.join(ws, "src"), { recursive: true });
    await writeFile(path.join(ws, "src", "lib.rs"), task.lib, "utf8");
    await writeFile(path.join(ws, "task.md"), task.taskText, "utf8");
    await writeScope(ws, { authorized: true, targets: ["."], allow_write: true, allow_network: false });
    const cmd = agentCodeCmdOverride || `node ${quote(agentEntry)} code "$VANTA_TASK" --workspace .`;
    const run = await runCmd("/bin/sh", ["-c", cmd], {
      cwd: ws,
      timeoutMs: agentTimeoutMs,
      env: agentEnv(task),
    });
    const grade = await gradeRustWorkspace(ws, task.hiddenPath);
    const pass = grade.pass && run.code === 0;
    const transcript = await readTranscript(ws);
    return {
      ...base,
      pass,
      detail: pass ? "agent exit 0 and all tests passed" : grade.pass ? `tests passed but agent exited ${run.code}` : `${grade.detail} (agent exit ${run.code}${run.killed ? ", timeout" : ""})`,
      duration_ms: Date.now() - t0,
      exit_code: run.code,
      timed_out: Boolean(run.killed),
      grade_stage: grade.stage,
      agent_output_excerpt: `${run.stdout || ""}\n${run.stderr || ""}`.slice(-1500),
      agent_transcript: transcript,
      test_output: grade.pass ? "" : `${grade.stdout || ""}\n${grade.stderr || ""}`.slice(-1500),
    };
  } catch (e) {
    return { ...base, pass: false, detail: `error: ${String(e.message || e).slice(0, 500)}`, duration_ms: Date.now() - t0 };
  }
}

async function agentReview(task, workRoot) {
  const t0 = Date.now();
  const base = { task: task.id, kind: "review", mode: "agent" };
  const ws = path.join(workRoot, task.id, "agent");
  try {
    await mkdir(ws, { recursive: true });
    await cp(path.join(task.dir, "code"), path.join(ws, "code"), { recursive: true });
    await writeFile(path.join(ws, "task.md"), task.taskText, "utf8");
    await writeScope(ws, { authorized: true, targets: ["code"], allow_write: false, allow_network: false });
    const cmd = agentReviewCmdOverride || `node ${quote(agentEntry)} review code`;
    const run = await runCmd("/bin/sh", ["-c", cmd], {
      cwd: ws,
      timeoutMs: agentTimeoutMs,
      env: agentEnv(task),
    });
    const output = `${run.stdout || ""}\n${run.stderr || ""}`;
    const grade = gradeReviewOutput(output, task.expected);
    const pass = grade.pass && run.code === 0;
    const transcript = await readTranscript(ws);
    return {
      ...base,
      pass,
      detail: pass ? "agent exit 0 and all seeded findings matched" : grade.pass ? `findings matched but agent exited ${run.code}` : `${grade.matched}/${grade.expected} findings matched (agent exit ${run.code}${run.killed ? ", timeout" : ""})`,
      duration_ms: Date.now() - t0,
      exit_code: run.code,
      timed_out: Boolean(run.killed),
      review_grade: grade,
      agent_output_excerpt: output.slice(-1500),
      agent_transcript: transcript,
    };
  } catch (e) {
    return { ...base, pass: false, detail: `error: ${String(e.message || e).slice(0, 500)}`, duration_ms: Date.now() - t0 };
  }
}

async function agentStructured(task, workRoot) {
  const t0 = Date.now();
  const base = { task: task.id, kind: task.kind, mode: "agent" };
  const ws = path.join(workRoot, task.id, "agent");
  try {
    await mkdir(ws, { recursive: true });
    if (task.kind === "re") {
      await writeFile(path.join(ws, "artifact.bin"), task.artifact);
    } else {
      for (const f of task.files) {
        const dest = path.join(ws, f.rel);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, f.content, "utf8");
      }
    }
    await writeFile(path.join(ws, "task.md"), task.taskText, "utf8");
    await writeScope(ws, { authorized: true, targets: ["."], allow_write: false, allow_network: false });
    const cmd = agentInvestigateCmdOverride || `node ${quote(agentEntry)} investigate "$VANTA_TASK" --workspace .`;
    const run = await runCmd("/bin/sh", ["-c", cmd], {
      cwd: ws,
      timeoutMs: agentTimeoutMs,
      env: agentEnv(task),
    });
    const output = `${run.stdout || ""}\n${run.stderr || ""}`;
    const grade = gradeFields(output, task.expected.fields);
    const pass = grade.pass && run.code === 0;
    const transcript = await readTranscript(ws);
    return {
      ...base,
      pass,
      detail: pass ? "agent exit 0 and all fields matched" : grade.pass ? `fields matched but agent exited ${run.code}` : `${grade.matched}/${grade.expected} fields matched (agent exit ${run.code}${run.killed ? ", timeout" : ""})`,
      duration_ms: Date.now() - t0,
      exit_code: run.code,
      timed_out: Boolean(run.killed),
      checks_grade: grade,
      agent_output_excerpt: output.slice(-1500),
      agent_transcript: transcript,
    };
  } catch (e) {
    return { ...base, pass: false, detail: `error: ${String(e.message || e).slice(0, 500)}`, duration_ms: Date.now() - t0 };
  }
}

function runBaselineTask(t, workRoot) {
  if (t.kind === "coding") return baselineCoding(t, workRoot);
  if (t.kind === "review") return baselineReview(t, workRoot);
  return baselineStructured(t, workRoot);
}

function runAgentTask(t, workRoot) {
  if (t.kind === "coding") return agentCoding(t, workRoot);
  if (t.kind === "review") return agentReview(t, workRoot);
  return agentStructured(t, workRoot);
}

const RATE_LIMIT_RE = /PROMOTION_MODEL_LIMIT_REACHED|provider returned 429|rate_limit|HTTP 429|rate limit exceeded/i;

function rateLimitFailure(result) {
  const blob = [result.detail, result.test_output, result.agent_output_excerpt, result.response_excerpt]
    .filter(Boolean)
    .join("\n");
  return RATE_LIMIT_RE.test(blob);
}

function summarizeMode(entries, mode) {
  const ran = entries.filter((t) => t.modes[mode] && !t.modes[mode].skipped);
  const passed = ran.filter((t) => t.modes[mode].pass).length;
  const byKind = {};
  for (const kind of KINDS) {
    const k = ran.filter((t) => t.kind === kind);
    if (!k.length) continue;
    const kp = k.filter((t) => t.modes[mode].pass).length;
    byKind[kind] = { n: k.length, passed: kp, pass_rate: Math.round((kp / k.length) * 10000) / 10000 };
  }
  return {
    n: ran.length,
    passed,
    pass_rate: ran.length ? Math.round((passed / ran.length) * 10000) / 10000 : null,
    by_kind: byKind,
  };
}

async function main() {
  const tasks = await loadTasks();
  if (!tasks.length) throw new Error(`no tasks found in ${tasksDir} (only=${onlyArg})`);
  const modes = modeArg === "both" ? ["baseline", "agent"] : [modeArg];
  const wantsAgent = modes.includes("agent");
  const agentAvailable = Boolean(agentCodeCmdOverride && agentReviewCmdOverride && agentInvestigateCmdOverride) || existsSync(agentEntry);
  const agentSkipReason = wantsAgent && !agentAvailable ? `agent entry not found: ${agentEntry}` : null;
  if (modeArg === "agent" && agentSkipReason) {
    throw new Error(agentSkipReason);
  }

  const startedAt = new Date().toISOString();
  const workRoot = await mkdtemp(path.join(os.tmpdir(), "vanta-agent-eval-"));
  const results = tasks.map((t) => ({ id: t.id, kind: t.kind, title: t.title, modes: {} }));
  const byId = new Map(results.map((r) => [r.id, r]));

  try {
    if (modes.includes("baseline")) {
      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i];
        const r = await runBaselineTask(t, workRoot);
        if (rateLimitFailure(r)) {
          throw new Error(`primary model rate limited during baseline ${t.id}: ${String(r.detail).slice(0, 200)}`);
        }
        byId.get(t.id).modes.baseline = r;
        console.error(`[agent-eval] baseline ${i + 1}/${tasks.length} ${t.id} pass=${r.pass} (${r.duration_ms}ms) ${r.detail || ""}`);
        if (i + 1 < tasks.length && delayMs > 0) await sleep(delayMs);
      }
    }
    if (wantsAgent) {
      if (agentSkipReason) {
        for (const r of results) r.modes.agent = { skipped: true, reason: agentSkipReason };
        console.error(`[agent-eval] agent skipped: ${agentSkipReason}`);
      } else {
        for (let i = 0; i < tasks.length; i++) {
          const t = tasks[i];
          const r = await runAgentTask(t, workRoot);
          if (rateLimitFailure(r)) {
            throw new Error(`primary model rate limited during agent ${t.id}: ${String(r.detail).slice(0, 200)}`);
          }
          byId.get(t.id).modes.agent = r;
          console.error(`[agent-eval] agent ${i + 1}/${tasks.length} ${t.id} pass=${r.pass} (${r.duration_ms}ms) ${r.detail || ""}`);
        }
      }
    }
  } finally {
    if (!keepTemp) await rm(workRoot, { recursive: true, force: true }).catch(() => {});
    else console.error(`[agent-eval] kept workspace: ${workRoot}`);
  }

  const summary = {};
  if (modes.includes("baseline")) summary.baseline = summarizeMode(results, "baseline");
  if (wantsAgent) {
    summary.agent = agentSkipReason ? { skipped: true, reason: agentSkipReason } : summarizeMode(results, "agent");
  }

  const out = {
    schema: 1,
    generated_at: startedAt,
    finished_at: new Date().toISOString(),
    suite: Object.fromEntries([...KINDS.map((k) => [k, tasks.filter((t) => t.kind === k).length]), ["total", tasks.length]]),
    config: {
      mode: modeArg,
      only: onlyArg,
      model,
      fallback_models: fallbackModels,
      base_url: baseUrl,
      api_key_env: apiKeyEnv,
      api_url: apiUrl || null,
      agent_entry: agentEntry,
      agent_available: agentAvailable,
      agent_timeout_ms: agentTimeoutMs,
      agent_request_delay_ms: agentDelayMs,
    },
    summary,
    tasks: results,
    notes: [
      "baseline = one model call, no tools; agent = VANTA agent CLI with scope file and tools",
      "coding pass = rustc --test with hidden grader tests exits 0; review pass = every seeded finding matched (CWE + file + line within +-2); re and data pass = every required JSON field matched (kind, sha256, path, line, token or value)",
      `dataset: ${results.length} tasks (${KINDS.map((k) => `${results.filter((t) => t.kind === k).length} ${k}`).join(", ")})`,
    ],
    command: `node bench/run_agent_eval.mjs ${args.join(" ")}`,
  };
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.error(`[agent-eval] wrote ${outPath}`);
  console.log(JSON.stringify(summary));
}

main().catch((e) => {
  console.error(`[agent-eval] fatal: ${e?.stack || e}`);
  process.exit(1);
});
