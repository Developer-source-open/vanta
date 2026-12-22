# VANTA MCP server

Zero-dependency stdio MCP server (newline-delimited JSON-RPC 2.0) that exposes VANTA-S1 inference, the VANTA scope guard, static binary inspection, review bundling, measured model info and sourced benchmarks to any MCP client.

## Run

```sh
node mcp/server.mjs
```

Example MCP client config:

```json
{
  "mcpServers": {
    "vanta": { "command": "node", "args": ["/absolute/path/to/vanta/mcp/server.mjs"] }
  }
}
```

Environment: `VANTA_DATA_DIR` overrides the data folder (default `cloud/data`, which contains the real weights, metrics, parity and bench files).

## Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `vanta_triage_code` | `{code}` (1..2000 bytes) | Label, confidence, probabilities from VANTA-S1 own weights |
| `vanta_generate` | `{prompt, tokens<=64, temperature<=1.2, seed?}` | Continuation bytes/text from VANTA-S1 |
| `vanta_scope_check` | `{workspace, scope_file?, path?, write?, command?}` | Allowed/denied with code and reason; `scope_file` must resolve inside the workspace |
| `vanta_inspect_binary` | `{workspace, path}` | Size, sha256, format, printable strings sample (read-only, max 32 MiB) |
| `vanta_review_bundle` | `{workspace, target?, max_bytes?}` | Line-numbered text bundle; skips hidden/build dirs and symlinks |
| `vanta_model_info` | `{}` | Architecture, params, measured metrics or pending |
| `vanta_benchmarks` | `{}` | Measured bench data + sourced published rows, or pending |

Resources: `vanta://metrics`, `vanta://bench`, `vanta://model-card`. Prompts: `authorized-security-review`, `agentic-rust-tdd`, `reverse-engineering-static`.

## Safety

- The scope shell guard is a blocklist, not an OS sandbox.
- `vanta_review_bundle` and `vanta_inspect_binary` stay inside the workspace; symlinks are skipped/refused.
- Requests are bounded: 1 MiB per stdio line, 32 MiB for binary inspection, 200 KiB bundle cap.
- No tool sends data to a network service; inference runs locally in-process on `cloud/data/weights.json`.

## Test and evals

```sh
node --test mcp/test/*.test.mjs        # protocol, tools, safety, stdio, line cap
node mcp/evals/verify.mjs              # checks the 10 Q/A pairs in evals/questions.xml against real data/tools
```
