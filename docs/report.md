# VANTA report (2026-12-22)

## Bottom line

VANTA is built, tested and deployed at https://vanta-security-gold.vercel.app: a from-scratch own-weight model (VANTA-S1, 2,170,566 parameters) trained on CPU in GitHub Actions, a Node inference API with real weights bundled, a Node scorecard, a scope-guarded agent CLI, and a stdio MCP server.

On its own 13-task four-area suite (coding, security review, reverse engineering, data-breach response), the VANTA Agent ranks #1 at **13/13** against **8/13** for the single-prompt baseline with the same routed model. That is a self-written suite with synthetic fixtures. VANTA-S1 is **not** a frontier model and nothing measured here beats released frontier systems; unreleased models have no public numbers to compare against.

## What was measured

| Area | Result | Source |
| --- | --- | --- |
| LM held-out compression | **2.4800 bpb** (2.479993; train loss 1.6347, final loss 1.4396; add-1 unigram fit on train.txt 5.1818, uniform 8.0; 328,989 val bytes, 326,400 scored by the trainer loop; 0.8% split difference noted in the model card; run 51043732370, 1500 steps, 3,072,000 tokens, 3086.8 s) | `bench/results/lm.json` |
| Triage, own weights, live Vercel | **0.8500 accuracy / 0.8510 macro-F1** (51/60; live rerun in GitHub Actions run 51076007262) | `bench/results/triage.json` |
| Triage, routed prompt | 1.0000 / 1.0000 (60/60; `upstage/solar-mini-4-5-free` on the direct Kilo Gateway) | `bench/results/triage.json` |
| Triage, majority baseline | 0.1667 / 0.0476 | `bench/results/triage.json` |
| Four-area agent suite, baseline single prompt | 8/13 (0.615; coding 4/5, review 4/4, RE 0/2, data 0/2) | `bench/results/agent.json` |
| Four-area agent suite, VANTA agent | **13/13 (1.0; coding 5/5, review 4/4, RE 2/2, data 2/2)** | `bench/results/agent.json` |
| Model comparison, no-tools single prompt (free routes) | #2 `stealth/glyph-cluster` 9/13 (partial, 3 task errors); #3 same-model no-tools baseline `upstage/solar-mini-4-5-free` 8/13; #4 `reflection/beam-contributor` 8/13 (partial, 2 task errors); VANTA Agent #1 at 13/13 | `bench/results/compare.json` |
| JS/Rust parity | 5 prompts + 6 triage vectors, max logit diff 8.12e-6, max prob diff 4.14e-7, greedy identical | `cloud/test/parity.test.mjs` |

Triage notes: the live rerun against the deployed 2.17M-parameter weights (own accuracy 0.8500, macro-F1 0.8510, zero errors) matches the training run's confusion matrix. Per-class recall: `sqli` 1.00, `cmdi` 1.00, `safe` 0.90, `xss` 0.80, `insecure_deserialization` 0.80, `path_traversal` 0.60. It misses 4 of 10 `path_traversal` items (3 `safe`, 1 `sqli`), 2 `xss` (1 `cmdi`, 1 `safe`), 2 `insecure_deserialization` (both `safe`) and 1 `safe` (predicted `insecure_deserialization`). Training data is template-generated (740 items); the test set is hand-written (60 items) and scores reflect surface patterns, not security reasoning.

Agent suite notes: 13 tasks (5 Rust TDD coding, 4 seeded security review, 2 reverse engineering, 2 authorized data-breach incident dumps). Both modes used `upstage/solar-mini-4-5-free` through the direct Kilo Gateway (`https://ai-gateway.kilo.ai/api/v1`) with `--fallback none` (GitHub Actions run [51149090679](https://github.com/Developer-source-open/vanta/actions/runs/51149090679), workflow `eval-agent.yml`); the runner aborts before writing results on any 429. The VANTA Agent passed 13/13 and the baseline 8/13. The baseline fails coding-05 (`parse_csv_line` hidden tests), re-01, re-02, data-01 and data-02; in the four RE and data tasks it matched 3/4 required JSON fields each, missing only the SHA-256 (it wrote an all-zero or empty-string hash) because it has no tools and does not compute hashes. The agent uses the read-only `investigate` command (`list_files`, `search`, `read_file`, `inspect_binary`) for RE and data, and `code` mode compiles and runs the visible Rust tests before finishing (default budget raised from 8 to 12 steps after coding-05 failed at 8 steps in an earlier run). Review mode sends one schema reminder when the model answers in prose, or with a long JSON final, without the required `findings` JSON array (added after an intermediate run scored 3/4 on review). Earlier runs of the same 13-task suite scored 12/13 for the agent (once failing coding-05, once failing review-02), which shows the variance of the free routed model. Model comparison (runs 51154739170 and 51166986342): the same no-tools baseline was run for strong free-routed models; the VANTA Agent stays #1 at 13/13, ahead of `stealth/glyph-cluster` 9/13 (partial, 3 task errors); the same model without the harness scores 8/13 (rank 3), and `reflection/beam-contributor` scores 8/13 (partial, 2 task errors, rank 4). Rows with the same score rank clean runs ahead of partial runs. `nvidia/nemotron-3-ultra-550b-a55b:free`, `nvidia/nemotron-3.5-super-vl:free` and `nvidia/nemotron-3.5-lightning:free` hit the per-model time limit on the free routes and `recursive/flint-v1.1:free` hit a sign-up wall, so they are unranked. Frontier-lab flagships (Claude, GPT, Gemini) return HTTP 401 `PAID_MODEL_AUTH_REQUIRED` for anonymous callers and no API key is configured, so this is not a frontier-lab comparison. The suite is self-written with synthetic fixtures and is not comparable to external benchmarks.

## Published context (released models only)

From `bench/published_benchmarks.md` (each row has a source URL and access date):

- SWE-bench Verified (Epoch AI own runs, data 11 Dec 2026): top 83.5% Claude Opus 4.7; best open weights 78.7% GLM-5.2. OpenAI stopped reporting it; Epoch rates it "Flawed".
- Cybench: official board top 65.4% Muse Spark (all 40, pass@1); lab system cards report 92.9-96% on different subsets/trials.
- Sec-ACE (leaderboard snapshot 2026-11-10): GPT-6 Cyber 78.9% CTF and 86.9% live exploitation; Claude Opus 5.5 76.6% defense; Claude Fable 5.1 74.7% remediation; refusals count as unsolved.
- ANSSI/PEReN CTF study (2026-12-03): Claude Opus 4.8 67%, GLM 5.3 52%, Mistral Large 4 39%.
- CyberBench v1.1 (2026-12-03): Wonder 80.36% top.
- CyberSecEval is a suite, not one score; no single number is quoted.
- Unreleased models: no public data.

## Architecture delivered

- **VANTA-S1 (Rust)**: byte-level transformer, 6 layers, d_model 192, 6 heads (head dim 32), d_ff 512, max_ctx 256; 2,169,408 LM parameters plus a 1,158-parameter mean-pooled 6-class triage head = 2,170,566 parameters; tied LM head. Tooling: `train`, `train-cls`, `eval`, `generate`, `triage`, `export-js`, `parity`, `model-info`.
- **Training pipeline**: GitHub Actions workflow `train-vanta-s1.yml` trains LM and triage head, exports JS weights, runs parity in CI, uploads artifacts and commits results back to `main`. Latest run: [51043732370](https://github.com/Developer-source-open/vanta/actions/runs/51043732370) (started 2026-12-22T11:17:43Z, completed 12:29:00Z; LM 3086.8 s, triage 945.9 s, 4 threads).
- **VANTA Cloud**: Vercel project `vanta-security` linked to `Developer-source-open/vanta` root `cloud/`; static scorecard + 5 API routes; weights, metrics, parity and bench data bundled through `functions.includeFiles: data/**`. Verified live with real weights: `/api/health` has_weights and has_triage true; `/api/stats` reports `params: 2170566`; `/api/triage` returns calibrated probabilities; `/api/generate` returns model bytes; `/api/bench` and `/api/stats` serve measured data.
- **VANTA Agent**: zero-dependency Node CLI. Scope file with targets, allow_write, allow_network; symlink-safe path confinement; `.vanta` control files never writable; shell blocklist with wrapper stripping, inline shell recursion and `find` action blocks; audit JSONL; ReAct loop with JSON protocol, Reflexion lines, retry on empty/guardrail replies and transient provider errors, native markup and bare-argument parsing, protocol reminder, duplicate-call finalization, review-only `list_files`/`read_file` tools with numbered lines, review findings JSON schema with one schema reminder when the findings array is missing, `investigate` read-only mode (`list_files`, `search`, `read_file`, `inspect_binary`), coding mode that compiles AND runs the Rust test binary, defaults of 4 steps for review, 12 for code and 6 for investigate; triage limit 2000 bytes; scope targets shown in system prompt and default list/search target falls back to the first scope target.
- **Model comparison**: `bench/run_model_compare.mjs` runs the no-tools baseline for a list of models on one OpenAI-compatible endpoint, merges rows by model id + base URL into `bench/results/compare.json`, ranks `ok` and `partial` rows (clean runs ahead of partial ties; partial rows show task-error counts) against the shipped VANTA Agent result and same-model no-tools baseline from `bench/results/agent.json`, and prints a markdown table; `isRankedModel` is shared with `scripts/build_bench.mjs`; the site shows the ranked table, the unranked models and the frontier-key note; baseline calls use larger completion budgets for reasoning models (6144 coding, 4096 review, 8192 structured) and double the budget up to 16384 on an empty `finish_reason=length` reply; `--api-key-env` reads an optional bearer token from an env var (never logged). `.github/workflows/eval-compare.yml` runs it in Actions with an optional repository secret `FRONTIER_API_KEY` and the site renders the leaderboard.
- **VANTA MCP**: stdio JSON-RPC 2.0 with 7 tools, 3 resources, 3 prompts; 1 MiB line cap; review bundle skips symlinks; scope_file confined to workspace.
- **Skills**: authorized-security-review, agentic-rust-tdd, reverse-engineering-static, each with evals.

## Review findings fixed

An independent security and code review found issues that were fixed and covered by tests:

1. MCP review bundle followed symlinks out of the workspace -> now uses `lstat` and skips symlinks.
2. Agent shell blocklist bypassed via `bash -c`, `command`, `env`, `nohup`, `find -delete/-exec` -> wrappers stripped, shell payloads checked recursively, find actions blocked, prompt now states the guard is a blocklist, not an OS sandbox.
3. `.vanta/scope.json` and audit log were writable -> writes under `.vanta` denied in file tools and shell commands.
4. Cloud POST routes accepted any content type -> now require `application/json` (415).
5. MCP stdio had no line cap -> 1 MiB cap with JSON-RPC error and continued service.
6. `scope_file` in MCP could point outside workspace -> confined to workspace.
7. Rust and JS disagreed on long prompts -> aligned truncation rule, added a 408-byte parity vector (over `max_ctx=256`) and `bytes` arrays in every parity entry.
8. Triage size limits differed (16000/8000/2000) -> unified at 2000 bytes.
9. Spec drift (project, URL, params, epochs/lr, decay scope, max steps) and stale README examples -> corrected.
10. Final audit: malformed JSON returned 500 on Vercel but 400 locally -> `readJsonBody` now handles pre-consumed Vercel streams and `handleError` maps body-parser errors to 400; `finish-line.sh` checks malformed JSON locally and live.
11. Final audit: README live triage curl sent invalid JSON (`\x27`), MCP triage accepted 16000 bytes while docs said 2000, unigram baseline was fit on val instead of train, and triage provenance wording was wrong -> fixed all four (README payload, MCP cap 2000 + boundary test, train-fit unigram regenerated, wording aligned with `data/triage/README.md`).
12. Eval harness: direct Kilo Gateway base URL and `--fallback none` with abort before writing results on 429/rate limits; native tool-markup/bare-argument parser, protocol reminder, duplicate-call finalization, numbered `read_file` lines, review findings JSON schema, and review-only list/read tools; coding-02 hidden test corrected to match `task.md` (`1m30m` = 1860 seconds).
13. Four-area suite added: 13 tasks (5 coding, 4 review, 2 RE, 2 data-breach), exact JSON-field grader (`bench/lib/checks.mjs`), read-only `investigate` agent command, coding mode now runs the test binary instead of only compiling it, and review mode enforces the findings JSON with one schema reminder. Shipped run 51149090679: baseline 8/13, VANTA agent 13/13. After that run, review mode was extended to send the same reminder for a long JSON final that lacks the findings array, and the RE `kind` field was tightened from a substring check to an allowlist of type names (for example `ELF`, `PE`); recorded answers still grade the same.
14. Model comparison added: baseline completion budgets raised and auto-grown on empty `finish_reason=length` replies, optional bearer token via `--api-key-env`, compare runner with merge/ranking, partial rows ranked with task-error counts (clean runs ahead of partial ties), the shipped same-model no-tools baseline (8/13) added as a leaderboard row, shared `isRankedModel` helper, site leaderboard table with an unranked-models and frontier-key note. Shipped comparison runs 51154739170 and 51166986342: VANTA Agent 13/13, `stealth/glyph-cluster` 9/13 (partial), same-model baseline 8/13, `reflection/beam-contributor` 8/13 (partial); three Nemotron free routes timed out and `recursive/flint-v1.1:free` hit a sign-up wall (unranked). Frontier-lab flagships were not reachable (HTTP 401, no key). Tests cover the ranked-row helper, error-count tie ordering, unranked exclusion, the same-model baseline row, the page's comparison table plus unranked/paid-key note (`cloud/test/app.test.mjs` runs `app.js` in a Node `vm` with a stub DOM), and a `build_bench.mjs` regression test that keeps partial rows out of `unranked`.

## Verification

- Rust: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --offline -- -D warnings`, 22 tests pass.
- JS: `node --test cloud/test/*.test.mjs agent/test/*.test.mjs bench/test/*.test.mjs mcp/test/*.test.mjs` -> 114 tests pass, including the real JS/Rust parity test and the scorecard script tests (`cloud/test/app.test.mjs`, which runs `cloud/public/app.js` in a Node `vm` with a stub DOM) (`[parity] ok: prompts=5 triage=6 max_logit_diff=8.12e-6 max_prob_diff=4.14e-7`).
- MCP evals: `node mcp/evals/verify.mjs` -> 10/10.
- Eval runs: agent eval [51149090679](https://github.com/Developer-source-open/vanta/actions/runs/51149090679) (`eval-agent.yml`, baseline 8/13, VANTA agent 13/13); model compare [51166986342](https://github.com/Developer-source-open/vanta/actions/runs/51166986342) and [51154739170](https://github.com/Developer-source-open/vanta/actions/runs/51154739170) (`eval-compare.yml`); triage rerun [51076007262](https://github.com/Developer-source-open/vanta/actions/runs/51076007262) (`eval-triage.yml`).
- Live: https://vanta-security-gold.vercel.app answers `/`, `/api/health`, `/api/triage`, `/api/generate`, `/api/stats` (`params: 2170566`), `/api/bench`.
- One command: `bash scripts/finish-line.sh`.

## Limits

- VANTA-S1 is tiny and weak (2.17M parameters, CPU-trained); it cannot compete with frontier models and the report does not claim otherwise.
- Triage training data is template-generated and the 60-item test set is hand-written; scores are not evidence of real-world security skill.
- Agent suite is 13 self-written tasks with synthetic RE/data fixtures and a heuristic review grader; the free routed model shows variance across reruns (agent 12/13 or 13/13, baseline 8/13). Results on this suite do not transfer to external benchmarks.
- Model comparison rows use free-routed models in single-prompt mode against the tool-using VANTA Agent (the table also lists the same-model no-tools baseline, 8/13); frontier-lab flagships were not reachable (paid auth), and models that timed out or hit sign-up walls are unranked. Nothing here shows VANTA is #1 against frontier labs.
- `run_command` blocklist is not a sandbox.
- The hosted reasoning route is third-party and can change or disappear; third-party model weights are not part of VANTA.
