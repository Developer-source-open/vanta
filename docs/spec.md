# VANTA spec (2026-12-22)

## Goal

Build VANTA, an authorized security AI system, within the real limits of this machine and the connected cloud accounts. Ship:

1. **VANTA-S1**: an own-weight model trained from scratch (no pretrained base). Rust trainer and inference. Two heads on one backbone: byte-level language model and 6-class security triage classifier. Uncensored by construction: no refusal fine-tune, no output filter, no RLHF layer.
2. **VANTA Agent**: a scope-guarded agent CLI for authorized security review, static reverse engineering, data-breach incident response and agentic Rust coding. It uses VANTA-S1 for triage and routes hard reasoning to reachable models through Nitrogen Cloud, including an open uncensored (heretic) route when requested.
3. **VANTA Cloud**: Vercel project `vanta-security` (live at https://vanta-security-gold.vercel.app, GitHub repo `Developer-source-open/vanta`, root `cloud/`) serving the scorecard page and the VANTA-S1 inference API (own weights run in a Node function).
4. **Evidence**: real measured numbers for VANTA-S1 and the agent harness, published benchmark numbers for other models with sources, and an honest limits section.

## Hard truth (must appear in README, scorecard and final report)

Training a frontier model that beats released or unreleased frontier labs is not possible here: no GPU, 8 GB RAM, CPU-only free cloud runners, under 9 hours. VANTA-S1 is small (2,170,566 params). It cannot compete with frontier LLMs. "Top 1 forever" is not a reachable claim and must not be stated. Unreleased models have no public benchmark numbers, so none are shown as fact.

## Scope and safety

- Allowed: own systems, CTFs, bug bounty scopes, defensive audits, static reverse engineering of local artifacts, Rust coding with tests.
- Not built: tools for unauthorized access, credential theft, malware, or data exfiltration from third parties.
- Every agent run needs a scope file with `authorized: true` and explicit target paths. The guard denies paths outside targets and network commands unless allowed. Audit log records tool calls.

## Ownership and paths

```
vanta/
  docs/spec.md, docs/superpowers/plans/, docs/report.md, docs/model-card.md
  .scratch/vanta/issues/            tickets
  crates/vanta-core/                Rust: model, trainer, CLI (owner: lead)
  data/corpus/                      train.txt, val.txt, MANIFEST.json (owner: data)
  data/triage/                      train.jsonl, test.jsonl, README.md (owner: data)
  cloud/                            Vercel project: api/, lib/, public/, data/ (owner: cloud)
  agent/                            Node CLI, scope guard, provider routes, tests (owner: agent)
  skills/                           SKILL.md packs used by the agent (owner: agent, evals by lead)
  bench/                            harness, tasks, results, published_benchmarks.md (owner: bench)
  artifacts/                        checkpoints, metrics, parity (written by trainer / lead)
  scripts/finish-line.sh            one command that checks the whole build
```

## VANTA-S1 architecture (pinned)

Config defaults: `vocab=256, d_model=192, layers=6, heads=6, d_ff=512, max_ctx=256, lm_seq=128` (2,170,566 params with the triage head).
Byte-level tokenizer (token id = byte value). Learned positional embeddings `[max_ctx][d]`.

Per layer, pre-norm residual blocks:
- `x = x + attn(rmsnorm(x, g1))` with causal multi-head self-attention, scale `1/sqrt(head_dim)`, `wo` output projection.
- `x = x + ffn(rmsnorm(x, g2))`, `ffn(x) = w2 * relu(w1*x + b1) + b2`.
Final RMSNorm `ln_f`. RMSNorm eps `1e-5`.

Heads:
- LM head tied to `tok_emb`: `logits = ln_f(x) @ tok_emb^T`.
- Classifier head: mean-pool `ln_f(x)` over real positions, then `cls_w * pooled + cls_b`. Labels in order:
  `["sqli","xss","cmdi","path_traversal","insecure_deserialization","safe"]`.

Linear layouts: `y[o] = sum_i x[i] * W[o*in + i] + b[o]` (row-major `[out][in]`).

### Checkpoint binary (little-endian)

- magic 8 bytes: `VANTA1\0\0`
- 6 x u32: vocab, d_model, layers, heads, d_ff, max_ctx
- u32 flags: bit 0 = has_cls
- f32 arrays in this order:
  - `tok_emb [vocab*d]`
  - `pos_emb [max_ctx*d]`
  - per layer: `ln1_g[d]`, `wq[d*d]`, `wk[d*d]`, `wv[d*d]`, `wo[d*d]`, `ln2_g[d]`, `w1[ff*d]`, `b1[ff]`, `w2[d*ff]`, `b2[d]`
  - `ln_f[d]`
  - if has_cls: `cls_w[6*d]`, `cls_b[6]`

### Init and training

- Init: normal(0, 0.02) for matrices and embeddings; 1.0 for norm gains; 0 for biases; residual output projections (`wo`, `w2`) scaled by `1/sqrt(2*layers)`.
- AdamW: lr 3e-3, betas (0.9, 0.95), eps 1e-8, weight decay 0.01 (applied only to embeddings and matrices, not norms or biases), global grad-norm clip 1.0, warmup 100 steps, cosine decay to 10% lr. Batch 16 sequences x `lm_seq=128` bytes. Default seed 1337. Production cloud run: 1500 steps, 4 threads.
- Classifier stage: init from LM checkpoint, add classifier head (small normal init; params total 2,170,566), train all params with lr 2e-3 for 20 epochs over `data/triage/train.jsonl`, batch 16, same AdamW/clip. Save combined checkpoint with `has_cls=1`.
- Metrics: LM val bits-per-byte `nll / (ln(2) * bytes)`; triage accuracy and macro-F1.

### CLI subcommands (`cargo run --release -p vanta-core -- <cmd>`)

- `train --corpus <train.txt> --val <val.txt> --out <ckpt.bin> [--steps N=1500] [--seed 1337] [--threads T] [--log-every K=50] [--metrics <metrics.json>]`
- `train-cls --model <lm.bin> --train <train.jsonl> --test <test.jsonl> --out <ckpt.bin> [--epochs 20] [--lr 0.002] [--seed 1337] [--metrics <metrics.json>]`
- `eval --model <ckpt.bin> --val <val.txt> [--seq 128]`
- `generate --model <ckpt.bin> --prompt <text> [--tokens 64] [--temperature 0.0] [--seed 1337]`
- `triage --model <ckpt.bin> --text <text>` or `--file <path>`
- `export-js --model <ckpt.bin> --out <weights.json>`
- `parity --model <ckpt.bin> --out <parity.json>`
- `model-info --model <ckpt.bin>`

### JS weights JSON (consumed by cloud/lib/model.js)

```
{ "model":"VANTA-S1", "config":{vocab,d_model,layers,heads,d_ff,max_ctx},
  "labels":[...], "has_cls":true, "dtype":"f32le",
  "tensors": { "tok_emb":"<base64 f32le>", ... , "cls_w":"...", "cls_b":"..." } }
```

`parity.json`: `{ "generate":[{"bytes":[...],"prompt":"...","greedy":[...],"next_logits"?:[...]}], "triage":[{"text":"...","probs":[...],"label":"..."}] }`. Every generate entry carries its UTF-8 prompt `bytes`; at least one prompt is longer than `max_ctx` (256) to pin the long-prompt truncation rule shared by Rust (`Model::generate`) and JS (`generate`): keep the most recent bytes while leaving room for the requested new tokens (`room = max(1, max_ctx - tokens)`), and never exceed `max_ctx` in context.

## VANTA Agent

Node >= 20, ESM, zero npm deps. Commands: `doctor`, `triage <file>`, `review <path>`, `code "<task>" --workspace <dir>`, `investigate "<task>" --workspace <dir>`, `re <file>`, `ask "<q>" [--uncensored]`, `generate`.

Providers (OpenAI-compatible, `lib/providers.mjs`):
- Base URL `VANTA_BASE_URL` default `https://nitrogen-cloud.vercel.app/v1`.
- Default reasoning model `deepseek/deepseek-v4:free` (env `VANTA_MODEL` override).
- `--uncensored` routes to `koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic` (AI Horde, slow; env `VANTA_UNCENSORED_MODEL` override).
- Own model API base `VANTA_API_URL` (Vercel URL) for `/api/triage` and `/api/generate`; falls back to a clear error when unset.

Scope guard (`lib/scope.mjs`): reads `.vanta/scope.json`:
`{ "authorized": true, "targets": ["<relative or absolute paths>"], "allow_write": true, "allow_network": false }`.
Every tool call checks scope; file tools are confined to targets; writes denied unless `allow_write` and always denied under `<workspace>/.vanta`; shell network commands denied unless `allow_network`; destructive patterns denied, including after stripping wrappers (`env`, `command`, `exec`, `nohup`, `time`, `nice`, `timeout`) and recursing into `sh`/`bash`/`zsh`/`dash -c` payloads; `find -delete/-exec` is blocked. `run_command` is a guarded blocklist, not an OS sandbox. Audit log JSONL at `<workspace>/.vanta/audit.log`.

Agent loop: ReAct (`thought` -> `action` -> `observation` -> ... -> `final`), default 4 steps for `review`, 12 for `code` and 6 for `investigate` (clamped 1..20), Reflexion line after failed command/test output, JSON action protocol; native tool-call syntax leaked into content (for example `<|tool_call:start|>`) and bare tool argument values are parsed as a normal action, with a protocol reminder after leaked markup. Empty or upstream guardrail replies are retried up to 2 times within the same step; repeated duplicate calls are finalized from the last result. `VANTA_FALLBACK_MODELS` lists fallback model ids: a model that returns 429 is put on a 60 s cooldown and skipped until it ends (`--fallback none` disables fallbacks for eval), and `VANTA_REQUEST_DELAY_MS` spaces calls to stay below free-route rate limits. Tools: `list_files`, `read_file` (returns numbered lines and text; `review` is restricted to `list_files` and `read_file`), `write_file`, `run_command` (timeout 30s, output capped 12KB), `search`, `triage_code` (2000-byte limit, same as `/api/triage`), `inspect_binary` (hash, size, magic, strings summary; read-only). Review responses use a findings JSON schema (CWE, file, line, evidence); if an answer lacks that findings JSON (prose, or a long JSON final), review mode sends one schema reminder before accepting a final answer. `investigate` is read-only (`list_files`, `search`, `read_file`, `inspect_binary`) and must put exact JSON answers in `final`; `code` compiles and runs the Rust test binary before finishing. Loads `skills/*/SKILL.md` bodies into the system prompt for the chosen command. Agent eval runs in GitHub Actions (`.github/workflows/eval-agent.yml`) and aborts before writing results on any 429/rate-limit reply. Model comparison: `bench/run_model_compare.mjs --models <ids> --base-url <url> [--api-key-env <NAME>]` runs the single-prompt baseline for each model, merges rows by model id + base URL into `bench/results/compare.json`, ranks scored rows (`ok`, or `partial` with the task-error count shown; clean runs rank ahead of partial ties) against the shipped VANTA Agent result and same-model no-tools baseline from `bench/results/agent.json` (the `isRankedModel` helper is shared with `scripts/build_bench.mjs`), and prints a markdown table; the site shows the ranked table, the unranked models and the frontier-key note; `--api-key-env` reads an optional bearer token from an environment variable (never logged) for baseline calls and passes it to the agent as `VANTA_API_KEY`. `.github/workflows/eval-compare.yml` runs it in Actions and commits `bench/results/compare.json`, `bench/results/compare.log` and the rebuilt `cloud/data/bench.json` (optional repository secret `FRONTIER_API_KEY` for paid endpoints; free routes may retain prompts, and the suite uses only public synthetic fixtures). Baseline calls start with larger completion budgets for reasoning models (6144 coding, 4096 review, 8192 structured) and double the budget up to 16384 when a reply is empty with `finish_reason=length`.

## VANTA Cloud (Vercel)

Project root `cloud/`. Zero-dependency Node functions:
- `GET /api/health` -> `{ok, service:"vanta-cloud", model:"VANTA-S1", has_weights, has_triage}`
- `GET /api/stats` -> metrics JSON (`cloud/data/metrics.json`)
- `POST /api/generate` `{prompt, tokens<=64, temperature<=1.2, seed}` -> `{text, tokens, latency_ms, model}`
- `POST /api/triage` `{code}` -> `{label, confidence, probs, model}`
- Both POST routes require `Content-Type: application/json` (else 415), bound bodies (16 KiB generate, 8 KiB triage, else 413) and validate input (400).
Static scorecard at `/` (public/index.html, style.css, app.js): brand, what VANTA is, live demo, model card, benchmark numbers, published comparisons, limits. Read real numbers from `/api/stats` and `cloud/data/bench.json`. No invented claims. `cloud/test/app.test.mjs` runs `cloud/public/app.js` in a Node `vm` with a stub DOM and checks the benchmark tables, comparison rows, and the unranked/paid-key note under the comparison table.

## Benchmarks and claims

- `bench/results/lm.json`: held-out bpb, unigram bpb baseline, tokens, params, cloud/local train time.
- `bench/results/triage.json`: VANTA-S1 classifier vs frontier-route prompt vs majority baseline on `data/triage/test.jsonl` (same 60 items).
- `bench/results/agent.json`: baseline single-shot vs VANTA agent on the 13-task four-area suite (5 Rust TDD coding, 4 seeded security review, 2 static reverse engineering, 2 authorized data-breach incident dumps).
- `bench/results/compare.json`: same no-tools baseline for other models on one OpenAI-compatible endpoint, merged by model id + base URL, with the shipped VANTA Agent row and same-model baseline row; rows with status `ok` or `partial` are ranked, others are listed as unranked.
- `bench/published_benchmarks.md`: current public numbers for released models only, each with source URL and access date. Unreleased models: "no public data".
- No invented numbers. Estimates only if clearly labeled and never presented as measurements.

## Finish line

`bash vanta/scripts/finish-line.sh` exits 0:
1. `cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` in `vanta/crates`.
2. Checkpoint exists; `bench/results/lm.json`, `triage.json`, `agent.json` exist and parse.
3. `node --test cloud/test/*.test.mjs` and `node --test agent/test/*.test.mjs` pass; JS/Rust parity passes.
4. Local cloud server starts and `/api/health`, `/api/triage`, `/api/generate` answer.
5. Deployed Vercel URL answers `/api/health` and `/` with HTTP 200 (checked when URL file exists).
6. README, model card, report exist and contain the limits statement.
