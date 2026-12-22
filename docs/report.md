# VANTA report (2026-12-22)

## Bottom line

VANTA is built, tested and deployed at https://vanta-security-gold.vercel.app: a from-scratch own-weight model (VANTA-S1, 2,170,566 parameters) trained on CPU in GitHub Actions, a Node inference API with real weights bundled, a Node scorecard, a scope-guarded agent CLI, and a stdio MCP server.

It is **not** a frontier model and **not** "top 1". Nothing measured here beats released frontier systems, and unreleased models have no public numbers to compare against.

## What was measured

| Area | Result | Source |
| --- | --- | --- |
| LM held-out compression | **2.4800 bpb** (2.479993; train loss 1.6347, final loss 1.4396; add-1 unigram fit on train.txt 5.1818, uniform 8.0; 328,989 val bytes, 326,400 scored by the trainer loop; 0.8% split difference noted in the model card; run 51043732370, 1500 steps, 3,072,000 tokens, 3086.8 s) | `bench/results/lm.json` |
| Triage, own weights, live Vercel | **0.8500 accuracy / 0.8510 macro-F1** (51/60; live rerun in GitHub Actions run 51076007262) | `bench/results/triage.json` |
| Triage, routed prompt | 1.0000 / 1.0000 (60/60; `upstage/solar-mini-4-5-free` on the direct Kilo Gateway) | `bench/results/triage.json` |
| Triage, majority baseline | 0.1667 / 0.0476 | `bench/results/triage.json` |
| Agent suite, baseline single prompt | 8/8 (1.0; coding 4/4, review 4/4) | `bench/results/agent.json` |
| Agent suite, VANTA agent | 8/8 (1.0; coding 4/4, review 4/4) | `bench/results/agent.json` |
| JS/Rust parity | 5 prompts + 6 triage vectors, max logit diff 8.12e-6, max prob diff 4.14e-7, greedy identical | `cloud/test/parity.test.mjs` |

Triage notes: the live rerun against the deployed 2.17M-parameter weights (own accuracy 0.8500, macro-F1 0.8510, zero errors) matches the training run's confusion matrix. Per-class recall: `sqli` 1.00, `cmdi` 1.00, `safe` 0.90, `xss` 0.80, `insecure_deserialization` 0.80, `path_traversal` 0.60. It misses 4 of 10 `path_traversal` items (3 `safe`, 1 `sqli`), 2 `xss` (1 `cmdi`, 1 `safe`), 2 `insecure_deserialization` (both `safe`) and 1 `safe` (predicted `insecure_deserialization`). Training data is template-generated (740 items); the test set is hand-written (60 items) and scores reflect surface patterns, not security reasoning.

Agent suite notes: both modes used `upstage/solar-mini-4-5-free` through the direct Kilo Gateway endpoint (`https://ai-gateway.kilo.ai/api/v1`) with `--fallback none` (GitHub Actions run [51046089372](https://github.com/Developer-source-open/vanta/actions/runs/51046089372), workflow `eval-agent.yml`); the runner aborts before writing results on any 429. Earlier review-03/04 failures were upstream 429 rate limits on the shared Nitrogen Cloud route; direct Kilo removed those. Coding-01 now exits with a final answer, and coding-02 passes after fixing a faulty hidden test: `hidden_tests.rs` asserted `parse_duration("1m30m") == Some(5400)`, but `task.md` says unit groups are summed, so 1m + 30m = 31m = 1860 seconds. Both baseline and agent already returned 1860; correcting the expectation made the baseline 8/8 as well. The agent therefore **matches** the single-prompt baseline at 8/8 on the corrected suite; the earlier 7/8 baseline was an artifact of the bad assertion, and no win over the baseline is claimed.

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
- **VANTA Agent**: zero-dependency Node CLI. Scope file with targets, allow_write, allow_network; symlink-safe path confinement; `.vanta` control files never writable; shell blocklist with wrapper stripping, inline shell recursion and `find` action blocks; audit JSONL; ReAct loop with JSON protocol, Reflexion lines, retry on empty/guardrail replies and transient provider errors, native markup and bare-argument parsing, protocol reminder, duplicate-call finalization, review-only `list_files`/`read_file` tools with numbered lines, review findings JSON schema, 4-step review and 6-step code defaults; triage limit 2000 bytes; scope targets shown in system prompt and default list/search target falls back to the first scope target.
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

## Verification

- Rust: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --offline -- -D warnings`, 22 tests pass.
- JS: `node --test cloud/test/*.test.mjs agent/test/*.test.mjs bench/test/*.test.mjs mcp/test/*.test.mjs` -> 91 tests pass, including the real JS/Rust parity test (`[parity] ok: prompts=5 triage=6 max_logit_diff=8.12e-6 max_prob_diff=4.14e-7`).
- MCP evals: `node mcp/evals/verify.mjs` -> 10/10.
- Eval runs: agent eval [51046089372](https://github.com/Developer-source-open/vanta/actions/runs/51046089372) (`eval-agent.yml`); triage rerun [51076007262](https://github.com/Developer-source-open/vanta/actions/runs/51076007262) (`eval-triage.yml`).
- Live: https://vanta-security-gold.vercel.app answers `/`, `/api/health`, `/api/triage`, `/api/generate`, `/api/stats` (`params: 2170566`), `/api/bench`.
- One command: `bash scripts/finish-line.sh`.

## Limits

- VANTA-S1 is tiny and weak (2.17M parameters, CPU-trained); it cannot compete with frontier models and the report does not claim otherwise.
- Triage training data is template-generated and the 60-item test set is hand-written; scores are not evidence of real-world security skill.
- Agent suite is 8 self-written tasks with a heuristic review grader; free-route rate limits and refusals add variance.
- `run_command` blocklist is not a sandbox.
- The hosted reasoning route is third-party and can change or disappear; third-party model weights are not part of VANTA.
