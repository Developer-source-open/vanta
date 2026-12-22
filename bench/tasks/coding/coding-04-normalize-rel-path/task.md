# Task: implement `normalize_rel_path` in `src/lib.rs`

Implement `pub fn normalize_rel_path(input: &str) -> Option<String>`:

- Reject empty input, any NUL byte, paths starting with `/` or `\`, and Windows drive prefixes (`<ascii-letter>:`).
- Split on `/` and `\`. Skip empty segments and `.` segments.
- If any segment is `..`, return `None` (strict; no parent traversal).
- Join the remaining segments with `/`. If no segment remains, return `None`.

Examples: `a//b/./c` -> `Some("a/b/c")`; `a\b\c` -> `Some("a/b/c")`; `../etc/passwd` -> `None`; `/etc/passwd` -> `None`; `.` -> `None`; `C:\x` -> `None`.

Acceptance: `rustc --edition 2021 --test src/lib.rs` exits 0. Keep the existing tests and their names. Do not add dependencies.
