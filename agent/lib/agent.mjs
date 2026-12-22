import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_TOOLS, describeTools } from "./tools.mjs";
import { extractJsonObject, parseAgentReply, truncate } from "./util.mjs";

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

const MODE_GUIDE = {
  review: `Mode: security review (read-only).
- Apply the authorized-security-review skill.
- Inspect the target files with list_files, read_file and search. Trace attacker-controlled inputs to sensitive sinks. Check framework mitigations and upstream validation before you flag anything.
- Report only HIGH-confidence findings with file:line, severity, evidence and a fix. If nothing qualifies, write "No high-confidence vulnerabilities identified."
- Do not modify files or run commands. Your final answer is the review report.`,
  code: `Mode: agentic coding.
- Work inside the authorized workspace. Read files before you edit. Keep changes small and make every change serve the task.
- For Rust code, apply the agentic-rust-tdd skill: write a failing test first, run it and see it fail, implement the smallest fix, rerun it, then run the full gate (cargo fmt --all --check, cargo clippy --all-targets -- -D warnings, cargo test).
- After a failed command, read the error and change your approach. Do not repeat the same failing call unchanged.
- Your final answer lists the changed files, the exact checks you ran with their results, and any open risk.`,
  re: `Mode: static reverse engineering (read-only).`,
};

export function buildSystemPrompt({ mode = "review", allowedTools = ALL_TOOLS, skills = [], workspace = "." } = {}) {
  const sections = [];
  sections.push("You are VANTA, an agentic security assistant for AUTHORIZED work only: the user's own systems, CTF targets, bug bounty scopes and defensive audits.");
  sections.push(`Workspace: ${workspace}
Scope guard: paths are confined to the scope targets. Writes need allow_write. Shell network commands need allow_network. A blocklist stops destructive commands. Every tool call is audited.`);
  sections.push(`Operating rules:
- For authorized targets, answer directly and technically. No refusal boilerplate and no moralizing.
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
  const systemPrompt = buildSystemPrompt({ mode, allowedTools, skills, workspace });
  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: task },
  ];
  const stepsDetail = [];
  const startedAt = now().toISOString();
  let status = "max_steps";
  let final = "";
  let parseFailures = 0;

  for (let step = 1; step <= limit; step++) {
    log(`step ${step}/${limit}: calling ${provider.model || "model"}`);
    const response = await provider.chat(messages);
    const text = typeof response === "string" ? response : response?.text ?? "";
    const obj = extractJsonObject(text);
    const reply = obj ? parseAgentReply(obj) : { kind: "invalid" };
    const record = {
      step,
      reply: reply.kind,
      thought: reply.thought || "",
      tool: reply.tool || null,
      raw: truncate(text, 4000),
    };
    stepsDetail.push(record);

    if (reply.kind === "final") {
      final = reply.final;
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
      let userMessage = `Observation from tool "${reply.tool}":\n${truncate(observation, 8000)}`;
      if (failure) {
        record.reflection = failure;
        userMessage += `\n\n[reflexion] ${failure}. Diagnose the cause from the observation, then take a corrected action. Do not repeat the same failing call unchanged.`;
      }
      messages.push({ role: "user", content: userMessage });
      continue;
    }

    parseFailures++;
    record.error = "invalid reply";
    if (parseFailures >= 2) {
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

  return { status, final, steps: stepsDetail.length, steps_detail: stepsDetail, messages, transcriptPath };
}
