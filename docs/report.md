# VANTA report (2026-12-22)

## Bottom line

VANTA is built, tested and deployed at https://vanta-security-gold.vercel.app: a from-scratch own-weight model (VANTA-S1, 389,926 parameters) trained on CPU in GitHub Actions, a Node inference API with real weights bundled, a Node scorecard, a scope-guarded agent CLI, and a stdio MCP server.

It is **not** a frontier model and **not** "top 1". Nothing measured here beats released frontier systems, and unreleased models have no public numbers to compare against.

## What was measured

| Area | Result | Source |
| --- | --- | --- |
| LM held-out compression | **2.7939 bpb** (add-1 unigram fit on train.txt 5.1818, uniform 8.0; 328,989 val bytes; 0.8% trainer split difference noted in model card) | `bench/results/lm.json` |
| Triage, own weights, live Vercel | **0.9500 accuracy / 0.9475 macro-F1** (57/60) | `bench/results/triage.json` |
| Triage, routed prompt | 0.9833 / 0.9833 (`upstage/solar-mini-4-5-free`) | `bench/results/triage.json` |
| Triage, majority baseline | 0.1667 / 0.0476 | `bench/results/triage.json` |
| Agent suite, baseline single prompt | 7/8 (0.875; coding 3/4, review 4/4) | `bench/results/agent.json` |
| Agent suite, VANTA agent | 4/8 (0.5; coding 2/4, review 2/4) | `bench/results/agent.json` |
| JS/Rust parity | 5 prompts + 6 triage vectors, max logit diff 3.32e-6, max prob diff 4.65e-7, greedy identical | `cloud/test/parity.test.mjs` |

Agent suite notes: both modes used `upstage/solar-mini-4-5-free`. The agent lost two review tasks to upstream 429 rate limits ("Kilo Gateway: sign up for free") after two retries each, one coding task had passing tests but ended without a final answer (exit 1), and one coding task left a failing test. The agent therefore trails the single-prompt baseline on this 8-task suite. Earlier runs with `deepseek/deepseek-r2:free` returned upstream guardrail refusals and 503s in agent mode; that failure mode is real for the shared free route and is counted as failure.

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

- **VANTA-S1 (Rust)**: byte-level transformer, 4 layers, d_model 96, 4 heads, d_ff 256, max_ctx 192; tied LM head; mean-pooled 6-class triage head. Tooling: `train`, `train-cls`, `eval`, `generate`, `triage`, `export-js`, `parity`, `model-info`.
- **Training pipeline**: GitHub Actions workflow `train-vanta-s1.yml` trains LM and triage head, exports JS weights, runs parity in CI, uploads artifacts and commits results back to `main`.
- **VANTA Cloud**: Vercel project `vanta-security` linked to `Developer-source-open/vanta` root `cloud/`; static scorecard + 5 API routes; weights, metrics, parity and bench data bundled through `functions.includeFiles: data/**`. Verified live with real weights: `/api/health` has_weights and has_triage true; `/api/triage` returns calibrated probabilities; `/api/generate` returns model bytes; `/api/bench` and `/api/stats` serve measured data.
- **VANTA Agent**: zero-dependency Node CLI. Scope file with targets, allow_write, allow_network; symlink-safe path confinement; `.vanta` control files never writable; shell blocklist with wrapper stripping, inline shell recursion and `find` action blocks; audit JSONL; ReAct loop with JSON protocol, Reflexion lines, retry on empty/guardrail replies and transient provider errors, 10-step default for review/code; triage limit 2000 bytes; scope targets shown in system prompt and default list/search target falls back to the first scope target (this fixed the review-task path failures found during eval).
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
7. Rust and JS disagreed on long prompts -> aligned truncation rule, added a 272-byte parity vector and `bytes` arrays in every parity entry.
8. Triage size limits differed (16000/8000/2000) -> unified at 2000 bytes.
9. Spec drift (project, URL, params, epochs/lr, decay scope, max steps) and stale README examples -> corrected.
10. Final audit: malformed JSON returned 500 on Vercel but 400 locally -> `readJsonBody` now handles pre-consumed Vercel streams and `handleError` maps body-parser errors to 400; `finish-line.sh` checks malformed JSON locally and live.
11. Final audit: README live triage curl sent invalid JSON (`\x27`), MCP triage accepted 16000 bytes while docs said 2000, unigram baseline was fit on val instead of train, and triage provenance wording was wrong -> fixed all four (README payload, MCP cap 2000 + boundary test, train-fit unigram regenerated, wording aligned with `data/triage/README.md`).

## Verification

- Rust: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, 22 tests pass.
- JS: cloud 26 (25 + real parity), agent 37, bench 9, MCP 11 tests pass.
- Live: https://vanta-security-gold.vercel.app answers `/`, `/api/health`, `/api/triage`, `/api/generate`, `/api/stats`, `/api/bench`.
- One command: `bash scripts/finish-line.sh`.

## Limits

- VANTA-S1 is tiny and weak; the report does not claim otherwise.
- Triage training data is template-generated and the 60-item test set is hand-written; scores are not evidence of real-world security skill.
- Agent suite is 8 self-written tasks with a heuristic review grader; free-route rate limits and refusals add variance.
- `run_command` blocklist is not a sandbox.
- The hosted reasoning route is third-party and can change or disappear; third-party model weights are not part of VANTA.
