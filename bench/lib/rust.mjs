// Rust task grading helper: appends hidden tests to the agent's lib.rs and runs rustc --test.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const execFileP = promisify(execFile);

export async function runCmd(cmd, args, { cwd, timeoutMs = 60000, env = {}, input } = {}) {
  try {
    const child = execFileP(cmd, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, ...env },
    });
    if (input !== undefined && child.child?.stdin) {
      child.child.stdin.end(input);
    }
    const { stdout, stderr } = await child;
    return { ok: true, code: 0, stdout: String(stdout), stderr: String(stderr) };
  } catch (e) {
    return {
      ok: false,
      code: typeof e.code === "number" ? e.code : -1,
      stdout: String(e.stdout || ""),
      stderr: String(e.stderr || ""),
      error: e.message,
      killed: Boolean(e.killed),
      signal: e.signal || null,
    };
  }
}

export async function runCmdWithInput(cmd, args, { cwd, timeoutMs = 60000, env = {}, input = "" } = {}) {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      stdout += d.toString();
      if (stdout.length > 2_000_000) stdout = stdout.slice(-2_000_000);
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 2_000_000) stderr = stderr.slice(-2_000_000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout, stderr: stderr + String(err?.message || err), error: String(err?.message || err) });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !timedOut, code: code ?? -1, signal, timed_out: timedOut, stdout, stderr });
    });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

// Grades an agent's workspace: reads <workspace>/src/lib.rs, appends hidden tests, compiles and runs.
export async function gradeRustWorkspace(workspaceDir, hiddenTestsPath, { timeoutMs = 90000 } = {}) {
  const libPath = path.join(workspaceDir, "src", "lib.rs");
  let source;
  try {
    source = await readFile(libPath, "utf8");
  } catch (e) {
    return { pass: false, stage: "read", detail: `missing ${libPath}: ${e.message}`, stdout: "", stderr: "" };
  }
  let hidden = "";
  if (hiddenTestsPath) {
    try {
      hidden = await readFile(hiddenTestsPath, "utf8");
    } catch (e) {
      return { pass: false, stage: "hidden", detail: `missing hidden tests: ${e.message}`, stdout: "", stderr: "" };
    }
  }
  const gradeDir = await mkdtemp(path.join(os.tmpdir(), "vanta-grade-"));
  try {
    const graderPath = path.join(gradeDir, "grader.rs");
    await writeFile(graderPath, `${source}\n\n// ---- hidden grader tests ----\n${hidden}\n`, "utf8");
    const rustc = process.env.RUSTC || "rustc";
    const binPath = path.join(gradeDir, "testbin");
    const compile = await runCmd(rustc, ["--edition", "2021", "--test", graderPath, "-o", binPath], {
      cwd: gradeDir,
      timeoutMs,
      env: { RUSTC_BOOTSTRAP: "" },
    });
    if (!compile.ok) {
      return {
        pass: false,
        stage: "compile",
        detail: "rustc --test failed",
        stdout: compile.stdout.slice(-2000),
        stderr: (compile.stderr + compile.error || "").slice(-3000),
      };
    }
    const run = await runCmd(binPath, [], { cwd: gradeDir, timeoutMs });
    const out = `${run.stdout}\n${run.stderr}`;
    const pass = run.ok && /test result: ok\./.test(out);
    return {
      pass,
      stage: pass ? "pass" : "tests",
      detail: pass ? "all tests passed" : `tests failed (exit ${run.code})`,
      stdout: out.slice(-4000),
      stderr: run.stderr.slice(-2000),
    };
  } finally {
    await rm(gradeDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Extract the first fenced code block (any language tag) or fall back to the whole text if it looks like code.
export function extractCodeBlock(text) {
  if (typeof text !== "string") return null;
  const fence = /```(?:rust|rs)?\s*\n([\s\S]*?)```/i.exec(text);
  if (fence) return fence[1].trim() + "\n";
  const loose = /```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```/.exec(text);
  if (loose) return loose[1].trim() + "\n";
  if (/pub\s+fn\s+/.test(text)) return text.trim() + "\n";
  return null;
}
