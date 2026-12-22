---
name: agentic-rust-tdd
description: Drives Rust coding tasks with red-green-refactor TDD, cargo fmt/clippy/test gates and minimal diffs. Use whenever writing, fixing, refactoring or testing Rust code, when a task touches Cargo crates, binaries, parsers or CLIs, or when a Rust test or build fails.
---

# Agentic Rust TDD

Make Rust changes one failing test at a time, and prove the result with the same commands the project runs.

## Before editing

Read the crate layout (`Cargo.toml`, module tree, existing tests) and find the code the change touches. Check every caller of a function you plan to change. Keep the project's existing structure, naming and error-handling style.

## The cycle

1. **RED**: Put the test in `#[cfg(test)] mod tests` of the same file (or the project's existing test module). Follow `test_{function}_{scenario}`. Run only that test and watch it fail for the expected reason:
   `cargo test <module>::tests::<name> -- --nocapture`
   If it passes at once, the test proves nothing. Fix the test.
2. **GREEN**: Write the smallest production change that makes the test pass. No speculative options, wrappers or "for later" hooks. Run the test again and see it pass.
3. **REFACTOR**: Remove duplication and awkward names only where the change made them obvious. Re-run the test.

Useful test shapes:

| Code | Test |
| --- | --- |
| Pure function | literal input, `assert_eq!` on output |
| Parser or filter | raw input, assert contains or not contains |
| Validation boundary | bad inputs such as `../etc/passwd`, assert rejection |
| Error path | bad input, `assert!(result.is_err())` |
| Roundtrip | encode, decode, compare equality |

Skip pure TDD when the unit calls `Command::new()` (test the parser or command builder instead), calls `process::exit` (return `Result` first), or does direct I/O (use a temp directory or test the pure logic separately).

## Rules for the change

- Never delete or skip a failing test to get green. Fix the cause.
- Keep error handling and validation that already exists. At trust boundaries, validate paths, sizes and inputs.
- Do not add a dependency for something the standard library or an existing crate already does.
- A shortcut with a known limit gets one comment: `// shortcut: <limit>, <when to upgrade>`.

## Gate before you finish

Run from the workspace or crate root and read the real output:

```sh
cargo fmt --all --check
cargo clippy --all-targets -- -D warnings
cargo test
```

If a command is unavailable in this workspace (for example no `rustfmt`), say which command you could not run. Never report a check as passing unless you ran it and saw it pass.

## Done when

The new test failed before the change and passes after it, the remaining suite passes, and `fmt` and `clippy` are clean (or the exact unavailable check is named in the report).
