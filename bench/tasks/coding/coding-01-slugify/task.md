# Task: implement `slugify` in `src/lib.rs`

Implement `pub fn slugify(input: &str) -> String`:

- Keep ASCII letters and digits only. Lowercase ASCII letters.
- Each run of other characters becomes a single `-`.
- Trim leading and trailing `-`.
- Empty input or input with no ASCII letters/digits returns `""`.

Acceptance: `rustc --edition 2021 --test src/lib.rs` exits 0. Keep the existing tests and their names. Do not add dependencies.
