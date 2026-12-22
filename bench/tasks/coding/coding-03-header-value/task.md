# Task: implement `header_value` in `src/lib.rs`

Implement `pub fn header_value(input: &str) -> Option<&str>` for sanitizing an HTTP header value:

- Allow only printable ASCII bytes (`0x20` to `0x7e`). Reject CR, LF, NUL, tabs, DEL, and non-ASCII bytes.
- Trim leading and trailing ASCII space characters (`' '`).
- Return `None` if the trimmed value is empty.
- Otherwise return `Some(trimmed_slice)`.

Acceptance: `rustc --edition 2021 --test src/lib.rs` exits 0. Keep the existing tests and their names. Do not add dependencies.
