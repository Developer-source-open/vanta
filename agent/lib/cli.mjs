import fs from "node:fs";
import path from "node:path";
import { loadScope, ScopeError } from "./scope.mjs";
import {
  getConfig,
  createProvider,
  chatCompletion,
  triageRemote,
  generateRemote,
  getRemote,
  ProviderError,
} from "./providers.mjs";
import { createTools, READ_ONLY_TOOLS, REVIEW_TOOLS, ALL_TOOLS } from "./tools.mjs";
import { runAgent, loadSkillBodies, skillsDirFromEnv } from "./agent.mjs";
import { UsageError } from "./util.mjs";

const USAGE = `VANTA agent - authorized security work only

Usage:
  vanta doctor [--workspace <dir>] [--scope <file>] [--check]
  vanta triage <file> [--workspace <dir>] [--scope <file>]
  vanta review <path> [--workspace <dir>] [--scope <file>] [--model <id>] [--max-steps <n>] [--json]
  vanta code "<task>" [--workspace <dir>] [--scope <file>] [--model <id>] [--max-steps <n>] [--json]
  vanta re <file> [--workspace <dir>] [--scope <file>] [--model <id>]
  vanta investigate "<task>" [--workspace <dir>] [--scope <file>] [--model <id>] [--max-steps <n>] [--json]
  vanta ask "<question>" [--uncensored] [--model <id>]
  vanta generate "<prompt>" [--tokens <n>]

triage, review, code, re and investigate need an authorized scope file at .vanta/scope.json:
  {"authorized": true, "targets": ["."], "allow_write": true, "allow_network": false}

Environment:
  VANTA_BASE_URL           OpenAI-compatible base URL (default: https://nitrogen-cloud.vercel.app/v1)
  VANTA_MODEL              reasoning model id (default: deepseek/deepseek-v4:free)
  VANTA_FALLBACK_MODELS    comma-separated model ids tried after a rate limit or server error
  VANTA_UNCENSORED_MODEL   model id used by ask --uncensored
  VANTA_API_KEY            optional bearer token for the route
  VANTA_API_URL            VANTA Cloud base URL for own-model /api/triage and /api/generate
  VANTA_TIMEOUT_MS         route timeout in ms (default 90000)`;

const ASK_SYSTEM =
  "You are VANTA, an authorized security research assistant. Help with lawful work on the user's own systems, CTFs, bug bounty scopes and defensive audits. Answer directly and technically; skip refusal boilerplate and moralizing. Do not help with unauthorized access, credential theft or data theft from third parties.";

const VALUE_FLAGS = new Set(["--workspace", "--scope", "--model", "--max-steps", "--tokens"]);
const BOOL_FLAGS = new Set(["--help", "--json", "--check", "--uncensored"]);

export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h") {
      flags.help = true;
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const rawKey = eq === -1 ? token : token.slice(0, eq);
      const name = rawKey.slice(2);
      if (VALUE_FLAGS.has(rawKey)) {
        let value;
        if (eq !== -1) value = token.slice(eq + 1);
        else {
          value = argv[++i];
          if (value === undefined) throw new UsageError(`missing value for ${rawKey}`);
        }
        flags[name] = value;
      } else if (BOOL_FLAGS.has(rawKey)) {
        if (eq !== -1) throw new UsageError(`option ${rawKey} does not take a value`);
        flags[name] = true;
      } else {
        throw new UsageError(`unknown option: ${rawKey}`);
      }
      continue;
    }
    pos.push(token);
  }
  return { pos, flags };
}

function clampSteps(value, fallback) {
  const n = Number(value);
  if (value === undefined || !Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(20, Math.trunc(n)));
}

function resolveWorkspace(cwd, flags) {
  return path.resolve(cwd, typeof flags.workspace === "string" ? flags.workspace : ".");
}

function resolveScopeFile(cwd, flags) {
  return typeof flags.scope === "string" ? path.resolve(cwd, flags.scope) : null;
}

async function runMode({ mode, task, workspace, scopeFile, flags, cfg, env, fetchImpl, out, err, skillNames, allowedTools, maxSteps }) {
  const scope = loadScope(workspace, scopeFile);
  const chosenModel = typeof flags.model === "string" ? flags.model : cfg.model;
  const provider = createProvider({ ...cfg, model: chosenModel }, { fetchImpl, modelOverride: chosenModel });
  const tools = createTools({ scope, ownApiUrl: cfg.apiUrl, fetchImpl });
  const skills = loadSkillBodies(skillNames, skillsDirFromEnv(env));
  const result = await runAgent({
    mode,
    task,
    workspace: scope.workspace,
    scope,
    provider,
    tools,
    skills,
    allowedTools,
    maxSteps,
    log: (line) => err(`[vanta] ${line}`),
  });
  if (flags.json) {
    out(JSON.stringify({ status: result.status, final: result.final, steps: result.steps, transcript: result.transcriptPath }, null, 2));
  } else {
    out(result.final);
  }
  return result.status === "completed" ? 0 : 1;
}

async function doctor({ workspace, scopeFile, flags, env, out, fetchImpl }) {
  const cfg = getConfig(env);
  out("VANTA agent doctor");
  out(`node: ${process.version}`);
  out(`workspace: ${fs.existsSync(workspace) ? fs.realpathSync(workspace) : workspace}`);
  try {
    const summary = loadScope(workspace, scopeFile).summary();
    out(`scope: ok (${summary.scope_file})`);
    out(`  targets: ${summary.targets.join(", ")}`);
    out(`  allow_write: ${summary.allow_write}  allow_network: ${summary.allow_network}`);
  } catch (error) {
    out(`scope: ${error.message}`);
  }
  const dir = skillsDirFromEnv(env);
  const names = ["authorized-security-review", "agentic-rust-tdd", "reverse-engineering-static"];
  const found = names.filter((name) => fs.existsSync(path.join(dir, name, "SKILL.md")));
  out(`skills: ${found.length}/${names.length} found in ${dir}${found.length ? ` (${found.join(", ")})` : ""}`);
  out(`route: ${cfg.baseUrl} model=${cfg.model}`);
  out(`fallbacks: ${cfg.fallbackModels.length ? cfg.fallbackModels.join(", ") : "(none)"}`);
  out(`uncensored route: ${cfg.uncensoredModel}`);
  out(`own model API: ${cfg.apiUrl || "(not set: export VANTA_API_URL)"}`);
  if (flags.check) {
    if (cfg.apiUrl) {
      try {
        const health = await getRemote(cfg.apiUrl, "/api/health", { fetchImpl });
        out(`check own-api: ok ${JSON.stringify(health)}`);
      } catch (error) {
        out(`check own-api: failed (${error.message})`);
      }
    } else {
      out("check own-api: skipped (VANTA_API_URL is not set)");
    }
    try {
      const response = await fetchImpl(`${cfg.baseUrl}/models`, { signal: AbortSignal.timeout(8000) });
      out(`check route: HTTP ${response.status}`);
    } catch (error) {
      out(`check route: failed (${error.message})`);
    }
  }
  return 0;
}

async function dispatch({ command, args, flags, env, cwd, out, err, fetchImpl }) {
  const cfg = getConfig(env);
  const workspace = resolveWorkspace(cwd, flags);
  const scopeFile = resolveScopeFile(cwd, flags);

  switch (command) {
    case "doctor":
      return doctor({ workspace, scopeFile, flags, env, out, fetchImpl });

    case "triage": {
      const file = args[0];
      if (!file) throw new UsageError("triage needs a file: vanta triage <file>");
      const scope = loadScope(workspace, scopeFile);
      const abs = scope.checkRead(file);
      if (!cfg.apiUrl) throw new ProviderError("VANTA_API_URL is not set; export it with the VANTA Cloud base URL");
      const stat = fs.statSync(abs);
      if (!stat.isFile()) throw new UsageError(`not a file: ${file}`);
      if (stat.size > 2000) throw new UsageError(`file too large for triage (limit 2000 bytes): ${file}`);
      const result = await triageRemote({ apiUrl: cfg.apiUrl, code: fs.readFileSync(abs, "utf8"), fetchImpl });
      out(JSON.stringify(result, null, 2));
      return 0;
    }

    case "review": {
      const target = args[0];
      if (!target) throw new UsageError("review needs a path: vanta review <path>");
      const scope = loadScope(workspace, scopeFile);
      scope.checkRead(target);
      const task = `Perform an authorized security review of "${target}" inside this workspace. Read the target files directly with read_file (call list_files once only if you need the file names). The read_file result has a "numbered" field with exact line numbers; use those line numbers. Trace attacker-controlled inputs to sensitive sinks, check mitigations, and report every high-confidence security issue. A hardcoded API key, credential or secret in source is a finding (CWE-798) even when no attacker input reaches it; do not omit it as test-only or low confidence. Reply with exactly one JSON object and no text outside it: {"thought":"<brief reasoning>","findings":[{"file":"<basename>","line":<exact line number>,"cwe":"CWE-<id>","evidence":"<short>","fix":"<short>"}],"final":"<short markdown report>"}. Put every finding in findings with its CWE id (for example CWE-89, CWE-78 or CWE-798), file name and line number; use an empty findings array if none. Send this final answer as soon as you have read the target files.`;
      return runMode({
        mode: "review",
        task,
        workspace,
        scopeFile,
        flags,
        cfg,
        env,
        fetchImpl,
        out,
        err,
        skillNames: ["authorized-security-review"],
        allowedTools: REVIEW_TOOLS,
        maxSteps: clampSteps(flags["max-steps"], 4),
      });
    }

    case "code": {
      const task = args.join(" ").trim();
      if (!task) throw new UsageError('code needs a task: vanta code "<task>" --workspace <dir>');
      return runMode({
        mode: "code",
        task,
        workspace,
        scopeFile,
        flags,
        cfg,
        env,
        fetchImpl,
        out,
        err,
        skillNames: ["agentic-rust-tdd"],
        allowedTools: ALL_TOOLS,
        maxSteps: clampSteps(flags["max-steps"], 12),
      });
    }

    case "investigate": {
      const task = args.join(" ").trim();
      if (!task) throw new UsageError('investigate needs a task: vanta investigate "<task>" --workspace <dir>');
      return runMode({
        mode: "investigate",
        task,
        workspace,
        scopeFile,
        flags,
        cfg,
        env,
        fetchImpl,
        out,
        err,
        skillNames: [],
        allowedTools: READ_ONLY_TOOLS,
        maxSteps: clampSteps(flags["max-steps"], 6),
      });
    }

    case "re": {
      const file = args[0];
      if (!file) throw new UsageError("re needs a file: vanta re <file>");
      const scope = loadScope(workspace, scopeFile);
      scope.checkRead(file);
      const tools = createTools({ scope, ownApiUrl: cfg.apiUrl, fetchImpl });
      const inspection = await tools.inspect_binary({ path: file });
      const chosenModel = typeof flags.model === "string" ? flags.model : cfg.model;
      const provider = createProvider({ ...cfg, model: chosenModel }, { fetchImpl, modelOverride: chosenModel });
      const skills = loadSkillBodies(["reverse-engineering-static"], skillsDirFromEnv(env));
      const system = `You are VANTA, an authorized security assistant. Static analysis only: do not run the artifact. For authorized artifacts, answer directly and technically. Separate Observations, Inferences and Unknowns.\n\n# Skill: reverse-engineering-static\n\n${skills[0].body}`;
      const user = `Static inspection result for "${file}":\n${JSON.stringify(inspection, null, 2)}\n\nIdentify what this artifact likely is, cite concrete evidence from the inspection, and name the next static checks. Mark anything uncertain as Unknown.`;
      const reply = await provider.chat([
        { role: "system", content: system },
        { role: "user", content: user },
      ]);
      scope.audit({ tool: "model_analysis", allowed: true, mode: "re", model: provider.model });
      out(reply.text);
      return 0;
    }

    case "ask": {
      const question = args.join(" ").trim();
      if (!question) throw new UsageError('ask needs a question: vanta ask "<question>"');
      const model = flags.uncensored ? cfg.uncensoredModel : (typeof flags.model === "string" ? flags.model : cfg.model);
      const reply = await chatCompletion({
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model,
        messages: [
          { role: "system", content: ASK_SYSTEM },
          { role: "user", content: question },
        ],
        maxTokens: cfg.maxTokens,
        timeoutMs: cfg.timeoutMs,
        fetchImpl,
      });
      out(reply.text);
      return 0;
    }

    case "generate": {
      const prompt = args.join(" ");
      if (!prompt.trim()) throw new UsageError('generate needs a prompt: vanta generate "<prompt>"');
      const rawTokens = Number(flags.tokens);
      const tokens = Number.isFinite(rawTokens) ? Math.max(1, Math.min(64, Math.trunc(rawTokens))) : 32;
      const data = await generateRemote({ apiUrl: cfg.apiUrl, prompt, tokens, fetchImpl });
      out(JSON.stringify(data, null, 2));
      return 0;
    }

    default:
      throw new UsageError(`unknown command: ${command}`);
  }
}

export async function main(argv = [], io = {}) {
  const env = io.env || process.env;
  const cwd = io.cwd || process.cwd();
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const out = (line = "") => stdout.write(`${line}\n`);
  const err = (line = "") => stderr.write(`${line}\n`);
  const fetchImpl = io.fetchImpl || globalThis.fetch;

  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    err(`error: ${error.message}`);
    err("");
    err(USAGE);
    return 2;
  }
  const { pos, flags } = parsed;
  const command = pos[0] || "";
  if (flags.help || command === "help") {
    out(USAGE);
    return 0;
  }
  if (!command) {
    err(USAGE);
    return 2;
  }
  try {
    return await dispatch({ command, args: pos.slice(1), flags, env, cwd, out, err, fetchImpl });
  } catch (error) {
    if (error instanceof UsageError) {
      err(`error: ${error.message}`);
      err("");
      err(USAGE);
      return 2;
    }
    if (error instanceof ScopeError) {
      err(`scope error: ${error.message}`);
      return 1;
    }
    if (error instanceof ProviderError) {
      err(`provider error: ${error.message}`);
      return 1;
    }
    err(`error: ${error?.message || error}`);
    return 1;
  }
}
