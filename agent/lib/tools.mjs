import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { triageRemote } from "./providers.mjs";
import { relativeTo, truncate } from "./util.mjs";

const SKIP_DIRS = new Set([
  ".git", "node_modules", "target", ".vanta", ".venv", "venv", "dist", "build", ".next",
  "__pycache__", ".cache", "coverage",
]);

export const READ_ONLY_TOOLS = ["list_files", "read_file", "search", "inspect_binary", "triage_code"];
export const REVIEW_TOOLS = ["list_files", "read_file"];
export const ALL_TOOLS = ["list_files", "read_file", "write_file", "run_command", "search", "inspect_binary", "triage_code"];

export const TOOL_HELP = {
  list_files: '{"path"?: string, "depth"?: number<=4} lists files under an allowed path',
  read_file: '{"path": string, "max_bytes"?: number<=60000} reads a text file; the result includes numbered lines with exact line numbers',
  write_file: '{"path": string, "content": string} writes a file (needs allow_write)',
  run_command: '{"command": string, "timeout_ms"?: number<=30000} runs a shell command in the workspace root, no cd needed (scope blocklist applies)',
  search: '{"pattern": string, "path"?: string} regex or substring search across workspace files',
  inspect_binary: '{"path": string} read-only static inspection: size, sha256, magic/kind, printable strings sample',
  triage_code: '{"code": string} classifies a code snippet with VANTA-S1 (sqli, xss, cmdi, path_traversal, insecure_deserialization, safe)',
};

export function describeTools(allowed = ALL_TOOLS) {
  return allowed.map((name) => `- ${name}: ${TOOL_HELP[name] || "no description"}`).join("\n");
}

function requireString(args, key) {
  const value = args?.[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`missing required argument: ${key}`);
  }
  return value;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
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

function runShell(command, cwd, timeoutMs = 30000) {
  const cap = 65536;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn("/bin/sh", ["-c", command], {
        cwd,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
          HOME: process.env.HOME || cwd,
          TMPDIR: process.env.TMPDIR || "/tmp",
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
          TERM: "dumb",
        },
      });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const append = (current, chunk) => (current.length >= cap ? current : (current + chunk.toString("utf8")).slice(0, cap));
    child.stdout.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = append(stderr, chunk); });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
      }
    }, timeoutMs);
    timer.unref?.();
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exit_code: code === null ? -1 : code, stdout, stderr, timed_out: timedOut });
    };
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => finish(code));
  });
}

function walkFiles(scope, rootAbs, { maxDepth = 2, maxEntries = 250, filesOnly = false } = {}) {
  const entries = [];
  let truncated = false;
  if (!fs.existsSync(rootAbs)) return { entries, truncated };
  const rootStat = fs.statSync(rootAbs);
  if (rootStat.isFile()) {
    entries.push({ path: relativeTo(scope.workspace, rootAbs), type: "file", size: rootStat.size });
    return { entries, truncated };
  }
  const queue = [{ dir: rootAbs, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (item.name === ".DS_Store") continue;
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      const full = path.join(dir, item.name);
      const isDir = item.isDirectory();
      if (isDir) {
        if (SKIP_DIRS.has(item.name)) continue;
        if (!filesOnly) entries.push({ path: relativeTo(scope.workspace, full), type: "dir" });
        if (depth + 1 < maxDepth) queue.push({ dir: full, depth: depth + 1 });
      } else {
        let size = 0;
        try { size = fs.lstatSync(full).size; } catch { /* ignore */ }
        entries.push({ path: relativeTo(scope.workspace, full), type: item.isSymbolicLink() ? "symlink" : "file", size });
      }
    }
    if (truncated) break;
  }
  return { entries, truncated };
}

export function createTools({ scope, ownApiUrl = "", fetchImpl = globalThis.fetch, shell = runShell, inlineLimit = 12288 } = {}) {
  function defaultTarget() {
    try {
      scope.checkRead(".");
      return ".";
    } catch {
      return scope.targets[0] || ".";
    }
  }

  async function audited(tool, info, fn) {
    try {
      const result = await fn();
      scope.audit({ tool, allowed: true, ...info });
      return result;
    } catch (error) {
      const reason = error?.message || String(error);
      scope.audit({ tool, allowed: false, ...info, reason });
      throw error;
    }
  }

  const tools = {
    async list_files(args = {}) {
      const target = typeof args.path === "string" && args.path.trim() ? args.path : defaultTarget();
      return audited("list_files", { path: truncate(target, 200) }, async () => {
        const rootAbs = scope.checkRead(target);
        const depth = clampInt(args.depth, 1, 4, 2);
        const { entries, truncated } = walkFiles(scope, rootAbs, { maxDepth: depth, maxEntries: 250 });
        return { root: relativeTo(scope.workspace, rootAbs), entries, truncated };
      });
    },

    async read_file(args = {}) {
      const target = requireString(args, "path");
      return audited("read_file", { path: truncate(target, 200) }, async () => {
        const abs = scope.checkRead(target);
        const stat = fs.statSync(abs);
        if (!stat.isFile()) throw new Error(`not a regular file: ${target}`);
        const maxBytes = clampInt(args.max_bytes, 1, 60000, 20000);
        const buf = Buffer.alloc(Math.min(maxBytes, stat.size));
        const fd = fs.openSync(abs, "r");
        let read = 0;
        try {
          read = fs.readSync(fd, buf, 0, buf.length, 0);
        } finally {
          fs.closeSync(fd);
        }
        const content = buf.subarray(0, read).toString("utf8");
        const numbered = content
          .split("\n")
          .map((line, idx) => `${idx + 1}| ${line}`)
          .join("\n");
        return {
          path: relativeTo(scope.workspace, abs),
          bytes_read: read,
          total_bytes: stat.size,
          truncated: read < stat.size,
          content,
          numbered,
        };
      });
    },

    async write_file(args = {}) {
      const target = requireString(args, "path");
      const content = typeof args.content === "string" ? args.content : null;
      return audited("write_file", { path: truncate(target, 200) }, async () => {
        if (content === null) throw new Error("missing required argument: content");
        const abs = scope.checkWrite(target);
        const bytes = Buffer.byteLength(content, "utf8");
        if (bytes > 200000) throw new Error(`content too large: ${bytes} bytes (limit 200000)`);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, "utf8");
        return { path: relativeTo(scope.workspace, abs), bytes_written: bytes };
      });
    },

    async run_command(args = {}) {
      const command = requireString(args, "command");
      return audited("run_command", { command: truncate(command, 300) }, async () => {
        scope.checkCommand(command);
        const timeoutMs = clampInt(args.timeout_ms, 200, 30000, 30000);
        const result = await shell(command, scope.workspace, timeoutMs);
        return {
          exit_code: result.exit_code,
          timed_out: result.timed_out,
          stdout: truncate(result.stdout, Math.floor(inlineLimit * 0.65)),
          stderr: truncate(result.stderr, Math.floor(inlineLimit * 0.35)),
        };
      });
    },

    async search(args = {}) {
      const pattern = requireString(args, "pattern");
      const target = typeof args.path === "string" && args.path.trim() ? args.path : defaultTarget();
      return audited("search", { pattern: truncate(pattern, 160), path: truncate(target, 200) }, async () => {
        const rootAbs = scope.checkRead(target);
        let matcher;
        try {
          matcher = (line) => new RegExp(pattern).test(line);
        } catch {
          matcher = (line) => line.includes(pattern);
        }
        const { entries } = walkFiles(scope, rootAbs, { maxDepth: 6, maxEntries: 2000, filesOnly: true });
        const matches = [];
        let truncated = false;
        for (const entry of entries) {
          if (entry.type !== "file") continue;
          const abs = path.join(scope.workspace, entry.path);
          let stat;
          try { stat = fs.statSync(abs); } catch { continue; }
          if (!stat.isFile() || stat.size > 512 * 1024) continue;
          let buf;
          try { buf = fs.readFileSync(abs); } catch { continue; }
          if (buf.subarray(0, 1024).includes(0)) continue;
          const lines = buf.toString("utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (!matcher(lines[i])) continue;
            if (matches.length >= 60) {
              truncated = true;
              break;
            }
            matches.push(`${entry.path}:${i + 1}: ${lines[i].slice(0, 300)}`);
          }
          if (truncated) break;
        }
        return { matches, truncated };
      });
    },

    async triage_code(args = {}) {
      const code = requireString(args, "code");
      return audited("triage_code", { bytes: Buffer.byteLength(code, "utf8") }, async () => {
        if (Buffer.byteLength(code, "utf8") > 2000) throw new Error("code too large for triage (limit 2000 bytes)");
        if (!ownApiUrl) throw new Error("VANTA_API_URL is not set; start VANTA Cloud or export the base URL");
        return triageRemote({ apiUrl: ownApiUrl, code, fetchImpl });
      });
    },

    async inspect_binary(args = {}) {
      const target = requireString(args, "path");
      return audited("inspect_binary", { path: truncate(target, 200) }, async () => {
        const abs = scope.checkRead(target);
        const stat = fs.statSync(abs);
        if (!stat.isFile()) throw new Error(`not a regular file: ${target}`);
        if (stat.size > 32 * 1024 * 1024) throw new Error(`file too large for static inspection (limit 32 MB): ${stat.size} bytes`);
        const buf = fs.readFileSync(abs);
        const sample = buf.subarray(0, Math.min(buf.length, 4096));
        let printable = 0;
        for (const b of sample) {
          if (b === 9 || b === 10 || b === 13 || (b >= 0x20 && b <= 0x7e)) printable++;
        }
        return {
          path: relativeTo(scope.workspace, abs),
          size: stat.size,
          sha256: crypto.createHash("sha256").update(buf).digest("hex"),
          magic_hex: buf.subarray(0, 16).toString("hex"),
          kind: detectKind(buf),
          printable_ratio: sample.length ? Number((printable / sample.length).toFixed(3)) : 0,
          strings_sample: extractStrings(buf),
        };
      });
    },
  };

  return tools;
}
