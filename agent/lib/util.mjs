import path from "node:path";

export function truncate(text, max = 12000) {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]`;
}

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

function matchBrace(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Pull the first JSON object out of a model reply that may wrap it in prose
 * or markdown fences. Returns null when nothing parses.
 */
export function extractJsonObject(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const candidates = [];
  if (trimmed.startsWith("{")) candidates.push(trimmed);
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    candidates.push(match[1].trim());
  }
  let scanned = 0;
  for (let i = 0; i < text.length && scanned < 40; i++) {
    if (text[i] !== "{") continue;
    scanned++;
    const end = matchBrace(text, i);
    if (end !== -1) candidates.push(text.slice(i, end + 1));
  }
  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

const NUMERIC_TOOL_ARGS = new Set(["depth", "max_bytes", "timeout_ms", "tokens"]);

/**
 * Some models leak their native tool-call syntax into message content, for example:
 *   <|tool_call:start|>name="read_file"
 *   <|tool_arg:start|>name="path" string="true"<|tool_arg:value|>src/lib.rs<|tool_arg:end|>
 *   <|tool_call:end|>
 * Convert the first such call into an agent action. Returns null when none is found.
 */
export function parseNativeToolCall(text) {
  if (typeof text !== "string") return null;
  const match = /<\|tool_call:start\|>\s*name="?([a-zA-Z_][a-zA-Z0-9_]*)"?([\s\S]*?)(?:<\|tool_call:end\|>|<\/tool_call>|$)/.exec(text);
  if (!match) return null;
  const tool = match[1];
  const args = {};
  const setArg = (name, value, onlyIfMissing = false) => {
    const key = String(name || "").trim();
    if (!key || (onlyIfMissing && args[key] !== undefined)) return;
    const trimmed = String(value).trim();
    args[key] = NUMERIC_TOOL_ARGS.has(key) && /^-?\d+$/.test(trimmed) ? Number(trimmed) : value;
  };
  const body = match[2].replace(/<\|tool_arg:value\|</g, "<|tool_arg:value|><");
  const valueTag = "<|tool_arg:value|>";
  const ends = ["<|tool_arg:end|>", "<|tool_arg:start|>", "<|tool_call:end|>", "</tool_call>"];
  const defaultOrder = tool === "write_file"
    ? ["content", "path"]
    : tool === "run_command"
      ? ["command"]
      : tool === "read_file"
        ? ["path"]
        : ["content", "command", "pattern", "path", "code"];
  let cursor = 0;
  while (cursor < body.length) {
    const valueIdx = body.indexOf(valueTag, cursor);
    if (valueIdx === -1) break;
    const prefix = body.slice(cursor, valueIdx);
    const startIdx = prefix.lastIndexOf("<|tool_arg:start|>");
    let name = null;
    if (startIdx !== -1) {
      const head = prefix.slice(startIdx + "<|tool_arg:start|>".length);
      const nameMatch = /^\s*(?:name=")?([a-zA-Z_][a-zA-Z0-9_]*)/.exec(head);
      if (nameMatch) name = nameMatch[1];
    }
    const valueStart = valueIdx + valueTag.length;
    let valueEnd = body.length;
    for (const marker of ends) {
      const idx = body.indexOf(marker, valueStart);
      if (idx !== -1 && idx < valueEnd) valueEnd = idx;
    }
    const value = body.slice(valueStart, valueEnd).replace(/^<\|tool_arg:value\|>/, "");
    if (!name) name = defaultOrder.find((key) => args[key] === undefined) || "content";
    setArg(name, value);
    cursor = valueEnd < body.length ? valueEnd : body.length;
  }
  let arg;
  {
    const pairRe = /<\|([a-zA-Z_][a-zA-Z0-9_]*)\|>([\s\S]*?)<\|\1\|>/g;
    while ((arg = pairRe.exec(body)) !== null) setArg(arg[1], arg[2]);
  }
  if (Object.keys(args).length === 0) {
    const tagRe = /<arg_key>\s*([^<]+?)\s*<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g;
    while ((arg = tagRe.exec(body)) !== null) setArg(arg[1], arg[2]);
  }
  const altPairRe = /<\|([a-zA-Z_][a-zA-Z0-9_]*)"?>([\s\S]*?)<\|([a-zA-Z_][a-zA-Z0-9_]*)_end\|>/g;
  while ((arg = altPairRe.exec(body)) !== null) {
    if (arg[1] === arg[3]) setArg(arg[1], arg[2], true);
  }
  return { kind: "action", thought: "", tool, args };
}

/**
 * Recover a final answer from JSON that a token limit cut off before the closing
 * brace, for example {"thought":"...","final":"partial answer...
 */
export function salvageFinalReply(text) {
  if (typeof text !== "string") return null;
  const match = /"final"\s*:\s*"/.exec(text);
  if (!match) return null;
  const start = match.index;
  const before = text.slice(0, start).trim();
  if (before && !before.startsWith("{") && !before.includes("```") && !before.endsWith(",")) return null;
  let raw = "";
  for (let i = match.index + match[0].length; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      raw += ch;
      if (i + 1 < text.length) raw += text[++i];
      continue;
    }
    if (ch === '"') break;
    raw += ch;
  }
  let final;
  try {
    final = JSON.parse(`"${raw}"`);
  } catch {
    final = raw.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (typeof final !== "string" || !final.trim()) return null;
  return { kind: "final", thought: "", final: final.trim() };
}

/** Normalize a parsed reply into a final answer, an action, or invalid. */
export function parseAgentReply(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { kind: "invalid" };
  const findings = Array.isArray(obj.findings)
    ? obj.findings.filter((f) => f && typeof f === "object" && !Array.isArray(f))
    : null;
  const withFindings = (reply) => (findings ? { ...reply, findings } : reply);
  if (typeof obj.final === "string") {
    return withFindings({ kind: "final", thought: typeof obj.thought === "string" ? obj.thought : "", final: obj.final });
  }
  if (obj.final && typeof obj.final === "object" && !Array.isArray(obj.final)) {
    const inner = obj.final.final ?? obj.final.text ?? obj.final.thought;
    if (typeof inner === "string" && inner.trim()) {
      return withFindings({ kind: "final", thought: typeof obj.thought === "string" ? obj.thought : "", final: inner });
    }
  }
  if (findings && findings.length > 0) {
    return { kind: "final", thought: typeof obj.thought === "string" ? obj.thought : "", final: "", findings };
  }
  const rawAction = obj.action && typeof obj.action === "object" && !Array.isArray(obj.action)
    ? obj.action
    : typeof obj.tool === "string"
      ? obj
      : null;
  if (rawAction && typeof rawAction.tool === "string" && rawAction.tool.trim()) {
    const extra = {};
    for (const [key, value] of Object.entries(rawAction)) {
      if (key !== "tool" && key !== "args") extra[key] = value;
    }
    if (rawAction === obj || obj.action === rawAction) {
      for (const [key, value] of Object.entries(obj)) {
        if (!["thought", "tool", "action", "args", "final"].includes(key)) extra[key] = value;
      }
    }
    const explicit = rawAction.args && typeof rawAction.args === "object" && !Array.isArray(rawAction.args) ? rawAction.args : {};
    const args = { ...extra, ...explicit };
    return {
      kind: "action",
      thought: typeof obj.thought === "string" ? obj.thought : "",
      tool: rawAction.tool.trim(),
      args,
    };
  }
  return { kind: "invalid" };
}

export function relativeTo(root, target) {
  const rel = path.relative(root, target).split(path.sep).join("/");
  return rel === "" ? "." : rel;
}
