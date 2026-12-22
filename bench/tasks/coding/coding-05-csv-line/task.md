# Task: implement `parse_csv_line` in `src/lib.rs`

Implement `pub fn parse_csv_line(input: &str) -> Option<Vec<String>>` for one CSV line:

- Fields are separated by `,`. The input is a single line (no newlines).
- Reject NUL, CR and LF anywhere in the input: return `None`.
- An unquoted field is any text up to the next `,` or the end of input. It cannot contain `"` (return `None`).
- A quoted field starts with `"` at the start of a field. Inside a quoted field, `""` is a literal `"`.
  A single `"` closes the quoted field. After the closing quote, only `,` or the end of input is allowed.
  A quoted field that is never closed returns `None`.
- Spaces and tabs are literal characters. Nothing is trimmed.
- Empty input returns `Some(vec![])`.
- Empty fields are allowed: `","` -> `["", ""]`; `"a,"` -> `["a", ""]`; `",a"` -> `["", "a"]`.
- A quoted empty field `""` yields `""`.

Examples: `a,b,c` -> `["a","b","c"]`; `"a,b",c` -> `["a,b","c"]`; `"a""b"` -> `["a\"b"]`.

Acceptance: `rustc --edition 2021 --test src/lib.rs` exits 0. Keep the existing tests and their names. Do not add dependencies.
