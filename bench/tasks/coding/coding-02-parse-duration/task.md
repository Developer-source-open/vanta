# Task: implement `parse_duration` in `src/lib.rs`

Implement `pub fn parse_duration(input: &str) -> Option<u64>`:

- Parse a compact duration made of one or more `<digits><unit>` groups, such as `1h30m`, `45s`, `2m`, `1d12h`.
- Units are lowercase `s` (1), `m` (60), `h` (3600), `d` (86400).
- Groups may be in any order and a unit may repeat; all values are summed.
- No spaces, signs, underscores, or uppercase letters. The whole input must match.
- Empty input is `None`. `"0s"` is `Some(0)`.
- Use checked arithmetic; overflow returns `None`.

Acceptance: `rustc --edition 2021 --test src/lib.rs` exits 0. Keep the existing tests and their names. Do not add dependencies.
