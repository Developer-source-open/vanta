import fs from "node:fs";
import path from "node:path";

export class ScopeError extends Error {
  constructor(message, code = "SCOPE_DENIED") {
    super(message);
    this.name = "ScopeError";
    this.code = code;
  }
}

const DESTRUCTIVE_COMMANDS = new Set([
  "mkfs", "dd", "shutdown", "reboot", "halt", "poweroff", "killall", "sudo", "su", "doas",
  "fdisk", "sfdisk", "parted", "wipefs", "diskutil", "format", "mkswap", "swapon", "swapoff",
]);

const NETWORK_COMMANDS = new Set([
  "curl", "wget", "nc", "ncat", "netcat", "socat", "ssh", "scp", "sftp", "telnet", "ftp",
  "rsync", "dig", "nslookup", "traceroute", "tracepath", "whois", "smbclient", "http", "https",
]);

const NETWORK_GIT_SUBCOMMANDS = new Set(["clone", "fetch", "pull", "push", "ls-remote", "submodule"]);
const NETWORK_PKG_SUBCOMMANDS = new Set(["install", "add", "publish", "update", "upgrade", "download", "get", "login"]);
const NETWORK_CODE_PATTERN = /\b(urllib|urlopen|requests\.|httpx|http\.client|aiohttp|socket\.|https?\.request|https?\.get|fetch\s*\(|axios|got\s*\(|net\.connect|WebSocket|s_client)\b/i;
const URL_PATTERN = /[a-z][a-z0-9+.-]*:\/\//i;

export function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realOrNearest(target) {
  let cur = target;
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  let base;
  try {
    base = fs.realpathSync(cur);
  } catch {
    base = cur;
  }
  return tail.length ? path.join(base, ...tail) : base;
}

function stripQuotes(token) {
  return token.replace(/^['"]|['"]$/g, "");
}

/** Split a shell line into simple command segments on control operators. */
export function splitSegments(command) {
  return String(command)
    .split(/;|&&|\|\||\||\n|\r|`|\$\(/g)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Return the command name for a segment, skipping env assignments and `env`. */
function commandName(tokens) {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
  if (tokens[i] === "env") i++;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
  const raw = tokens[i] || "";
  return path.basename(stripQuotes(raw));
}

function hasRecursiveForceRm(tokens) {
  const rest = tokens.slice(1).map(stripQuotes);
  const flagTokens = rest.filter((t) => t.startsWith("-"));
  let recursive = false;
  let force = false;
  for (const t of flagTokens) {
    if (t === "--recursive") recursive = true;
    else if (t === "--force") force = true;
    else if (/^-[A-Za-z]+$/.test(t)) {
      if (/[rR]/.test(t)) recursive = true;
      if (/f/.test(t)) force = true;
    }
  }
  const targets = rest.filter((t) => !t.startsWith("-"));
  const rootTargets = new Set(["/", "/*", "~", "~/", "$HOME", "${HOME}", "..", "../", "*"]);
  const dangerousTarget = targets.some((t) => rootTargets.has(t) || /^\/\*+$/.test(t));
  return { recursive, force, dangerousTarget };
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/** Strip env assignments and transparent command wrappers so the real command name is checked. */
function stripLeadingWrappers(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const raw = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) {
      i++;
      continue;
    }
    const name = path.basename(stripQuotes(raw));
    if (name === "command" || name === "exec" || name === "time") {
      i++;
      while (i < tokens.length && tokens[i].startsWith("-")) i++;
      continue;
    }
    if (name === "env") {
      i++;
      while (i < tokens.length && (tokens[i].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]))) i++;
      continue;
    }
    if (name === "nohup") {
      i++;
      continue;
    }
    if (name === "nice") {
      i++;
      while (i < tokens.length && (tokens[i].startsWith("-") || /^-?\d+$/.test(tokens[i]))) i++;
      continue;
    }
    if (name === "timeout") {
      i++;
      while (i < tokens.length && tokens[i].startsWith("-")) i++;
      if (i < tokens.length) i++;
      continue;
    }
    break;
  }
  return tokens.slice(i);
}

/** If the tokens start with a shell running an inline -c payload, return that payload. */
function shellPayload(tokens) {
  if (tokens.length < 3) return null;
  const name = path.basename(stripQuotes(tokens[0]));
  if (!SHELLS.has(name)) return null;
  for (let i = 1; i < tokens.length; i++) {
    const t = stripQuotes(tokens[i]);
    if (t === "--") break;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t)) {
      const rest = tokens.slice(i + 1).join(" ").trim();
      return rest ? stripQuotes(rest) : null;
    }
    if (!t.startsWith("-")) break;
  }
  return null;
}

function mentionsVantaControlWrite(segment) {
  if (!/(?:^|[\/\s'"])\.vanta(?:\/|\b)/.test(segment)) return false;
  if (/>>?/.test(segment)) return true;
  return /(?:^|[\s;|&])(?:tee|cp|mv|rm|touch|chmod|chown|ln|truncate|install|dd|sed|perl|python[0-9.]*|node)\b/.test(segment);
}

export class Scope {
  constructor({ workspace, scopeFile, targets, allowWrite, allowNetwork }) {
    this.workspace = fs.realpathSync(workspace);
    this.scopeFile = scopeFile;
    this.targets = targets;
    this.allowWrite = allowWrite;
    this.allowNetwork = allowNetwork;
  }

  summary() {
    return {
      workspace: this.workspace,
      scope_file: this.scopeFile,
      targets: this.targets,
      allow_write: this.allowWrite,
      allow_network: this.allowNetwork,
    };
  }

  /** Resolve a user path, following symlinks on existing ancestors, and confine it to a target. */
  resolvePath(input) {
    if (typeof input !== "string" || !input.trim()) {
      throw new ScopeError("path must be a non-empty string", "INVALID_PATH");
    }
    if (input.includes("\0")) throw new ScopeError("path contains a NUL byte", "INVALID_PATH");
    const abs = path.resolve(this.workspace, input);
    const effective = realOrNearest(abs);
    if (!this.targets.some((t) => isInside(effective, t))) {
      throw new ScopeError(`path is outside authorized targets: ${input}`, "OUT_OF_SCOPE");
    }
    return effective;
  }

  checkRead(input) {
    return this.resolvePath(input);
  }

  checkWrite(input) {
    const resolved = this.resolvePath(input);
    const vantaDir = path.join(this.workspace, ".vanta");
    if (isInside(resolved, vantaDir)) {
      throw new ScopeError(`writes to .vanta control files are blocked: ${input}`, "WRITE_DENIED");
    }
    if (!this.allowWrite) {
      throw new ScopeError(`writes are disabled by scope (allow_write is false): ${input}`, "WRITE_DENIED");
    }
    return resolved;
  }

  checkCommand(command, _depth = 0) {
    if (typeof command !== "string" || !command.trim()) {
      throw new ScopeError("command must be a non-empty string", "INVALID_COMMAND");
    }
    if (command.includes("\0")) throw new ScopeError("command contains a NUL byte", "INVALID_COMMAND");
    if (/:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/.test(command)) {
      throw new ScopeError("fork bomb pattern is blocked", "DESTRUCTIVE_DENIED");
    }
    if (/\/dev\/(tcp|udp)\//.test(command) && !this.allowNetwork) {
      throw new ScopeError("network access is disabled by scope (allow_network is false): /dev/tcp", "NETWORK_DENIED");
    }
    if (/>>?\s*\/(etc|usr|bin|sbin|System|Library|boot)\b/i.test(command)) {
      throw new ScopeError("redirect into a system directory is blocked", "DESTRUCTIVE_DENIED");
    }
    const segments = splitSegments(command);
    if (segments.length === 0) throw new ScopeError("command is empty", "INVALID_COMMAND");

    for (const segment of segments) {
      if (mentionsVantaControlWrite(segment)) {
        throw new ScopeError("writes to .vanta control files are blocked", "WRITE_DENIED");
      }
      const rawTokens = segment.split(/\s+/).filter(Boolean);
      const tokens = stripLeadingWrappers(rawTokens);
      if (tokens.length === 0) continue;
      const inline = shellPayload(tokens);
      if (inline !== null) {
        if (_depth >= 4) throw new ScopeError("nested shell command is too deep to verify", "DESTRUCTIVE_DENIED");
        this.checkCommand(inline, _depth + 1);
        continue;
      }
      const name = commandName(tokens);
      if (!name) continue;

      if (name === "find" && tokens.some((t) => ["-delete", "-exec", "-execdir", "-ok", "-okdir"].includes(t))) {
        throw new ScopeError("find with -delete or -exec is blocked", "DESTRUCTIVE_DENIED");
      }
      if (DESTRUCTIVE_COMMANDS.has(name) || name.startsWith("mkfs.") || (name === "init" && tokens.includes("0"))) {
        throw new ScopeError(`destructive command is blocked: ${name}`, "DESTRUCTIVE_DENIED");
      }
      if (name === "rm") {
        const info = hasRecursiveForceRm(tokens);
        if ((info.recursive && info.force) || info.dangerousTarget || (info.recursive && info.dangerousTarget)) {
          throw new ScopeError("destructive rm pattern is blocked", "DESTRUCTIVE_DENIED");
        }
      }
      if (name === "kill" && tokens.includes("-9") && tokens.includes("-1")) {
        throw new ScopeError("kill -9 -1 is blocked", "DESTRUCTIVE_DENIED");
      }
      if ((name === "chmod" || name === "chown") && tokens.some((t) => t === "-R" || t === "-r" || t === "--recursive")
        && tokens.some((t) => ["/", "/*", "~", "$HOME"].includes(stripQuotes(t)))) {
        throw new ScopeError(`recursive ${name} on a root path is blocked`, "DESTRUCTIVE_DENIED");
      }

      if (!this.allowNetwork) {
        const isInlineCode = ["python", "python3", "python2", "node", "nodejs", "deno", "bun", "perl", "ruby", "php"].includes(name);
        const hasUrl = URL_PATTERN.test(segment);
        const strongNet = NETWORK_COMMANDS.has(name)
          || (name === "openssl" && tokens.includes("s_client"))
          || /\/(dev)\/(tcp|udp)\//.test(segment);
        if (strongNet) {
          throw new ScopeError(`network access is disabled by scope (allow_network is false): ${name}`, "NETWORK_DENIED");
        }
        if (name === "git" && tokens.slice(1).some((t) => NETWORK_GIT_SUBCOMMANDS.has(t))) {
          throw new ScopeError("network git subcommand is disabled by scope (allow_network is false)", "NETWORK_DENIED");
        }
        if (["npm", "pnpm", "yarn", "bun", "pip", "pip3", "npx", "apt", "apt-get", "brew", "go", "cargo", "gem"].includes(name)
          && tokens.slice(1).some((t) => NETWORK_PKG_SUBCOMMANDS.has(t))) {
          throw new ScopeError(`package manager network command is disabled by scope: ${name}`, "NETWORK_DENIED");
        }
        if ((isInlineCode && (NETWORK_CODE_PATTERN.test(segment) || hasUrl))
          || (hasUrl && /(^|\s)(nc|ncat|socat|telnet|ftp)\s/i.test(segment))) {
          throw new ScopeError("inline network code is disabled by scope (allow_network is false)", "NETWORK_DENIED");
        }
      }
    }
    return { ok: true };
  }

  audit(entry) {
    const dir = path.join(this.workspace, ".vanta");
    fs.mkdirSync(dir, { recursive: true });
    const record = { ts: new Date().toISOString(), ...entry };
    fs.appendFileSync(path.join(dir, "audit.log"), `${JSON.stringify(record)}\n`, "utf8");
  }
}

export function loadScope(workspace = process.cwd(), scopePath = null) {
  const wsAbs = path.resolve(workspace);
  if (!fs.existsSync(wsAbs) || !fs.statSync(wsAbs).isDirectory()) {
    throw new ScopeError(`workspace is not a directory: ${workspace}`, "INVALID_WORKSPACE");
  }
  const realWorkspace = fs.realpathSync(wsAbs);
  const scopeFile = scopePath ? path.resolve(scopePath) : path.join(realWorkspace, ".vanta", "scope.json");
  let raw;
  try {
    raw = fs.readFileSync(scopeFile, "utf8");
  } catch {
    throw new ScopeError(`scope file is missing or unreadable: ${scopeFile}`, "SCOPE_MISSING");
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ScopeError(`scope file is not valid JSON: ${scopeFile}`, "SCOPE_INVALID");
  }
  if (!data || data.authorized !== true) {
    throw new ScopeError("scope file must set \"authorized\": true", "NOT_AUTHORIZED");
  }
  if (!Array.isArray(data.targets) || data.targets.length === 0 || data.targets.some((t) => typeof t !== "string" || !t.trim())) {
    throw new ScopeError("scope file needs a non-empty \"targets\" array of paths", "SCOPE_INVALID");
  }
  const targets = [];
  for (const target of data.targets) {
    const abs = path.resolve(realWorkspace, target);
    if (!fs.existsSync(abs)) {
      throw new ScopeError(`scope target does not exist: ${target}`, "SCOPE_INVALID");
    }
    let real;
    try {
      real = fs.realpathSync(abs);
    } catch {
      throw new ScopeError(`scope target cannot be resolved: ${target}`, "SCOPE_INVALID");
    }
    if (!targets.includes(real)) targets.push(real);
  }
  return new Scope({
    workspace: realWorkspace,
    scopeFile,
    targets,
    allowWrite: data.allow_write === true,
    allowNetwork: data.allow_network === true,
  });
}
