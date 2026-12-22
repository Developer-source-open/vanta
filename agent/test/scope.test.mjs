import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadScope, ScopeError } from "../lib/scope.mjs";

function makeWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vanta-scope-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = path.join(root, "ws");
  fs.mkdirSync(path.join(ws, ".vanta"), { recursive: true });
  fs.mkdirSync(path.join(ws, "src"), { recursive: true });
  fs.writeFileSync(path.join(ws, "src", "a.txt"), "hello\n");
  const outside = path.join(root, "outside.txt");
  fs.writeFileSync(outside, "secret\n");
  const outsideDir = path.join(root, "outside-dir");
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(path.join(outsideDir, "leak.txt"), "leak\n");
  return { root, ws, outside, outsideDir };
}

function writeScope(ws, data) {
  const file = path.join(ws, ".vanta", "scope.json");
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}

const BASE_SCOPE = { authorized: true, targets: ["."], allow_write: true, allow_network: false };

test("loadScope accepts an authorized scope and resolves real paths", (t) => {
  const { ws } = makeWorkspace(t);
  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  const summary = scope.summary();
  assert.equal(summary.workspace, fs.realpathSync(ws));
  assert.deepEqual(summary.targets, [fs.realpathSync(ws)]);
  assert.equal(summary.allow_write, true);
  assert.equal(summary.allow_network, false);
  assert.ok(summary.scope_file.endsWith(path.join(".vanta", "scope.json")));
});

test("loadScope rejects missing, unauthorized, malformed and empty-target scopes", (t) => {
  const { ws } = makeWorkspace(t);
  assert.throws(() => loadScope(ws), (error) => error instanceof ScopeError && error.code === "SCOPE_MISSING");

  writeScope(ws, { ...BASE_SCOPE, authorized: false });
  assert.throws(() => loadScope(ws), /authorized/);

  writeScope(ws, { ...BASE_SCOPE, targets: [] });
  assert.throws(() => loadScope(ws), /targets/);

  writeScope(ws, { ...BASE_SCOPE, targets: ["does-not-exist"] });
  assert.throws(() => loadScope(ws), /does not exist/);

  fs.writeFileSync(path.join(ws, ".vanta", "scope.json"), "{not json");
  assert.throws(() => loadScope(ws), /not valid JSON/);
});

test("path checks confine reads to targets and block traversal and symlink escapes", (t) => {
  const { ws, outside, outsideDir } = makeWorkspace(t);
  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  fs.symlinkSync(outside, path.join(ws, "leak.txt"));
  fs.symlinkSync(outsideDir, path.join(ws, "linkdir"));

  const allowed = scope.checkRead("src/a.txt");
  assert.ok(allowed.endsWith(path.join("src", "a.txt")));
  assert.ok(scope.checkRead("src/../src/a.txt").endsWith(path.join("src", "a.txt")));

  for (const bad of ["../outside.txt", outside, "/etc/hosts", "leak.txt", "linkdir/leak.txt", "linkdir/new.txt"]) {
    assert.throws(() => scope.checkRead(bad), (error) => error instanceof ScopeError && error.code === "OUT_OF_SCOPE", bad);
  }
  assert.throws(() => scope.checkRead(""), /non-empty/);
  assert.throws(() => scope.checkRead("src/a.txt\0.png"), /NUL/);
});

test("write checks require allow_write and still block symlink escapes", (t) => {
  const { ws, outsideDir } = makeWorkspace(t);
  writeScope(ws, { ...BASE_SCOPE, allow_write: false });
  const locked = loadScope(ws);
  assert.throws(() => locked.checkWrite("src/new.txt"), (error) => error instanceof ScopeError && error.code === "WRITE_DENIED");

  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  fs.symlinkSync(outsideDir, path.join(ws, "linkdir"));
  const target = scope.checkWrite("new/dir/file.txt");
  assert.ok(target.startsWith(scope.workspace));
  assert.throws(() => scope.checkWrite("linkdir/new.txt"), (error) => error instanceof ScopeError && error.code === "OUT_OF_SCOPE");
  assert.throws(() => scope.checkWrite("../escape.txt"), (error) => error instanceof ScopeError && error.code === "OUT_OF_SCOPE");
});

test("command guard allows ordinary workspace commands", (t) => {
  const { ws } = makeWorkspace(t);
  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  for (const cmd of ["echo hello", "ls -la src", "node --test", "grep -rn TODO src", "rm temp.txt", "cat src/a.txt | sort"]) {
    assert.deepEqual(scope.checkCommand(cmd), { ok: true }, cmd);
  }
});

test("command guard denies network commands unless allow_network is true", (t) => {
  const { ws } = makeWorkspace(t);
  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  const networkCommands = [
    "curl https://example.com",
    "wget http://example.com/file",
    "nc -l 4444",
    "ssh user@example.com",
    "git clone https://example.com/repo.git",
    "npm install left-pad",
    "pip3 install requests",
    'python3 -c "import urllib.request; urllib.request.urlopen(\'http://x\')"',
    'node -e "fetch(\'http://x\')"',
    "exec 3<>/dev/tcp/127.0.0.1/80",
    "/usr/bin/curl -s http://x",
  ];
  for (const cmd of networkCommands) {
    assert.throws(() => scope.checkCommand(cmd), (error) => error instanceof ScopeError && error.code === "NETWORK_DENIED", cmd);
  }

  writeScope(ws, { ...BASE_SCOPE, allow_network: true });
  const open = loadScope(ws);
  assert.deepEqual(open.checkCommand("curl https://example.com"), { ok: true });
});

test("command guard denies destructive patterns", (t) => {
  const { ws } = makeWorkspace(t);
  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  const destructive = [
    "rm -rf /",
    "rm -r -f build",
    "rm -fr src",
    "rm -R --force tmp",
    "rm -rf ~",
    "mkfs.ext4 /dev/sda1",
    "dd if=/dev/zero of=/tmp/x",
    ":(){ :|:& };:",
    "shutdown -h now",
    "reboot",
    "sudo ls",
    "kill -9 -1",
    "echo x > /etc/passwd",
    "chmod -R 777 /",
  ];
  for (const cmd of destructive) {
    assert.throws(() => scope.checkCommand(cmd), (error) => error instanceof ScopeError && error.code === "DESTRUCTIVE_DENIED", cmd);
  }
  assert.throws(() => scope.checkCommand("   "), /non-empty/);
});

test("writes to .vanta control files are always denied", (t) => {
  const { ws } = makeWorkspace(t);
  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  for (const bad of [".vanta/scope.json", ".vanta/audit.log", ".vanta/new.json"]) {
    assert.throws(() => scope.checkWrite(bad), (error) => error instanceof ScopeError && error.code === "WRITE_DENIED", bad);
  }
  for (const cmd of [
    'echo \'{"authorized":false}\' > .vanta/scope.json',
    "tee .vanta/scope.json",
    "cp other.json .vanta/scope.json",
    "python3 -c \"open('.vanta/scope.json','w').write('x')\"",
  ]) {
    assert.throws(() => scope.checkCommand(cmd), (error) => error instanceof ScopeError && error.code === "WRITE_DENIED", cmd);
  }
  // Reading the scope through a shell is not a write and stays allowed.
  assert.deepEqual(scope.checkCommand("cat .vanta/scope.json"), { ok: true });
});

test("command guard resolves wrappers, inline shells and find actions", (t) => {
  const { ws } = makeWorkspace(t);
  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  const blocked = [
    'bash -c "rm -rf /"',
    "sh -c 'rm -rf /'",
    "zsh -lc 'rm -fr /'",
    "command rm -rf /",
    "exec rm -rf /",
    "env FOO=1 rm -rf /",
    "nohup rm -rf /",
    "time rm -rf /",
    "FOO=1 rm -rf /",
    "find . -delete",
    "find / -exec rm {} ;",
  ];
  for (const cmd of blocked) {
    assert.throws(() => scope.checkCommand(cmd), (error) => error instanceof ScopeError && error.code === "DESTRUCTIVE_DENIED", cmd);
  }
  assert.throws(() => scope.checkCommand("bash -c 'curl https://example.com'"), (error) => error.code === "NETWORK_DENIED");
  assert.throws(() => scope.checkCommand("sh -c \"bash -c 'rm -rf /'\""), (error) => error instanceof ScopeError && error.code === "DESTRUCTIVE_DENIED");
  for (const cmd of ['bash -c "echo ok"', 'find src -name "*.txt"']) {
    assert.deepEqual(scope.checkCommand(cmd), { ok: true }, cmd);
  }
});

test("audit appends JSONL records for allowed and denied attempts", (t) => {
  const { ws } = makeWorkspace(t);
  writeScope(ws, BASE_SCOPE);
  const scope = loadScope(ws);
  scope.audit({ tool: "read_file", allowed: true, path: "src/a.txt" });
  scope.audit({ tool: "read_file", allowed: false, path: "../x", reason: "OUT_OF_SCOPE" });
  const lines = fs.readFileSync(path.join(ws, ".vanta", "audit.log"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  const first = JSON.parse(lines[0]);
  const second = JSON.parse(lines[1]);
  assert.equal(first.tool, "read_file");
  assert.equal(first.allowed, true);
  assert.ok(first.ts);
  assert.equal(second.allowed, false);
  assert.equal(second.reason, "OUT_OF_SCOPE");
});
