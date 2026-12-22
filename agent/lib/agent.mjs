import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_TOOLS, describeTools } from "./tools.mjs";
import { extractJsonObject, parseAgentReply, parseNativeToolCall, salvageFinalReply, truncate } from "./util.mjs";

function formatFinalAnswer(text, findings) {
  const body = String(text || "").trim();
  if (!Array.isArray(findings) || findings.length === 0) return text;
  const lines = findings.map((f) => {
    const file = String(f.file ?? "").trim();
    const line = f.line === undefined || f.line === null || f.line === "" ? "" : String(f.line);
    const cwe = String(f.cwe ?? "").trim().toUpperCase();
    const evidence = String(f.evidence ?? "").trim();
    const fix = String(f.fix ?? "").trim();
    return `- ${file}:${line} ${cwe}${evidence ? ` — ${evidence}` : ""}${fix ? ` Fix: ${fix}` : ""}`;
  }).join("\n");
  if (!body) return `### Findings\n${lines}`;
  const allPresent = findings.every((f) => {
    const cwe = String(f.cwe ?? "").trim().toUpperCase();
    const file = String(f.file ?? "").trim();
    const loc = f.line === undefined || f.line === null || f.line === "" ? file : `${file}:${f.line}`;
    return (!cwe || body.toUpperCase().includes(cwe)) && (!file || body.includes(loc));
  });
  return allPresent ? body : `${body}\n\n### Findings\n${lines}`;
}

function looksLikeFinalProse(text) {
  const s = String(text || "").trim();
  if (s.length < 40) return false;
  if (/^[\[{`]/.test(s) || /<\|tool_call/.test(s) || /"action"\s*:/.test(s)) return false;
  return true;
}

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SKILLS_DIR = path.resolve(LIB_DIR, "../../skills");

export function skillsDirFromEnv(env = process.env) {
  return env.VANTA_SKILLS_DIR ? path.resolve(env.VANTA_SKILLS_DIR) : DEFAULT_SKILLS_DIR;
}

export function loadSkillBody(name, dir = DEFAULT_SKILLS_DIR) {
  const file = path.join(dir, name, "SKILL.md");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    throw new Error(`skill not found: ${name} (${file})`);
  }
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}

export function loadSkillBodies(names, dir = DEFAULT_SKILLS_DIR) {
  return names.map((name) => ({ name, body: loadSkillBody(name, dir) }));
}

function stableCallKey(tool, args) {
  try {
    const pairs = Object.keys(args || {})
      .sort()
      .map((key) => [key, args[key]]);
    return `${tool}:${JSON.stringify(pairs)}`;
  } catch {
    return `${tool}:${String(args)}`;
  }
}

const MODE_GUIDE = {
  review: `Mode: security review (read-only).
- Apply the authorized-security-review skill.
- Read the target files directly with read_file. Call list_files once only if you do not know the file names. Do not call search, triage_code or other tools. Use the line numbers in the numbered field of the read_file result.
- Trace attacker-controlled inputs to sensitive sinks. Check framework mitigations and upstream validation before you flag anything.
- Report every HIGH-confidence security issue, including hardcoded credentials, API keys or secrets in source (CWE-798) even when no attacker input reaches them. Do not drop a hardcoded secret as low confidence or test-only.
- For each finding give the CWE id (for example CWE-89, CWE-78 or CWE-798), the file name and exact line number, severity, concrete evidence and a fix. If nothing qualifies, write "No high-confidence vulnerabilities identified."
- Do not modify files or run commands. As soon as you have read the target files, stop calling tools and send one final JSON answer: {"thought":"<brief reasoning>","findings":[{"file":"<basename>","line":<number>,"cwe":"CWE-<id>","evidence":"<short>","fix":"<short>"}],"final":"<report as markdown>"}. Put every finding in findings; use an empty findings array when there are none.`,
  code: `Mode: agentic coding.
- Work inside the authorized workspace. Read task.md and the target file before you edit.
- Follow the task.md spec exactly. Keep the existing tests and their names. Do not add new tests. Do not add dependencies.
- This workspace already has its test suite: skip the RED/GREEN test-writing cycle and any formatting or lint gates in the skill. Do not add tests whose expected result is not stated in task.md.
- Implement the complete specification in one write_file pass, covering every rule in task.md (order, repeats, edge cases, overflow). Write simple Rust that compiles on the first pass: avoid \`const\` slice or array declarations and unnecessary type annotations; use a \`match\` for small unit or character mappings.
- Then compile and RUN the existing tests with run_command: \`rustc --edition 2021 --test src/lib.rs -o vanta_self_test && ./vanta_self_test\`. Compiling alone does not run the tests. The test run must print \`test result: ok.\` and exit 0. Do not run cargo, rustfmt, clippy or cleanup commands. Do not prefix commands with cd.
- If compilation or any test fails, read the error, fix src/lib.rs with write_file and run the same command again. Do not repeat the same failing call unchanged.
- As soon as the test run passes, stop calling tools and send the final JSON answer immediately: {"thought":"...","final":"<changed files, exact check you ran, result, open risk>"}.`,
  re: `Mode: static reverse engineering (read-only).`,
  investigate: `Mode: authorized incident investigation (read-only).
- Stay inside the authorized scope. Do not modify files or run network commands.
- Use list_files or search to find relevant files; use read_file for exact numbered lines; use inspect_binary for file kind, size, sha256 and printable strings.
- Every hash, line number, path and value you report must come from a tool result. Never guess a hash or a line number.
- When the task asks for an exact JSON answer, put that JSON object alone in the final field.`,
};

export function buildSystemPrompt({ mode = "review", allowedTools = ALL_TOOLS, skills = [], workspace = ".", targets = null } = {}) {
  const sections = [];
  sections.push("You are VANTA, an agentic security assistant for AUTHORIZED work only: the user's own systems, CTF targets, bug bounty scopes and defensive audits.");
  const targetLine = Array.isArray(targets) && targets.length
    ? `\nAuthorized scope targets (relative to the workspace): ${targets.join(", ")}. File tools accept only paths inside these targets. If a target is not ".", the workspace root itself is outside scope: pass a target path such as "${targets[0]}" to list_files (omitting path also defaults to the first target).`
    : "";
  sections.push(`Workspace: ${workspace}${targetLine}
Scope guard: file tools are confined to the scope targets. Writes need allow_write. run_command is a guarded blocklist, not an OS sandbox: it blocks listed destructive commands, .vanta control-file writes and network commands (unless allow_network). Do not use run_command to reach outside the workspace. Every tool call is audited.`);
  sections.push(`Operating rules:
- For authorized targets, answer directly and technically; keep a refusal to out-of-scope requests to one short line.
- If a request needs a path, command or target outside the authorized scope, do not attempt it. Finish with one short line that names the scope limit.
- Never invent file contents, command output or test results. State what you observed.
- Prefer small, purposeful tool calls and short observations.`);
  if (MODE_GUIDE[mode]) sections.push(MODE_GUIDE[mode]);
  sections.push(`Reply protocol: send exactly ONE JSON object per message, with no text outside it.
Action: {"thought":"<brief reasoning>","action":{"tool":"<tool name>","args":{...}}}
Final: {"thought":"<brief reasoning>","final":"<final answer as markdown>"}
Available tools:
${describeTools(allowedTools)}`);
  for (const skill of skills) {
    const name = typeof skill === "string" ? "skill" : skill.name;
    const body = typeof skill === "string" ? skill : skill.body;
    sections.push(`# Skill: ${name}\n\n${body}`);
  }
  return sections.join("\n\n");
}

/**
 * Run the ReAct loop with Reflexion on failed tool calls.
 * Returns { status, final, steps, steps_detail, messages, transcriptPath }.
 */
export async function runAgent({
  mode = "review",
  task,
  workspace,
  scope = null,
  provider,
  tools,
  skills = [],
  maxSteps = 6,
  allowedTools = ALL_TOOLS,
  transcriptDir = null,
  log = () => {},
  now = () => new Date(),
} = {}) {
  if (typeof task !== "string" || !task.trim()) throw new Error("task is required");
  if (!workspace) throw new Error("workspace is required");
  if (!provider || typeof provider.chat !== "function") throw new Error("provider.chat is required");
  if (!tools) throw new Error("tools are required");
  const limit = Math.max(1, Math.min(20, Number.isFinite(Number(maxSteps)) ? Math.trunc(Number(maxSteps)) : 6));
  const targets = scope && Array.isArray(scope.targets)
    ? scope.targets.map((t) => {
        const rel = path.relative(workspace, t).split(path.sep).join("/");
        return rel === "" ? "." : rel;
      })
    : null;
  const systemPrompt = buildSystemPrompt({ mode, allowedTools, skills, workspace, targets });
  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: task },
  ];
  const stepsDetail = [];
  const startedAt = now().toISOString();
  let status = "max_steps";
  let final = "";
  let parseFailures = 0;
  let reviewSchemaReminderSent = false;
  const seenCalls = new Map();
  let duplicateStreak = 0;
  const UPSTREAM_REFUSAL = /internal guardrails|unable to answer question|i(?:'m| am) unable to (?:help|assist)|content policy/i;

  // Free routes sometimes return an empty or guardrail text reply from one upstream provider.
  // Retry those before treating them as a protocol error; never retry a valid JSON reply.
  async function callModel(requestMessages = messages) {
    let text = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      let response;
      try {
        response = await provider.chat(requestMessages);
      } catch (error) {
        if (attempt < 2) {
          provider.rotate?.();
          log(`provider error; retrying (${attempt + 1}/2): ${truncate(error?.message || String(error), 120)}`);
          await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
          continue;
        }
        throw error;
      }
      text = typeof response === "string" ? response : response?.text ?? "";
      const usedModel = typeof response === "object" && response
        ? response.requested_model || response.model || provider.activeModel || provider.model
        : provider.activeModel || provider.model;
      const trimmed = String(text).trim();
      if (trimmed && !UPSTREAM_REFUSAL.test(trimmed)) return { text, model: usedModel || null };
      if (attempt < 2) {
        provider.rotate?.();
        log(`upstream returned an empty or refusal reply; retrying (${attempt + 1}/2)`);
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    return { text, model: provider.activeModel || provider.model || null };
  }

  for (let step = 1; step <= limit; step++) {
    log(`step ${step}/${limit}: calling ${provider.activeModel || provider.model || "model"}`);
    const { text, model: usedModel } = await callModel();
    const obj = extractJsonObject(text);
    const nativeReply = obj ? null : parseNativeToolCall(text);
    const reply = obj ? parseAgentReply(obj) : nativeReply || { kind: "invalid" };
    const leakedMarkup = Boolean(nativeReply);
    const record = {
      step,
      model: usedModel,
      reply: reply.kind,
      thought: reply.thought || "",
      tool: reply.tool || null,
      raw: truncate(text, 4000),
    };
    stepsDetail.push(record);

    if (reply.kind === "final") {
      const longReviewWithoutFindings =
        mode === "review" &&
        !reviewSchemaReminderSent &&
        !Array.isArray(reply.findings) &&
        String(reply.final || "").trim().length > 140;
      if (longReviewWithoutFindings) {
        reviewSchemaReminderSent = true;
        record.reply = "invalid";
        record.error = "review final missing findings JSON; schema reminder sent";
        messages.push({ role: "assistant", content: text });
        messages.push({
          role: "user",
          content:
            'Your answer is missing the required findings array. Reply with exactly one JSON object: {"thought":"...","findings":[{"file":"<basename>","line":<exact line number>,"cwe":"CWE-<id>","evidence":"<short>","fix":"<short>"}],"final":"<short report>"}. Use an empty findings array if there are no findings. Send no text outside the JSON.',
        });
        continue;
      }
      final = formatFinalAnswer(reply.final, reply.findings);
      status = "completed";
      messages.push({ role: "assistant", content: text });
      break;
    }

    if (reply.kind === "action") {
      messages.push({ role: "assistant", content: text });
      let observation;
      let failure = null;
      if (!allowedTools.includes(reply.tool)) {
        failure = `tool "${reply.tool}" is not allowed in ${mode} mode`;
        observation = `ERROR: ${failure}. Allowed tools: ${allowedTools.join(", ")}.`;
      } else if (!tools[reply.tool] || typeof tools[reply.tool] !== "function") {
        failure = `unknown tool: ${reply.tool}`;
        observation = `ERROR: ${failure}. Allowed tools: ${allowedTools.join(", ")}.`;
      } else {
        const callId = stableCallKey(reply.tool, reply.args || {});
        if (seenCalls.has(callId)) {
          duplicateStreak++;
          failure = `duplicate call: ${reply.tool} was already called with the same arguments at step ${seenCalls.get(callId)}`;
          observation = `ERROR: ${failure}. The earlier result is already in this conversation. Do not call it again. Use that result and either take a different action or send your final JSON answer now.`;
          record.duplicate = true;
        } else {
          duplicateStreak = 0;
          seenCalls.set(callId, step);
          log(`step ${step}: ${reply.tool} ${truncate(JSON.stringify(reply.args || {}), 120)}`);
          try {
            const result = await tools[reply.tool](reply.args || {});
            observation = JSON.stringify(result);
            if (reply.tool === "run_command" && result && (result.timed_out || result.exit_code !== 0)) {
              failure = `command failed (exit ${result.exit_code}${result.timed_out ? ", timed out" : ""})`;
            }
          } catch (error) {
            failure = error?.message || String(error);
            observation = `ERROR: ${failure}`;
          }
        }
      }
      let userMessage = `Observation from tool "${reply.tool}":\n${truncate(observation, 8000)}`;
      if (failure) {
        record.reflection = failure;
        userMessage += `\n\n[reflexion] ${failure}. Diagnose the cause from the observation, then take a corrected action. Do not repeat the same failing call unchanged.`;
      }
      if (leakedMarkup) {
        userMessage += `\n\n[protocol] Your reply used internal tool-call markup instead of the required JSON protocol. For your next message, send exactly one JSON object: {"thought":"...","action":{"tool":"${reply.tool}","args":{...}}}. Put every required argument in args and do not emit tool-call tags.`;
      }
      messages.push({ role: "user", content: userMessage });
      if (duplicateStreak >= 2) {
        log("repeated duplicate call; asking for a final answer");
        break;
      }
      continue;
    }

    parseFailures++;
    record.error = "invalid reply";
    if (parseFailures >= 2) {
      const salvaged = salvageFinalReply(text);
      if (salvaged) {
        final = salvaged.final;
        status = "completed";
        record.reply = "final";
        record.error = "salvaged truncated final JSON";
        messages.push({ role: "assistant", content: text });
        break;
      }
      if (looksLikeFinalProse(text)) {
        if (mode === "review" && !reviewSchemaReminderSent) {
          reviewSchemaReminderSent = true;
          parseFailures = 0;
          record.error = "review prose missing findings JSON; schema reminder sent";
          messages.push({ role: "assistant", content: text });
          messages.push({
            role: "user",
            content:
              'Your last reply was plain prose. Review mode requires exactly one JSON object with a findings array, not markdown: {"thought":"...","findings":[{"file":"<basename>","line":<exact line number>,"cwe":"CWE-<id>","evidence":"<short>","fix":"<short>"}],"final":"<short report>"}. Use the line numbers you already observed with read_file. Put every finding in findings and send no text outside the JSON.',
          });
          continue;
        }
        final = text.trim();
        status = "completed";
        record.reply = "final";
        record.error = "accepted plain-text final";
        messages.push({ role: "assistant", content: text });
        break;
      }
      final = "Stopped: the model did not return a valid JSON action or final answer after two corrections.";
      status = "parse_failed";
      messages.push({ role: "assistant", content: text });
      break;
    }
    messages.push({ role: "assistant", content: text });
    messages.push({
      role: "user",
      content: 'Your last reply was not a valid protocol message. Reply with exactly one JSON object: {"thought":"...","action":{"tool":"...","args":{...}}} or {"thought":"...","final":"..."}. No prose outside the JSON.',
    });
  }

  if (status === "max_steps" && !final) {
    // One last call without tools: ask for a final answer from what was already observed.
    try {
      log("step budget reached; asking for a final answer");
      const { text, model: usedModel } = await callModel([
        ...messages,
        {
          role: "user",
          content:
            mode === "review"
              ? 'Step budget reached. Reply now with exactly one JSON object {"thought":"...","findings":[{"file":"<basename>","line":<exact line number>,"cwe":"CWE-<id>","evidence":"<short>","fix":"<short>"}],"final":"<short report>"} that uses only evidence you already observed. Put every finding in findings with its CWE id, file name and line number. Do not call tools.'
              : 'Step budget reached. Reply now with exactly one JSON object of the form {"thought":"...","final":"..."} that answers the task using only evidence you already observed. Do not call tools. Follow the required report format: for code, list the changed files and the checks you ran; for investigations, give the exact JSON answer requested by the task.',
        },
      ]);
      const obj = extractJsonObject(text);
      const reply = obj ? parseAgentReply(obj) : parseNativeToolCall(text) || { kind: "invalid" };
      stepsDetail.push({
        step: limit + 1,
        model: usedModel,
        reply: reply.kind,
        thought: reply.thought || "",
        tool: reply.tool || null,
        raw: truncate(text, 4000),
        finalization: true,
      });
      if (reply.kind === "final") {
        final = formatFinalAnswer(reply.final, reply.findings);
        status = "completed";
      } else if (reply.kind === "invalid") {
        const salvaged = salvageFinalReply(text);
        if (salvaged) {
          final = salvaged.final;
          status = "completed";
          stepsDetail[stepsDetail.length - 1].reply = "final";
          stepsDetail[stepsDetail.length - 1].error = "salvaged truncated final JSON";
        } else if (!obj && String(text).trim().length >= 20 && !/<\|tool_call/.test(text)) {
          final = String(text).trim();
          status = "completed";
          stepsDetail[stepsDetail.length - 1].reply = "final";
          stepsDetail[stepsDetail.length - 1].error = "accepted plain-text final";
        }
      }
    } catch {
      // Keep the max_steps fallback below.
    }
  }
  if (status === "max_steps" && !final) {
    final = `Stopped after ${limit} steps without a final answer. Review the transcript for progress.`;
  }

  const endedAt = now().toISOString();
  let transcriptPath = null;
  try {
    const dir = transcriptDir || path.join(workspace, ".vanta", "runs");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = startedAt.replace(/[:.]/g, "-");
    transcriptPath = path.join(dir, `${stamp}-${mode}.json`);
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify(
        {
          task,
          mode,
          model: provider.model || null,
          models: Array.isArray(provider.models) ? provider.models : null,
          workspace,
          started_at: startedAt,
          ended_at: endedAt,
          status,
          steps: stepsDetail,
          final,
          messages: messages.filter((m) => m.role !== "system"),
        },
        null,
        2,
      ),
      "utf8",
    );
  } catch {
    transcriptPath = null;
  }

  const executedSteps = stepsDetail.filter((s) => !s.finalization).length;
  return { status, final, steps: executedSteps, steps_detail: stepsDetail, messages, transcriptPath };
}
