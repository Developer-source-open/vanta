// VANTA MCP core: protocol handler + tool/resource/prompt implementations.
// Zero npm dependencies; reuses VANTA-S1 inference and the agent scope guard.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG, LABELS, classify, generate, loadWeights } from "../../cloud/lib/model.js";
import { ScopeError, loadScope } from "../../agent/lib/scope.mjs";

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(LIB_DIR, "..", "..");
export const SERVER_INFO = { name: "vanta-mcp", version: "1.0.0" };
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const SKILLS = ["authorized-security-review", "agentic-rust-tdd", "reverse-engineering-static"];
const SKIP_DIRS = new Set([".git", "node_modules", "target", ".vanta", ".venv", "venv", "dist", "build", "__pycache__", ".cache"]);

class ToolInputError extends Error {}

function isInsidePath(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
class ProtocolError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

function dataDir(env, root) {
  return env.VANTA_DATA_DIR ? path.resolve(env.VANTA_DATA_DIR) : path.join(root, "cloud", "data");
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw new Error(`cannot read ${path.basename(file)}: ${String(err?.message || err).slice(0, 200)}`);
  }
}

const modelCache = new Map();

function loadLocalModel(env, root) {
  const file = path.join(dataDir(env, root), "weights.json");
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const key = `${file}:${stat.size}:${stat.mtimeMs}`;
  const cached = modelCache.get(key);
  if (cached) return cached;
  try {
    const model = loadWeights(JSON.parse(fs.readFileSync(file, "utf8")));
    modelCache.clear();
    modelCache.set(key, model);
    return model;
  } catch (err) {
    throw new Error(
      `VANTA-S1 weights at ${file} could not be loaded: ${String(err?.message || err).slice(0, 200)}. Re-run training or set VANTA_DATA_DIR.`
    );
  }
}

function requireString(args, key, { min = 1, max = 100000 } = {}) {
  const value = args?.[key];
  if (typeof value !== "string") throw new ToolInputError(`"${key}" must be a string`);
  if (value.length < min) throw new ToolInputError(`"${key}" must not be empty`);
  if (Buffer.byteLength(value, "utf8") > max) throw new ToolInputError(`"${key}" is too large (limit ${max} bytes)`);
  return value;
}

function optionalNumber(args, key, { min, max, fallback, integer = false }) {
  const value = args?.[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ToolInputError(`"${key}" must be a finite number`);
  if (value < min || value > max) throw new ToolInputError(`"${key}" must be between ${min} and ${max}`);
  return integer ? Math.trunc(value) : value;
}

function rejectUnknown(args, allowed) {
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const unknown = Object.keys(args).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new ToolInputError(`unknown argument(s): ${unknown.join(", ")}`);
  }
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realInside(workspace, relPath) {
  const ws = fs.realpathSync(path.resolve(workspace));
  const abs = path.resolve(ws, relPath);
  if (!fs.existsSync(abs)) throw new ToolInputError(`path does not exist: ${relPath}`);
  const real = fs.realpathSync(abs);
  if (!isInside(real, ws)) throw new ToolInputError(`path escapes the workspace: ${relPath}`);
  return { ws, abs: real, rel: path.relative(ws, real) || "." };
}

function detectKind(buf) {
  const prefix = buf.subarray(0, 16).toString("hex");
  if (prefix.startsWith("7f454c46")) return "ELF";
  if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) return "script (shebang)";
  if (prefix.startsWith("cffaedfe") || prefix.startsWith("feedfacf") || prefix.startsWith("cefaedfe") || prefix.startsWith("feedface")) return "Mach-O";
  if (prefix.startsWith("cafebabe") || prefix.startsWith("bebafeca")) return "Mach-O universal";
  if (buf.length >= 64 && buf[0] === 0x4d && buf[1] === 0x5a) {
    const offset = buf.readUInt32LE(60);
    if (offset + 4 <= buf.length && buf.subarray(offset, offset + 4).toString("hex") === "50450000") return "PE";
    return "MZ executable";
  }
  if (prefix.startsWith("504b0304")) return "ZIP";
  if (prefix.startsWith("25504446")) return "PDF";
  if (prefix.startsWith("89504e47")) return "PNG";
  if (prefix.startsWith("ffd8ff")) return "JPEG";
  if (prefix.startsWith("1f8b")) return "gzip";
  if (prefix.startsWith("0061736d")) return "WebAssembly";
  if (buf.subarray(0, 16).toString("utf8") === "SQLite format 3\0") return "SQLite";
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  let printable = 0;
  for (const b of sample) {
    if (b === 9 || b === 10 || b === 13 || (b >= 0x20 && b <= 0x7e)) printable++;
  }
  if (sample.length > 0 && printable / sample.length > 0.85) return "text";
  return "unknown (binary)";
}

function extractStrings(buf, minLength = 4, limit = 25) {
  const found = [];
  const seen = new Set();
  let current = "";
  const push = () => {
    const value = current.trim();
    current = "";
    if (value.length >= minLength && !seen.has(value)) {
      seen.add(value);
      found.push(value.slice(0, 160));
    }
  };
  for (let i = 0; i < buf.length && found.length < limit; i++) {
    const b = buf[i];
    if (b >= 0x20 && b <= 0x7e) {
      current += String.fromCharCode(b);
      if (current.length >= 160) push();
    } else {
      push();
    }
  }
  push();
  return found;
}

function toolError(message) {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

function toolResult(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: false
  };
}

/* ---------- tools ---------- */

const TOOLS = [
  {
    name: "vanta_triage_code",
    description:
      "Classify one code snippet with VANTA-S1 (own weights, 6-class head): sqli, xss, cmdi, path_traversal, insecure_deserialization, safe. Returns label, confidence and full probability map. Text heuristic on surface patterns, not a proof of exploitability.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Code snippet to classify (1..16000 bytes, first 192 bytes are read)." }
      },
      required: ["code"],
      additionalProperties: false
    },
    annotations: { title: "Triage code with VANTA-S1", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler(args, ctx) {
      rejectUnknown(args, ["code"]);
      const code = requireString(args, "code", { max: 16000 });
      const model = loadLocalModel(ctx.env, ctx.root);
      if (!model) {
        throw new ToolInputError("VANTA-S1 weights are not available. Train the model (see README) or set VANTA_DATA_DIR to a folder with weights.json.");
      }
      if (!model.hasCls) throw new ToolInputError("the loaded VANTA-S1 checkpoint has no triage head; run vanta train-cls.");
      const result = classify(model, code);
      const probs = {};
      model.labels.forEach((label, i) => {
        probs[label] = result.probs[i];
      });
      return {
        label: result.label,
        confidence: result.confidence,
        probs,
        bytes_read: Math.min(Buffer.byteLength(code, "utf8"), model.config.max_ctx),
        model: model.model,
        source: "local-weights"
      };
    }
  },
  {
    name: "vanta_generate",
    description:
      "Continue a prompt as raw bytes with VANTA-S1 (small ~0.4M-param own-weight model, trained on security and Rust text). Greedy when temperature is 0. Output can contain non-printable bytes. Not a frontier chat model.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Prompt text (1..4000 bytes)." },
        tokens: { type: "integer", minimum: 1, maximum: 64, description: "Bytes to generate (default 32)." },
        temperature: { type: "number", minimum: 0, maximum: 1.2, description: "0 = greedy (default 0.7)." },
        seed: { type: "integer", minimum: 0, maximum: 2147483647, description: "Sampling seed (default 1337)." }
      },
      required: ["prompt"],
      additionalProperties: false
    },
    annotations: { title: "Generate bytes with VANTA-S1", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler(args, ctx) {
      rejectUnknown(args, ["prompt", "tokens", "temperature", "seed"]);
      const prompt = requireString(args, "prompt", { max: 4000 });
      const tokens = optionalNumber(args, "tokens", { min: 1, max: 64, fallback: 32, integer: true });
      const temperature = optionalNumber(args, "temperature", { min: 0, max: 1.2, fallback: 0.7 });
      const seed = optionalNumber(args, "seed", { min: 0, max: 2147483647, fallback: 1337, integer: true });
      const model = loadLocalModel(ctx.env, ctx.root);
      if (!model) {
        throw new ToolInputError("VANTA-S1 weights are not available. Train the model (see README) or set VANTA_DATA_DIR to a folder with weights.json.");
      }
      const out = generate(model, prompt, { tokens, temperature, seed });
      return {
        text: out.text,
        token_ids: out.tokenIds,
        tokens: out.generated,
        printable_fraction: out.tokenIds.length
          ? out.tokenIds.filter((b) => b === 9 || b === 10 || b === 13 || (b >= 0x20 && b <= 0x7e)).length / out.tokenIds.length
          : 0,
        model: model.model
      };
    }
  },
  {
    name: "vanta_scope_check",
    description:
      "Check a path (read or write) or a shell command against a VANTA scope file (.vanta/scope.json). Returns allowed or denied with a machine code and reason. The scope file must set authorized=true and list target paths. The shell guard is a blocklist, not an OS sandbox.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Authorized workspace directory." },
        scope_file: { type: "string", description: "Scope file path (default <workspace>/.vanta/scope.json)." },
        path: { type: "string", description: "Path to check, relative to the workspace or absolute." },
        write: { type: "boolean", description: "Check write access instead of read (default false)." },
        command: { type: "string", description: "Shell command to check against the scope allow/block rules." }
      },
      required: ["workspace"],
      additionalProperties: false
    },
    annotations: { title: "Check scope guard", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler(args) {
      rejectUnknown(args, ["workspace", "scope_file", "path", "write", "command"]);
      const workspace = requireString(args, "workspace", { max: 4096 });
      if (args.write !== undefined && typeof args.write !== "boolean") throw new ToolInputError('"write" must be a boolean');
      if (args.path === undefined && args.command === undefined) {
        throw new ToolInputError('provide "path" and/or "command" to check');
      }
      if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
        throw new ToolInputError(`workspace is not a directory: ${workspace}`);
      }
      let scopeArg = null;
      if (args.scope_file !== undefined) {
        const requested = path.resolve(workspace, requireString(args, "scope_file", { max: 4096 }));
        let realScope;
        try {
          realScope = fs.realpathSync(requested);
        } catch {
          throw new ToolInputError(`scope_file does not exist: ${args.scope_file}`);
        }
        if (!isInsidePath(realScope, fs.realpathSync(workspace))) {
          throw new ToolInputError("scope_file must be inside the workspace");
        }
        scopeArg = realScope;
      }
      let scope;
      try {
        scope = loadScope(workspace, scopeArg);
      } catch (err) {
        if (err instanceof ScopeError) return { allowed: false, code: err.code, reason: err.message };
        throw err;
      }
      const checks = [];
      if (args.path !== undefined) {
        const target = requireString(args, "path", { max: 4096 });
        try {
          const resolved = args.write === true ? scope.checkWrite(target) : scope.checkRead(target);
          checks.push({ kind: args.write === true ? "write" : "read", target, allowed: true, resolved });
        } catch (err) {
          if (!(err instanceof ScopeError)) throw err;
          checks.push({ kind: args.write === true ? "write" : "read", target, allowed: false, code: err.code, reason: err.message });
        }
      }
      if (args.command !== undefined) {
        const command = requireString(args, "command", { max: 4096 });
        try {
          scope.checkCommand(command);
          checks.push({ kind: "command", target: command, allowed: true });
        } catch (err) {
          if (!(err instanceof ScopeError)) throw err;
          checks.push({ kind: "command", target: command, allowed: false, code: err.code, reason: err.message });
        }
      }
      return {
        allowed: checks.every((c) => c.allowed),
        checks,
        scope: { targets: scope.targets, allow_write: scope.allowWrite, allow_network: scope.allowNetwork },
        note: "Shell guard is a blocklist; run untrusted code in an OS sandbox."
      };
    }
  },
  {
    name: "vanta_inspect_binary",
    description:
      "Static, read-only inspection of a file inside a workspace: size, sha256, detected format (ELF, Mach-O, PE, ZIP, PDF, text, ...), and a sample of printable ASCII strings. Does not execute or parse disassembly.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace directory that bounds the read." },
        path: { type: "string", description: "File path relative to the workspace (must resolve inside it)." }
      },
      required: ["workspace", "path"],
      additionalProperties: false
    },
    annotations: { title: "Inspect a binary statically", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler(args) {
      rejectUnknown(args, ["workspace", "path"]);
      const workspace = requireString(args, "workspace", { max: 4096 });
      const relPath = requireString(args, "path", { max: 4096 });
      if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) throw new ToolInputError(`workspace is not a directory: ${workspace}`);
      const { abs, rel } = realInside(workspace, relPath);
      const stat = fs.statSync(abs);
      if (!stat.isFile()) throw new ToolInputError(`not a file: ${relPath}`);
      if (stat.size > 32 * 1024 * 1024) throw new ToolInputError("file is larger than the 32 MiB inspection limit");
      const buf = fs.readFileSync(abs);
      return {
        path: rel,
        size: buf.length,
        sha256: crypto.createHash("sha256").update(buf).digest("hex"),
        kind: detectKind(buf),
        strings: extractStrings(buf),
        note: "Strings and magic bytes are a first look only; no disassembler was run."
      };
    }
  },
  {
    name: "vanta_review_bundle",
    description:
      "Build a line-numbered text bundle of files under an authorized workspace target, ready for security review. Read-only, skips build and VCS folders, bounded by max_bytes.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace directory that bounds the read." },
        target: { type: "string", description: "File or directory relative to the workspace (default \".\")." },
        max_bytes: { type: "integer", minimum: 1000, maximum: 200000, description: "Total bundle cap (default 60000)." }
      },
      required: ["workspace"],
      additionalProperties: false
    },
    annotations: { title: "Bundle files for review", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler(args) {
      rejectUnknown(args, ["workspace", "target", "max_bytes"]);
      const workspace = requireString(args, "workspace", { max: 4096 });
      const target = args.target === undefined ? "." : requireString(args, "target", { max: 4096 });
      const maxBytes = optionalNumber(args, "max_bytes", { min: 1000, max: 200000, fallback: 60000, integer: true });
      if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) throw new ToolInputError(`workspace is not a directory: ${workspace}`);
      const { abs, rel } = realInside(workspace, target);
      const files = [];
      const walk = (p) => {
        const stat = fs.lstatSync(p);
        if (stat.isSymbolicLink()) return;
        if (stat.isDirectory()) {
          for (const name of fs.readdirSync(p).sort()) {
            if (SKIP_DIRS.has(name) || name.startsWith(".")) continue;
            walk(path.join(p, name));
          }
        } else if (stat.isFile()) {
          files.push(p);
        }
      };
      walk(abs);
      const parts = [];
      let used = 0;
      let truncated = false;
      for (const file of files) {
        if (used >= maxBytes) {
          truncated = true;
          break;
        }
        const buf = fs.readFileSync(file);
        const text = buf.subarray(0, Math.min(buf.length, 30000)).toString("utf8");
        if (text.includes("\0")) {
          truncated = true;
          continue;
        }
        const lines = text.split("\n");
        if (lines.length && lines[lines.length - 1] === "") lines.pop();
        const body = lines.map((line, i) => `${String(i + 1).padStart(4)}| ${line}`).join("\n");
        const chunk = `### ${path.relative(fs.realpathSync(workspace), file)}\n${body}\n`;
        const remain = maxBytes - used;
        if (Buffer.byteLength(chunk, "utf8") > remain) {
          parts.push(Buffer.from(chunk, "utf8").subarray(0, remain).toString("utf8"));
          truncated = true;
          break;
        }
        parts.push(chunk);
        used += Buffer.byteLength(chunk, "utf8");
      }
      return {
        workspace: fs.realpathSync(workspace),
        target: rel,
        file_count: files.length,
        included_files: parts.length,
        bytes: Buffer.byteLength(parts.join(""), "utf8"),
        truncated,
        bundle: parts.join("")
      };
    }
  },
  {
    name: "vanta_model_info",
    description:
      "Return VANTA-S1 architecture, parameter count, checkpoint status and the measured training metrics (val bits-per-byte, triage test accuracy, elapsed time) from cloud/data/metrics.json. Missing metrics are reported as pending, never estimated.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "VANTA-S1 model info", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler(args, ctx) {
      rejectUnknown(args, []);
      let model = null;
      let weightsError = null;
      try {
        model = loadLocalModel(ctx.env, ctx.root);
      } catch (err) {
        weightsError = String(err?.message || err);
      }
      const metrics = readJsonFile(path.join(dataDir(ctx.env, ctx.root), "metrics.json"));
      return {
        model: "VANTA-S1",
        config: model ? model.config : { ...DEFAULT_CONFIG },
        labels: LABELS,
        params: model ? model.paramCount : null,
        weights_present: Boolean(model),
        has_cls: model ? model.hasCls : false,
        weights_error: weightsError,
        metrics: metrics && !metrics.pending ? metrics : null,
        metrics_status: metrics ? "loaded" : "pending (no metrics.json)",
        limits: "~0.4M-parameter byte-level model trained on CPU; not a frontier model."
      };
    }
  },
  {
    name: "vanta_benchmarks",
    description:
      "Return VANTA's measured results file (bench.json: LM bits-per-byte, triage accuracy, agent suite) and the sourced published benchmark rows for released models. Unreleased models are never included. Numbers are fractions 0..1 where applicable.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "VANTA measured and published benchmarks", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler(args, ctx) {
      rejectUnknown(args, []);
      const bench = readJsonFile(path.join(dataDir(ctx.env, ctx.root), "bench.json"));
      if (!bench || bench.pending) {
        return {
          pending: true,
          note: "bench.json is not published yet. Run bench/run_triage_eval.mjs, bench/run_agent_eval.mjs and scripts/build_bench.mjs, then deploy."
        };
      }
      return bench;
    }
  }
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/* ---------- resources and prompts ---------- */

function resourceDefs(root, env) {
  const dir = dataDir(env, root);
  return [
    { uri: "vanta://metrics", name: "VANTA-S1 measured training metrics", description: "cloud/data/metrics.json", mimeType: "application/json", file: path.join(dir, "metrics.json") },
    { uri: "vanta://bench", name: "VANTA measured benchmarks", description: "cloud/data/bench.json", mimeType: "application/json", file: path.join(dir, "bench.json") },
    { uri: "vanta://model-card", name: "VANTA-S1 model card", description: "docs/model-card.md", mimeType: "text/markdown", file: path.join(root, "docs", "model-card.md") }
  ];
}

function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const meta = {};
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx > 0) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    return { meta, body: text.slice(m[0].length).trim() };
  }
  return { meta, body: text.trim() };
}

function loadSkills(root) {
  const out = [];
  for (const name of SKILLS) {
    const file = path.join(root, "skills", name, "SKILL.md");
    let raw = "";
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const { meta, body } = parseFrontmatter(raw);
    out.push({ name, description: meta.description || `VANTA skill: ${name}`, body });
  }
  return out;
}

/* ---------- protocol ---------- */

export function createVantaMcpServer({ root = DEFAULT_ROOT, env = process.env } = {}) {
  const ctx = { root, env };
  return {
    handle(message) {
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
      }
      const { id, method, params } = message;
      const isNotification = id === undefined;
      if (typeof method !== "string") {
        if (isNotification) return null;
        return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request: method must be a string" } };
      }
      try {
        const result = dispatch(method, params || {}, ctx);
        if (isNotification) return null;
        return { jsonrpc: "2.0", id, result: result ?? {} };
      } catch (err) {
        if (isNotification) return null;
        if (err instanceof ProtocolError) {
          return { jsonrpc: "2.0", id, error: { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } };
        }
        return { jsonrpc: "2.0", id, error: { code: -32603, message: `Internal error: ${String(err?.message || err).slice(0, 300)}` } };
      }
    }
  };
}

function dispatch(method, params, ctx) {
  switch (method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
      return {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false }
        },
        serverInfo: SERVER_INFO,
        instructions:
          "VANTA tools for authorized security work: triage code with VANTA-S1 own weights (vanta_triage_code), continue bytes (vanta_generate), check a path or command against a VANTA scope file (vanta_scope_check), statically inspect a binary (vanta_inspect_binary), build a numbered review bundle (vanta_review_bundle), read measured metrics and sourced benchmarks (vanta_model_info, vanta_benchmarks). VANTA-S1 is a small ~0.4M-param model and triage is a text heuristic; do not treat results as proof. The scope shell guard is a blocklist, not an OS sandbox."
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations
        }))
      };
    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string") throw new ProtocolError(-32602, "Invalid params: tool name is required");
      const tool = TOOL_BY_NAME.get(name);
      if (!tool) {
        throw new ProtocolError(-32602, `Unknown tool: ${name}. Available: ${TOOLS.map((t) => t.name).join(", ")}`);
      }
      const args = params.arguments === undefined ? {} : params.arguments;
      if (args === null || typeof args !== "object" || Array.isArray(args)) {
        return toolError("tool arguments must be a JSON object");
      }
      try {
        return toolResult(tool.handler(args, ctx));
      } catch (err) {
        if (err instanceof ToolInputError) return toolError(err.message);
        if (err instanceof ScopeError) return toolError(err.message);
        return toolError(String(err?.message || err).slice(0, 400));
      }
    }
    case "resources/list":
      return {
        resources: resourceDefs(ctx.root, ctx.env).map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType }))
      };
    case "resources/read": {
      const uri = params.uri;
      const def = resourceDefs(ctx.root, ctx.env).find((r) => r.uri === uri);
      if (!def) throw new ProtocolError(-32602, `Unknown resource: ${String(uri)}`);
      let text;
      try {
        text = fs.readFileSync(def.file, "utf8");
      } catch {
        text = def.mimeType === "application/json" ? `${JSON.stringify({ pending: true }, null, 2)}\n` : `# Not written yet\n\n${path.basename(def.file)} does not exist in this checkout.\n`;
      }
      if (def.mimeType === "application/json") {
        try {
          JSON.parse(text);
        } catch {
          text = `${JSON.stringify({ pending: true, error: "invalid JSON in resource file" }, null, 2)}\n`;
        }
      }
      return { contents: [{ uri: def.uri, mimeType: def.mimeType, text }] };
    }
    case "prompts/list":
      return {
        prompts: loadSkills(ctx.root).map((s) => ({
          name: s.name,
          description: s.description,
          arguments: [{ name: "target", description: "Optional target path, file or scope to focus on.", required: false }]
        }))
      };
    case "prompts/get": {
      const name = params.name;
      const skill = loadSkills(ctx.root).find((s) => s.name === name);
      if (!skill) throw new ProtocolError(-32602, `Unknown prompt: ${String(name)}`);
      const target = params.arguments && typeof params.arguments.target === "string" ? params.arguments.target.trim() : "";
      const text = target ? `${skill.body}\n\nTarget: ${target}` : skill.body;
      return {
        description: skill.description,
        messages: [{ role: "user", content: { type: "text", text } }]
      };
    }
    default:
      throw new ProtocolError(-32601, `Method not found: ${method}`);
  }
}
