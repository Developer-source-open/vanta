# VANTA benchmark report

All VANTA numbers below are measured from `bench/results/*.json`; none are estimated. Full synthesis and limits: `docs/report.md`.

## What VANTA is

- **VANTA-S1**: from-scratch byte-level transformer, 2,170,566 parameters (2,169,408 LM + 1,158 triage head) with a 6-class triage head, trained in Rust on a CPU (GitHub Actions). 6 layers, d_model 192, 6 heads, d_ff 512, max_ctx 256. Uncensored by construction: no refusal fine-tune and no output filter. It cannot compete with frontier models.
- **VANTA Agent**: scope-guarded Node CLI for authorized security review, static reverse engineering and Rust coding; routes reasoning to a hosted model and uses VANTA-S1 for triage.
- **VANTA Cloud**: Vercel project `vanta-security` serving VANTA-S1 inference (real weights) and the scorecard at https://vanta-security-gold.vercel.app.

## Measured results

### 1. VANTA-S1 language model (held-out bits per byte)

Source: `bench/results/lm.json` (from `artifacts/metrics.json`, GitHub Actions run 51043732370, 1500 steps, 3,072,000 tokens, 4 threads, 3086.8 s / 51.4 min).

| Metric | Value |
| --- | --- |
| Validation bytes (dataset) | 328,989 |
| Bytes scored by trainer | 326,400 |
| Train loss / final loss | 1.6347 / 1.4396 |
| Uniform baseline (8.0 bpb) | 8.0000 |
| Add-1 unigram baseline (fit on train.txt, scored on val.txt) | 5.1818 |
| VANTA-S1 val bpb | **2.4800** (2.479993) |

### 2. Triage classification (60 held-out items, 10 per class, live `/api/triage`)

Source: `bench/results/triage.json`, rerun against the deployed 2.17M-parameter weights with `upstage/solar-mini-4-5-free` on `https://ai-gateway.kilo.ai/api/v1` (`--fallback upstage/solar-mini-4-5-free --delay-ms 1500`).

| Model | Accuracy | Macro-F1 | Predicted on |
| --- | --- | --- | --- |
| Majority label (`safe`) | 0.1667 | 0.0476 | train majority |
| Routed model prompt (`upstage/solar-mini-4-5-free`) | 1.0000 | 1.0000 | direct Kilo Gateway |
| VANTA-S1 own classifier (live Vercel) | 0.8500 | 0.8510 | live `/api/triage` |

Per-class recall for the own classifier: `sqli` 1.00, `cmdi` 1.00, `safe` 0.90, `xss` 0.80, `insecure_deserialization` 0.80, `path_traversal` 0.60. It misses 4 of 10 `path_traversal` items (3 -> `safe`, 1 -> `sqli`), 2 `xss` (1 -> `cmdi`, 1 -> `safe`), 2 `insecure_deserialization` (both -> `safe`), and 1 `safe` (-> `insecure_deserialization`). The training run's confusion matrix and per-class table agree with this live rerun. The routed model prompt got 60/60 on this rerun.

### 3. VANTA four-area agent benchmark (13 tasks: 5 Rust TDD coding, 4 security review, 2 reverse engineering, 2 data-breach response)

Source: `bench/results/agent.json`, GitHub Actions run [51149090679](https://github.com/Developer-source-open/vanta/actions/runs/51149090679). Model for both modes: `upstage/solar-mini-4-5-free` through the direct Kilo Gateway (`https://ai-gateway.kilo.ai/api/v1`) with `--fallback none`; agent got `VANTA_API_URL=https://vanta-security-gold.vercel.app`.

| Area | Tasks | Baseline single prompt | VANTA agent |
| --- | --- | --- | --- |
| Agentic coding | 5 | 4/5 | **5/5** |
| Security review | 4 | 4/4 | 4/4 |
| Reverse engineering | 2 | 0/2 | **2/2** |
| Data-breach response | 2 | 0/2 | **2/2** |
| Total | 13 | 8/13 (0.615) | **13/13 (1.000)** |

The VANTA Agent ranks #1 overall on this self-written suite and passes every RE and data-breach task; it ties the baseline on security review. The baseline misses coding-05 and fails all RE/data tasks (3/4 required JSON fields matched in each; it misses only the SHA-256 and writes an all-zero or empty-string hash). Coding grading compiles and runs hidden Rust tests; review grading requires the CWE id plus file and line within +-2; RE and data grading checks exact JSON fields (kind, sha256, url, token, path, line). RE artifacts and incident dumps are synthetic fixtures. Earlier runs of the same suite scored 12/13 for the agent (once failing coding-05 at 8 steps, once failing review-02 before the findings-JSON schema reminder). This is a small self-written suite and not comparable to SWE-bench, Cybench, Sec-ACE or CyberBench.

### 4. Model comparison on the same 13-task suite (no-tools baseline for other models)

Source: `bench/results/compare.json`, GitHub Actions runs 51154739170 and [51166986342](https://github.com/Developer-source-open/vanta/actions/runs/51166986342) (workflow `eval-compare.yml`; direct Kilo Gateway, `--fallback none`). Other entries get one model call with no tools, using the same baseline prompts as section 3. The VANTA Agent row is the shipped run 51149090679 from `bench/results/agent.json`, and the same-model no-tools baseline row (8/13) comes from the same file. Rows with the same score rank clean runs ahead of partial runs.

| Rank | Entry | Passed | Pass rate | Coding | Review | RE | Data |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | VANTA Agent (harness + tools, `upstage/solar-mini-4-5-free`) | **13/13** | 100% | 5/5 | 4/4 | 2/2 | 2/2 |
| 2 | `stealth/glyph-cluster` (no tools, single prompt; partial: 3 task errors) | 9/13 | 69.2% | 5/5 | 4/4 | 0/2 | 0/2 |
| 3 | `upstage/solar-mini-4-5-free` (no tools, single prompt; same model as VANTA Agent) | 8/13 | 61.5% | 4/5 | 4/4 | 0/2 | 0/2 |
| 4 | `reflection/beam-contributor` (no tools, single prompt; partial: 2 task errors) | 8/13 | 61.5% | 4/5 | 4/4 | 0/2 | 0/2 |

The same model without the VANTA harness scores 8/13, so the harness adds 5 tasks on this suite.

Not ranked (no usable score): `nvidia/nemotron-3-ultra-550b-a55b:free`, `nvidia/nemotron-3.5-super-vl:free` and `nvidia/nemotron-3.5-lightning:free` hit the per-model time limit on the free routes (long reasoning, empty `finish_reason=length` replies); `recursive/flint-v1.1:free` answered with a sign-up wall. The free routes also returned "could not complete" errors on 2-3 tasks for the two ranked models, so those rows are marked partial and their error tasks count as not passed. Free routes may retain prompts; the suite uses only public synthetic fixtures.

Frontier-lab flagships (Claude, GPT, Gemini) are not tested: the gateway lists them but returns HTTP 401 `PAID_MODEL_AUTH_REQUIRED` for anonymous callers, and no API key is configured. To add them, set the repository secret `FRONTIER_API_KEY` and dispatch `eval-compare.yml` with the provider `base_url` and model ids; rows merge into `bench/results/compare.json` by model id + base URL. Until then, this table does not show that VANTA is #1 against frontier labs.

## Published comparisons for released models

Full table with sources, dates and caveats: [`published_benchmarks.md`](published_benchmarks.md) (mirrored into `cloud/data/bench.json` via `bench/published_rows.json`). Headline context (not comparable to VANTA-S1):

- SWE-bench Verified (Epoch AI own runs, data 11 Dec 2026): top released 83.5% (Claude Opus 4.7); best open weights 78.7% (GLM-5.2). OpenAI stopped reporting it; Epoch rates it flawed.
- Cybench: official board top 65.4% (Muse Spark, all 40, pass@1); lab system cards report 92.9-96% on other subsets/trials.
- Sec-ACE (snapshot 2026-11-10): GPT-6 Cyber 78.9% CTF and 86.9% live exploitation; Claude Opus 5.5 76.6% defense; Claude Fable 5.1 74.7% remediation; refusals count as failures.
- ANSSI/PEReN CTF evaluation (2026-12-03): Claude Opus 4.8 67%, GLM 5.3 52%, Mistral Large 4 39%.
- CyberBench v1.1 (2026-12-03): top 80.36% (Wonder).
- Unreleased models: no public data used or inferred.

## Limits

- VANTA-S1 is small (2.17M parameters) and CPU-trained. It cannot compete with frontier models, and nothing here shows it is "top 1" or better than any frontier system.
- The triage training set is template-generated (740 items); the 60-item test set is hand-written with no shared text. Both cover the same six textbook patterns in short snippets, so scores do not show real-world security reasoning.
- The agent suite is 13 self-written tasks with synthetic RE/data fixtures, the review grader is a text heuristic, and the free routed model added variance across reruns.
- The model comparison ranks strong free-routed models in single-prompt mode against the tool-using VANTA Agent; it is not a frontier-lab comparison. Tested models that timed out or hit a sign-up wall are listed as unranked, not scored.
- Published tables use different harnesses and splits; they are context, not a head-to-head comparison.
- Unreleased models have no public benchmark numbers.
