# VANTA benchmark report

All VANTA numbers below are measured from `bench/results/*.json`; none are estimated. Full synthesis and limits: `docs/report.md`.

## What VANTA is

- **VANTA-S1**: from-scratch byte-level transformer, 389,926 parameters with a 6-class triage head, trained in Rust on a CPU (GitHub Actions). Uncensored by construction: no refusal fine-tune and no output filter.
- **VANTA Agent**: scope-guarded Node CLI for authorized security review, static reverse engineering and Rust coding; routes reasoning to a hosted model and uses VANTA-S1 for triage.
- **VANTA Cloud**: Vercel project `vanta-security` serving VANTA-S1 inference (real weights) and the scorecard at https://vanta-security-gold.vercel.app.

## Measured results

### 1. VANTA-S1 language model (held-out bits per byte)

Source: `bench/results/lm.json` (from `artifacts/metrics.json`, GitHub Actions run 50954498006, 1500 steps, 3,072,000 tokens, 4 threads, 560.4 s).

| Metric | Value |
| --- | --- |
| Validation bytes (dataset) | 328,989 |
| Bytes scored by trainer | 326,400 |
| Uniform baseline (8.0 bpb) | 8.0000 |
| Add-1 unigram baseline (fit on train.txt, scored on val.txt) | 5.1818 |
| VANTA-S1 val bpb | **2.7939** |

### 2. Triage classification (60 held-out items, 10 per class, live `/api/triage`)

Source: `bench/results/triage.json`.

| Model | Accuracy | Macro-F1 | Predicted on |
| --- | --- | --- | --- |
| Majority label (`safe`) | 0.1667 | 0.0476 | train majority |
| Routed model prompt (`upstage/solar-mini-4-5-free`) | 0.9833 | 0.9833 | live Nitrogen Cloud route |
| VANTA-S1 own classifier (live Vercel) | 0.9500 | 0.9475 | live `/api/triage` |

Per-class recall: own model misses 3 of 10 `xss` items (2 -> `safe`, 1 -> `path_traversal`); all other classes 10/10. Frontier prompt misses 1 `xss` item.

### 3. Agent harness (8 small tasks: 4 Rust TDD, 4 seeded security review)

Source: `bench/results/agent.json`. Model for both modes: `upstage/solar-mini-4-5-free` (same free route); agent got `VANTA_API_URL=https://vanta-security-gold.vercel.app`.

| Mode | Tasks passed | Pass rate | Coding | Review |
| --- | --- | --- | --- | --- |
| Baseline single-shot model | 7/8 | 0.875 | 3/4 | 4/4 |
| VANTA agent (tools + scope) | 4/8 | 0.5 | 2/4 | 2/4 |

Agent failure details: review-03 and review-04 ended on upstream 429 rate limits ("Kilo Gateway: sign up for free") after two retries; coding-01 passed its tests but did not finish with exit 0 (no final answer); coding-02 left a failing test. Earlier runs with `deepseek/deepseek-r2:free` in agent mode returned upstream guardrail text ("Unable to answer question due to internal guardrails") and 503s; those count as failures.

## Published comparisons for released models

Full table with sources, dates and caveats: [`published_benchmarks.md`](published_benchmarks.md) (mirrored into `cloud/data/bench.json` via `bench/published_rows.json`). Headline context (not comparable to VANTA-S1):

- SWE-bench Verified (Epoch AI own runs, data 11 Dec 2026): top released 83.5% (Claude Opus 4.7); best open weights 78.7% (GLM-5.2). OpenAI stopped reporting it; Epoch rates it flawed.
- Cybench: official board top 65.4% (Muse Spark, all 40, pass@1); lab system cards report 92.9-96% on other subsets/trials.
- Sec-ACE (snapshot 2026-11-10): GPT-6 Cyber 78.9% CTF and 86.9% live exploitation; Claude Opus 5.5 76.6% defense; Claude Fable 5.1 74.7% remediation; refusals count as failures.
- ANSSI/PEReN CTF evaluation (2026-12-03): Claude Opus 4.8 67%, GLM 5.3 52%, Mistral Large 4 39%.
- CyberBench v1.1 (2026-12-03): top 80.36% (Wonder).
- Unreleased models: no public data used or inferred.

## Limits

- VANTA-S1 is small (~0.4M params) and CPU-trained. It cannot compete with frontier models, and nothing here shows it is "top 1" or better than any frontier system.
- The triage training set is template-generated (740 items); the 60-item test set is hand-written with no shared text. Both cover the same six textbook patterns in short snippets, so scores do not show real-world security reasoning.
- The agent suite is 8 tasks, the review grader is a text heuristic, and the shared free route added rate-limit failures.
- Published tables use different harnesses and splits; they are context, not a head-to-head comparison.
- Unreleased models have no public benchmark numbers.
