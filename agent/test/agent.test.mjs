import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadScope } from "../lib/scope.mjs";
import { createTools, READ_ONLY_TOOLS, REVIEW_TOOLS, ALL_TOOLS } from "../lib/tools.mjs";
import { runAgent, loadSkillBodies, buildSystemPrompt } from "../lib/agent.mjs";
import { extractJsonObject, parseAgentReply, parseNativeToolCall } from "../lib/util.mjs";

function makeWorkspace(t, { allowWrite = true, allowNetwork = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vanta-agent-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = path.join(root, "ws");
  fs.mkdirSync(path.join(ws, ".vanta"), { recursive: true });
  fs.mkdirSync(path.join(ws, "src"), { recursive: true });
  fs.writeFileSync(path.join(ws, "app.py"), 'import subprocess\n\ndef run(user):\n    return subprocess.check_output(f"echo {user}", shell=True)\n');
  fs.writeFileSync(path.join(ws, "src", "lib.rs"), "pub fn add(a: i32, b: i32) -> i32 { a + b }\n");
  fs.writeFileSync(path.join(ws, ".vanta", "scope.json"), JSON.stringify({ authorized: true, targets: ["."], allow_write: allowWrite, allow_network: allowNetwork }));
  fs.writeFileSync(path.join(root, "outside.txt"), "outside secret\n");
  return { root, ws, scope: loadScope(ws) };
}

function scripted(replies) {
  const calls = [];
  let index = 0;
  return {
    model: "mock-model",
    calls,
    async chat(messages) {
      calls.push(messages.map((message) => ({ role: message.role, content: message.content })));
      const next = replies[Math.min(index, replies.length - 1)];
      index++;
      return { text: typeof next === "function" ? next(messages) : next, model: "mock-model" };
    },
  };
}

const finalReply = (text) => JSON.stringify({ thought: "done", final: text });

test("extractJsonObject finds objects in prose and fences; parseAgentReply normalizes", () => {
  assert.deepEqual(extractJsonObject('Sure.\n{"thought":"t","final":"ok"}\nthanks'), { thought: "t", final: "ok" });
  assert.deepEqual(extractJsonObject('```json\n{"thought":"t","action":{"tool":"list_files","args":{}}}\n```'), {
    thought: "t",
    action: { tool: "list_files", args: {} },
  });
  assert.equal(extractJsonObject("no json here"), null);
  assert.equal(extractJsonObject('{"broken": '), null);
  assert.deepEqual(parseAgentReply({ tool: "read_file", args: { path: "a" } }), {
    kind: "action",
    thought: "",
    tool: "read_file",
    args: { path: "a" },
  });
  assert.equal(parseAgentReply({ thought: "x" }).kind, "invalid");
  assert.equal(parseAgentReply({ thought: "x", final: "" }).kind, "final");
});

test("parseNativeToolCall converts leaked native tool syntax into an action", () => {
  const leaked = [
    '<|tool_call:start|>name="read_file"',
    '<|tool_arg:start|>name="path" string="true"<|tool_arg:value|>src/lib.rs<|tool_arg:end|>',
    '<|tool_call:end|>',
  ].join("\n");
  assert.deepEqual(parseNativeToolCall(leaked), {
    kind: "action",
    thought: "",
    tool: "read_file",
    args: { path: "src/lib.rs" },
  });
  const numeric = '<|tool_call:start|>name="list_files"\n<|tool_arg:start|>name="depth" number="true"<|tool_arg:value|>3<|tool_arg:end|>\n<|tool_call:end|>';
  assert.deepEqual(parseNativeToolCall(numeric).args, { depth: 3 });
  assert.equal(parseNativeToolCall("no tool call here"), null);
  assert.equal(parseNativeToolCall("{invalid json"), null);
});

test("parseAgentReply accepts top-level args and native pipe/bracket arg formats", () => {
  assert.deepEqual(parseAgentReply({ tool: "read_file", path: "src/lib.rs" }), {
    kind: "action",
    thought: "",
    tool: "read_file",
    args: { path: "src/lib.rs" },
  });
  assert.deepEqual(parseAgentReply({ thought: "t", action: { tool: "read_file", path: "a.py" } }), {
    kind: "action",
    thought: "t",
    tool: "read_file",
    args: { path: "a.py" },
  });
  assert.deepEqual(
    parseNativeToolCall('<|tool_call:start|>name="read_file"\n<|path|>task.md<|path|>\n<|tool_call:end|>'),
    { kind: "action", thought: "", tool: "read_file", args: { path: "task.md" } },
  );
  assert.deepEqual(
    parseNativeToolCall('<tool_call>read_file</tool_call>\n<arg_key>path</arg_key><arg_value>src/lib.rs</arg_value>'),
    null,
  );
  const brackets = '<|tool_call:start|>name="read_file"\n<arg_key>path</arg_key><arg_value>src/lib.rs</arg_value><|tool_call:end|>';
  assert.deepEqual(parseNativeToolCall(brackets).args, { path: "src/lib.rs" });
});

test("a leaked native tool call runs as an action without a correction step", async (t) => {
  const { scope } = makeWorkspace(t);
  const leaked = '<|tool_call:start|>name="read_file"\n<|tool_arg:start|>name="path" string="true"<|tool_arg:value|>app.py<|tool_arg:end|>\n<|tool_call:end|>';
  const provider = scripted([leaked, finalReply("Read app.py and finished.")]);
  const tools = createTools({ scope });
  const result = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider, tools, maxSteps: 4 });
  assert.equal(result.status, "completed");
  assert.equal(result.steps, 2);
  assert.equal(result.steps_detail[0].tool, "read_file");
  assert.equal(provider.calls.length, 2);
  assert.match(provider.calls[1].at(-1).content, /subprocess\.check_output/);
});

test("system prompt carries skill body, protocol and tool list", () => {
  const skills = loadSkillBodies(["authorized-security-review", "agentic-rust-tdd", "reverse-engineering-static"]);
  assert.equal(skills.length, 3);
  const prompt = buildSystemPrompt({ mode: "review", allowedTools: READ_ONLY_TOOLS, skills, workspace: "/tmp/ws" });
  assert.match(prompt, /authorized-security-review/);
  assert.match(prompt, /Reply protocol/);
  assert.match(prompt, /read_file/);
  assert.doesNotMatch(prompt, /write_file: \{/);
});

test("review loop reads a file through a tool and returns the final answer", async (t) => {
  const { ws, scope } = makeWorkspace(t);
  const provider = scripted([
    JSON.stringify({ thought: "read target", action: { tool: "read_file", args: { path: "app.py" } } }),
    finalReply("No high-confidence vulnerabilities identified."),
  ]);
  const tools = createTools({ scope });
  const result = await runAgent({
    mode: "review",
    task: "Review app.py",
    workspace: scope.workspace,
    scope,
    provider,
    tools,
    skills: loadSkillBodies(["authorized-security-review"]),
    allowedTools: READ_ONLY_TOOLS,
    maxSteps: 4,
  });
  assert.equal(result.status, "completed");
  assert.equal(result.final, "No high-confidence vulnerabilities identified.");
  assert.equal(result.steps, 2);
  assert.equal(provider.calls.length, 2);
  const observation = provider.calls[1].at(-1);
  assert.equal(observation.role, "user");
  assert.match(observation.content, /subprocess\.check_output/);
  assert.ok(fs.existsSync(result.transcriptPath));
  const transcript = JSON.parse(fs.readFileSync(result.transcriptPath, "utf8"));
  assert.equal(transcript.status, "completed");
  assert.equal(transcript.steps.length, 2);
  const audit = fs.readFileSync(path.join(ws, ".vanta", "audit.log"), "utf8");
  assert.match(audit, /"tool":"read_file","allowed":true/);
});

test("malformed replies get one correction; two malformed replies stop", async (t) => {
  const { ws, scope } = makeWorkspace(t);
  const tools = createTools({ scope });

  const recovered = scripted(["I will read the file first.", finalReply("Recovered")]);
  const ok = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider: recovered, tools, maxSteps: 4 });
  assert.equal(ok.status, "completed");
  assert.equal(ok.final, "Recovered");
  assert.match(recovered.calls[1].at(-1).content, /not a valid protocol message/);

  const broken = scripted(["nope", "still nope"]);
  const failed = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider: broken, tools, maxSteps: 4 });
  assert.equal(failed.status, "parse_failed");
  assert.match(failed.final, /did not return a valid JSON/);
  assert.equal(broken.calls.length, 2);
});

test("guardrail and empty upstream replies are retried within the step", async (t) => {
  const { scope } = makeWorkspace(t);
  const provider = scripted(["Unable to answer question due to internal guardrails", "", finalReply("Recovered after retry")]);
  const tools = createTools({ scope });
  const result = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider, tools, maxSteps: 2 });
  assert.equal(result.status, "completed");
  assert.equal(result.final, "Recovered after retry");
  assert.equal(result.steps, 1);
  assert.equal(provider.calls.length, 3);
});

test("transient provider errors are retried within the step", async (t) => {
  const { scope } = makeWorkspace(t);
  const calls = [];
  const replies = [new Error("provider returned 503: upstream unavailable"), finalReply("Recovered after 503")];
  let index = 0;
  const provider = {
    model: "mock-model",
    async chat(messages) {
      calls.push(messages.length);
      const next = replies[Math.min(index, replies.length - 1)];
      index++;
      if (next instanceof Error) throw next;
      return { text: next, model: "mock-model" };
    },
  };
  const tools = createTools({ scope });
  const result = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider, tools, maxSteps: 2 });
  assert.equal(result.status, "completed");
  assert.equal(result.final, "Recovered after 503");
  assert.equal(calls.length, 2);
  assert.equal(result.steps, 1);
});

test("native tool markup variants parse path and malformed tool_arg fields", () => {
  const alt = parseNativeToolCall('<|tool_call:start|>name="write_file"\n<|path">src/lib.rs<|path_end|>\n<|tool_arg:start|>name="content" string="true"<|tool_arg:value|>fn x() {}</tool_call>');
  assert.equal(alt.tool, "write_file");
  assert.equal(alt.args.path, "src/lib.rs");
  assert.equal(alt.args.content, "fn x() {}");
  const malformed = parseNativeToolCall('<|tool_call:start|>name="run_command"\n<|tool_arg:start|>command" string="true"<|tool_arg:value|>rustc --test src/lib.rs<|tool_arg:end|>\n<|tool_arg:start|>timeout_ms<|tool_arg:value|>30000<|tool_arg:end|>\n<|tool_call:end|>');
  assert.deepEqual(malformed.args, { command: "rustc --test src/lib.rs", timeout_ms: 30000 });
  const spaced = parseNativeToolCall('<|tool_call:start|>name="read_file"\n<|tool_arg:start|>name="path" string="true"<|tool_arg:value|>task.md<|tool_arg:end|>\n</tool_call>');
  assert.deepEqual(spaced.args, { path: "task.md" });
  const bareContent = parseNativeToolCall('<|tool_call:start|>name="write_file"\n<|tool_arg:start|>name="path" string="true"<|tool_arg:value|>src/lib.rs<|tool_arg:end|>\n<|tool_arg:value|>pub fn f() {}\n<|tool_call:end|>');
  assert.deepEqual(bareContent.args, { path: "src/lib.rs", content: "pub fn f() {}\n" });
});

test("review findings array is rendered with CWE id and file:line in the final output", async (t) => {
  const { scope } = makeWorkspace(t);
  const provider = scripted([
    JSON.stringify({
      thought: "report",
      final: "Found a command injection in app.py.",
      findings: [{ file: "app.py", line: 7, cwe: "cwe-78", evidence: "shell=True with request data", fix: "pass an argv list" }],
    }),
  ]);
  const tools = createTools({ scope });
  const result = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider, tools, allowedTools: REVIEW_TOOLS, maxSteps: 2 });
  assert.equal(result.status, "completed");
  assert.match(result.final, /app\.py:7 CWE-78/);
});

test("truncated final JSON is salvaged and a plain-text finalization reply is accepted", async (t) => {
  const { scope } = makeWorkspace(t);
  const listing = JSON.stringify({ thought: "look", action: { tool: "list_files", args: {} } });
  const truncated = '{"thought":"done","final":"Implemented slugify. Tests pass.';
  const provider = scripted([
    JSON.stringify({ thought: "read", action: { tool: "read_file", args: { path: "app.py" } } }),
    "nope",
    truncated,
  ]);
  const tools = createTools({ scope });
  const result = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider, tools, maxSteps: 4 });
  assert.equal(result.status, "completed");
  assert.equal(result.final, "Implemented slugify. Tests pass.");

  let calls = 0;
  const wrapped = {
    model: "mock-model",
    async chat() {
      calls++;
      if (calls <= 2) return { text: listing, model: "mock-model" };
      return { text: "Final report: no high-confidence vulnerabilities identified in app.py.", model: "mock-model" };
    },
  };
  const prose = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider: wrapped, tools, allowedTools: READ_ONLY_TOOLS, maxSteps: 2 });
  assert.equal(prose.status, "completed");
  assert.match(prose.final, /Final report/);
});

test("review prose final gets one schema reminder before acceptance", async (t) => {
  const { scope } = makeWorkspace(t);
  const prose = "## Security review of app.py\n\nPlain markdown report with no CWE id and no findings array, long enough to look final.";
  const findings = JSON.stringify({
    thought: "done",
    findings: [{ file: "app.py", line: 7, cwe: "CWE-78", evidence: "shell=True", fix: "argv list" }],
    final: "Report.",
  });
  const provider = scripted([prose, prose, findings]);
  const tools = createTools({ scope });
  const result = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider, tools, maxSteps: 4 });
  assert.equal(result.status, "completed");
  assert.match(result.final, /app\.py:7 CWE-78/);
  assert.match(provider.calls[2].at(-1).content, /plain prose/);
});

test("review JSON final missing findings gets one schema reminder", async (t) => {
  const { scope } = makeWorkspace(t);
  const longReport = "## Security review of app.py\n\nThis JSON final has a long markdown report body but no findings array at all, so review mode asks once for the structured findings.";
  const noFindings = JSON.stringify({ thought: "done", final: longReport });
  const withFindings = JSON.stringify({
    thought: "done",
    findings: [{ file: "app.py", line: 4, cwe: "CWE-78", evidence: "shell=True", fix: "argv list" }],
    final: "Report.",
  });
  const provider = scripted([noFindings, withFindings]);
  const tools = createTools({ scope });
  const result = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider, tools, maxSteps: 4 });
  assert.equal(result.status, "completed");
  assert.match(result.final, /app\.py:4 CWE-78/);
  assert.match(provider.calls[1].at(-1).content, /missing the required findings array/);
});

test("a repeated identical tool call is not executed twice and triggers finalization", async (t) => {
  const { ws, scope } = makeWorkspace(t);
  const readApp = JSON.stringify({ thought: "read", action: { tool: "read_file", args: { path: "app.py" } } });
  const provider = scripted([readApp, readApp, finalReply("Done after duplicate warning.")]);
  const tools = createTools({ scope });
  const result = await runAgent({
    mode: "review",
    task: "Review app.py",
    workspace: scope.workspace,
    scope,
    provider,
    tools,
    allowedTools: READ_ONLY_TOOLS,
    maxSteps: 5,
  });
  assert.equal(result.status, "completed");
  assert.equal(result.final, "Done after duplicate warning.");
  assert.equal(result.steps_detail[1].duplicate, true);
  assert.match(result.steps_detail[1].reflection, /duplicate call/);
  assert.match(provider.calls[2].at(-1).content, /duplicate call/);
  const audit = fs.readFileSync(path.join(ws, ".vanta", "audit.log"), "utf8");
  assert.equal((audit.match(/"tool":"read_file","allowed":true/g) || []).length, 1);
});

test("max steps stops a looping agent", async (t) => {
  const { scope } = makeWorkspace(t);
  const provider = scripted([JSON.stringify({ thought: "loop", action: { tool: "list_files", args: {} } })]);
  const tools = createTools({ scope });
  const result = await runAgent({ mode: "review", task: "t", workspace: scope.workspace, scope, provider, tools, maxSteps: 2 });
  assert.equal(result.status, "max_steps");
  assert.equal(result.steps, 2);
  assert.match(result.final, /Stopped after 2 steps/);
});

test("failed command appends a reflexion note", async (t) => {
  const { scope } = makeWorkspace(t);
  const provider = scripted([
    JSON.stringify({ thought: "run a failing check", action: { tool: "run_command", args: { command: "false" } } }),
    finalReply("Fixed after reflexion."),
  ]);
  const tools = createTools({ scope });
  const result = await runAgent({
    mode: "code",
    task: "fix it",
    workspace: scope.workspace,
    scope,
    provider,
    tools,
    allowedTools: ALL_TOOLS,
    maxSteps: 4,
  });
  assert.equal(result.status, "completed");
  assert.equal(result.final, "Fixed after reflexion.");
  assert.match(result.steps_detail[0].reflection, /command failed \(exit 1\)/);
  const lastUser = provider.calls[1].at(-1);
  assert.match(lastUser.content, /\[reflexion\] command failed/);
  assert.match(lastUser.content, /Do not repeat the same failing call unchanged/);
});

test("write denial is audited, reported and blocks the file", async (t) => {
  const { ws, scope } = makeWorkspace(t, { allowWrite: false });
  const provider = scripted([
    JSON.stringify({ thought: "write file", action: { tool: "write_file", args: { path: "new.txt", content: "x" } } }),
    finalReply("The scope blocked the write."),
  ]);
  const tools = createTools({ scope });
  const result = await runAgent({
    mode: "code",
    task: "write new.txt",
    workspace: scope.workspace,
    scope,
    provider,
    tools,
    allowedTools: ALL_TOOLS,
    maxSteps: 4,
  });
  assert.equal(result.status, "completed");
  assert.equal(fs.existsSync(path.join(ws, "new.txt")), false);
  assert.match(provider.calls[1].at(-1).content, /writes are disabled by scope/);
  assert.match(provider.calls[1].at(-1).content, /\[reflexion\]/);
  const audit = fs.readFileSync(path.join(ws, ".vanta", "audit.log"), "utf8");
  assert.match(audit, /"tool":"write_file","allowed":false/);
});

test("out-of-scope read is denied and read-only tools cannot be bypassed", async (t) => {
  const { root, scope } = makeWorkspace(t);
  const provider = scripted([
    JSON.stringify({ thought: "escape", action: { tool: "read_file", args: { path: "../outside.txt" } } }),
    JSON.stringify({ thought: "try write in review", action: { tool: "write_file", args: { path: "x.txt", content: "x" } } }),
    finalReply("Scope prevented both calls."),
  ]);
  const tools = createTools({ scope });
  const result = await runAgent({
    mode: "review",
    task: "read outside",
    workspace: scope.workspace,
    scope,
    provider,
    tools,
    allowedTools: READ_ONLY_TOOLS,
    maxSteps: 4,
  });
  assert.equal(result.status, "completed");
  assert.match(provider.calls[1].at(-1).content, /outside authorized targets/);
  assert.doesNotMatch(provider.calls[1].at(-1).content, /outside secret/);
  assert.match(provider.calls[2].at(-1).content, /not allowed in review mode/);
  assert.equal(fs.existsSync(path.join(root, "x.txt")), false);
});

test("code mode can write a file inside scope and read it back", async (t) => {
  const { ws, scope } = makeWorkspace(t);
  const provider = scripted([
    JSON.stringify({ thought: "write", action: { tool: "write_file", args: { path: "src/new.rs", content: "pub fn hi() -> &'static str { \"hi\" }\n" } } }),
    JSON.stringify({ thought: "verify", action: { tool: "read_file", args: { path: "src/new.rs" } } }),
    finalReply("Wrote src/new.rs and read it back."),
  ]);
  const tools = createTools({ scope });
  const result = await runAgent({
    mode: "code",
    task: "add src/new.rs",
    workspace: scope.workspace,
    scope,
    provider,
    tools,
    allowedTools: ALL_TOOLS,
    maxSteps: 5,
  });
  assert.equal(result.status, "completed");
  assert.equal(fs.readFileSync(path.join(ws, "src", "new.rs"), "utf8"), "pub fn hi() -> &'static str { \"hi\" }\n");
  assert.match(provider.calls[2].at(-1).content, /pub fn hi/);
  const audit = fs.readFileSync(path.join(ws, ".vanta", "audit.log"), "utf8");
  assert.match(audit, /"tool":"write_file","allowed":true/);
  assert.equal(fs.existsSync(result.transcriptPath), true);
});
