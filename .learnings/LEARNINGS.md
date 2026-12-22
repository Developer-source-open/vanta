# VANTA learnings log

Entries captured while building and testing VANTA on 2026-12-22 (self-improvement skill).

## LRN-001: Agent scope targets must be visible to the model

- **Symptom:** VANTA agent scored 0/8 in the first benchmark runs; transcripts showed `list_files` on the workspace path rejected as "path is outside authorized targets".
- **Root cause:** Review workspaces set scope `targets: ["code"]` while the system prompt only named the workspace path. Agents assumed the workspace root was in scope; `list_files` and `search` defaulted to `"."`.
- **Fix:** `buildSystemPrompt` now prints the authorized scope targets relative to the workspace. `list_files`/`search` default to the first target when `"."` is out of scope. Verified: `review-01` and `coding-01` now pass with `upstage/solar-mini-4-5-free`.
- **Rule:** Any guard that restricts paths must tell the actor which paths are allowed, not only which are denied.

## LRN-002: Shared free LLM routes are flaky in three distinct ways

- **Symptom:** Agent runs failed with (a) HTTP 503 "GrexLabs: All LLM providers are unavailable", (b) HTTP 429 "Kilo Gateway: Sign up for free..." / OVHcloud rate limit, and (c) HTTP 200 with text "Unable to answer question due to internal guardrails".
- **Fix:** `callModel()` retries empty/guardrail replies and thrown provider errors up to 2 times within the same step (3 total attempts). Benchmarks record the requested and responded model; refusals/errors count as failures.
- **Rule:** On free aggregator routes, treat model availability as time-varying. Pin and record the model that actually answered, and never overwrite a measured result with a cherry-picked rerun.

## LRN-003: JS and Rust must share the long-prompt truncation rule

- **Symptom:** Code review found Rust kept the last `max_ctx` prompt bytes and slid the window while generating, whereas JS reserved room for new tokens and stopped at `max_ctx`.
- **Fix:** Rust `Model::generate` now uses `room = max(1, max_ctx - tokens)`, keeps the most recent bytes and stops when context reaches `max_ctx`. `parity.json` entries carry `bytes`, and a 272-byte prompt (> 192) is pinned in the parity test (max logit diff 3.32e-6).

## LRN-004: Vercel bundles Python-free Node functions with `includeFiles`

- `cloud/vercel.json` sets `functions: { "api/*.js": { "includeFiles": "data/**" } }`. After the cloud-trained commit (weights.json 2.08 MB), `/api/health` reported `has_weights: true` and `has_triage: true`, and `/api/triage` returned a real `sqli` prediction at 0.9995 confidence. No runtime fetch fallback was needed.

## LRN-005: Guarded shell is not a sandbox, but must survive trivial wrappers

- Independent review bypassed the scope blocklist with `bash -c "rm -rf /"`, `command rm`, `env`, `nohup` and `find / -delete`. The guard now strips wrapper commands and env assignments, recurses into `sh`/`bash`/`zsh`/`dash -c` payloads, blocks `find -delete/-exec`, and denies writes to `.vanta` control files (also in `checkWrite`). Tests cover each bypass. Prompt wording now says the guard is a blocklist, not an OS sandbox.

## LRN-006: Skill evals need explicit assertions to be checkable

- Added `skills/*/evals/evals.json` (7 cases, 3 skills) with expected outputs and 2-4 assertions each, plus `skills/validate.mjs` validating frontmatter, description length, body size and eval schema. Validator output: `{"skills":3,"eval_files":3,"eval_cases":7,"errors":0}`.

## LRN-007: Repository knowledge graph highlights real seams

- `graphify update vanta` built `graphify-out/graph.json` (891 nodes, 1,734 edges, 66 communities). Top god nodes: `Model` (30 edges), `dispatch()` (18), `Config` (17), `train_lm()` (17), `Args` (16), `train_classifier()` (16), `loadWeights()` (15), `cmd_train()` (14), `cmd_train_cls()` (14), `sendJson()` (13) - matching the Rust core, MCP dispatch and cloud HTTP seam.

## LRN-009: headroom-ai was evaluated, not added to the product

- `uv run --with headroom-ai` installed 0.42.0 and `compress(messages, query=...)` ran on a 34,800-char simulated tool log with an embedded error line. Result: `CompressResult`, chars 34,800 -> 34,800 (ratio 1.0) on that repetitive sample, error line preserved; ONNX detection fell back to pure Python. Not adopted because VANTA's tool outputs are already size-capped (12 KB) and no token reduction was measured here.

## LRN-010: route selection was an arena of parallel candidates

- Five candidate reasoning models were probed on the same agent tasks (`deepseek-r2:free`, `deepseek-v4:free`, `kimi-k4:free`, `Qwen3.6-27B`, `DeepSeek-V4.1-Flash-1017`, `upstage/solar-mini-4-5-free`). OVHcloud-backed candidates hit immediate 429; GrexLabs free candidates hit 503 or guardrail refusals; DeepSeek-v4 was slow (~108 s/task). `upstage/solar-mini-4-5-free` was the reliable base, and retry-on-refusal/503 behavior from the losing candidates was grafted into the agent loop.

## LRN-011: Platform body parsing changes the HTTP error contract

- A copied triage curl in the README used `\x27` (not a valid JSON escape). Locally it returned 400; on Vercel malformed JSON returned 500 because the runtime had already consumed the request stream and `readJsonBody` fell through to an unexpected error. Only generic `SyntaxError` mapping was too broad (it turned a corrupt metrics file into 400), so `handleError` now maps only body-parser errors (`type: entity.parse.failed` or status 400), `readJsonBody` handles consumed streams and throwing getters, and `finish-line.sh` checks malformed JSON returns 400 locally and live.
- Also from the final audit: MCP triage now enforces the documented 2000-byte limit (test at 2000 and 2001), unigram baseline is fit on `train.txt` (5.1818, not self-fit on val at 5.1711), and provenance wording matches `data/triage/README.md` (740 template-generated train, 60 hand-written test).

## LRN-008: REA static JS analysis works on the static scorecard

- `npx -y rea-agents@latest analyze-javascript-application cloud/public --semantic-analysis structure-only --format json --detail summary --evidence_output /tmp/vanta-rea-evidence.json` exited 0 and produced an immutable application Evidence JSON (35,505 bytes) for the scorecard app. Note: `--token-limit` is rejected with `--format json` (UNSUPPORTED_OUTPUT_COMBINATION); use `--detail summary --evidence_output` instead.
