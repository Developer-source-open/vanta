# VANTA benchmark report

Status: **partial**. Measured sections are filled from `bench/results/*.json`; sections marked pending wait on the trained model or deployed agent. No numbers here are estimated.

## What VANTA is

- **VANTA-S1**: from-scratch byte-level transformer, ~0.4M parameters, two heads (language model + 6-class triage classifier), trained on CPU. Uncensored by construction: no refusal fine-tune and no output filter.
- **VANTA Agent**: scope-guarded Node CLI for authorized security review, static reverse engineering and Rust coding; routes hard reasoning to hosted models and uses VANTA-S1 for triage.
- **VANTA Cloud**: Vercel project serving VANTA-S1 inference and this scorecard.

## Measured results

### 1. VANTA-S1 language model (held-out bits-per-byte)

Source: `bench/results/lm.json` (pending trainer metrics from `artifacts/metrics.json`).

| Metric | Value |
| --- | --- |
| val bytes | pending |
| uniform baseline (8.0 bpb) | pending |
| add-1 unigram baseline | pending |
| VANTA-S1 val bpb | pending |

### 2. Triage classification (60 held-out items, 10 per class)

Source: `bench/results/triage.json`. Data: `data/triage/` (synthetic and hand-written; see its README for limits).

| Model | Accuracy | Macro-F1 |
| --- | --- | --- |
| Majority label (`safe`) | 0.1667 | pending run |
| Frontier prompt (`deepseek/deepseek-v4:free`) | pending run | pending run |
| VANTA-S1 own classifier | pending training + deploy | pending |

### 3. Agent harness (8 small tasks: 4 Rust TDD, 4 seeded security review)

Source: `bench/results/agent.json` (pending live run of `run_agent_eval.mjs`).

| Mode | Tasks passed | Pass rate | Coding | Review |
| --- | --- | --- | --- | --- |
| Baseline single-shot model | pending | pending | pending | pending |
| VANTA agent (tools + scope) | pending | pending | pending | pending |

## Published comparisons for released models

Full table with sources, dates and caveats: [`published_benchmarks.md`](published_benchmarks.md). Headline context (do not compare these to VANTA-S1):

- SWE-bench Verified (Epoch AI own runs, data 11 Dec 2026): top released score 83.5% (Claude Opus 4.7); best open-weights 78.7% (GLM-5.2). OpenAI stopped reporting it (23 Feb 2026) and Epoch rates the benchmark flawed (3 Sep 2026).
- Cybench: official board top 65.4% (Muse Spark, all 40 challenges, pass@1); lab system cards report 92.9-96% on different subsets/trial counts (Muse Spark 1.1 92.9% all 40; Claude Opus 4.7 96% on 35 challenges).
- Sec-ACE (Cisco, leaderboard 10 Nov 2026): best CTF 78.9% and live exploitation 86.9% (GPT-6 Cyber); best defense 76.6% (Claude Opus 5.5, no offensive results); best remediation 74.7% (Claude Fable 5.1); refusals count as failures.
- ANSSI/PEReN CTF evaluation (3 Dec 2026, 10 FCSC challenges, 2 harnesses): Claude Opus 4.8 67%, GLM 5.3 52%, Mistral Large 4 39%.
- CyberBench v1.1 (Vals AI, 3 Dec 2026): top 80.36% (Wonder), GPT-6 Sol 77.98%, Gemini 4 Argon 77.86%.
- Unreleased models: no public data used or inferred.

## Limits (must stay in the report)

- VANTA-S1 is small (~0.4M params) and CPU-trained. It cannot compete with frontier models, and nothing here shows it is "top 1" or better than any frontier system.
- The triage set is synthetic; template-generated training data teaches surface patterns, not security reasoning.
- The agent suite is 8 tasks and the review grader is a text heuristic.
- Published tables use different harnesses and splits; they are context, not a head-to-head comparison.
- Unreleased models have no public benchmark numbers, so no claim is made about them.
