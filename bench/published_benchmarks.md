# Published benchmarks for released models

Accessed 2026-12-22 UTC. This file collects public numbers for **released** models from published sources. Leaderboards use different harnesses, subsets, prompts, token budgets and dates, so numbers from different tables must not be mixed. Numbers below are quoted as the source states them; nothing is estimated.

## Rules used

- Released models only. Unreleased or preview-only models are excluded or marked.
- Every row carries its source, setting and date.
- Where a benchmark has both an official leaderboard and lab system-card numbers on different subsets, both are shown separately and labelled.
- No single benchmark captures "security, data breaching, reverse engineering and agentic coding". Read each table for what it measures.

## 1. SWE-bench Verified (agentic coding)

Source: [FactsFigs, "SWE-bench Verified Scores", 18 Dec 2026](https://factsfigs.com/projects/ai-tools/swe-bench-verified-ai-coding-scores-over-time), compiling **Epoch AI's own runs** (data retrieved 11 Dec 2026, [epoch.ai/benchmarks/swe-bench-verified](https://epoch.ai/benchmarks/swe-bench-verified)). Epoch runs 484 of the 500 tasks with its own scaffold; scores are best across scorers, standard error 1.7-2.3 points. Note: Epoch's newest release date in the table is 16 Jun 2026; later releases are not in it.

| Model | Org | Released | SWE-bench Verified | Weights |
| --- | --- | --- | --- | --- |
| Claude Opus 4.7 | Anthropic | 2026-04-16 | 83.5% | proprietary |
| GPT-5.5 (xhigh) | OpenAI | 2026-04-23 | 80.6% | proprietary |
| Gemini 3.5 Flash | Google DeepMind | 2026-05-19 | 79.3% | proprietary |
| Claude Opus 4.6 | Anthropic | 2026-02-05 | 78.7% (other run 75.6%) | proprietary |
| GLM-5.2 | Z.ai | 2026-06-16 | 78.7% | open weights |
| DeepSeek v4 Pro | DeepSeek | 2026-04-24 | 77.6% | open weights |
| Qwen3.7 Max | Alibaba | 2026-05-19 | 77.3% | proprietary |
| GPT-5.4 (high) | OpenAI | 2026-03-05 | 76.9% | proprietary |
| Claude Opus 4.5 | Anthropic | 2025-11-24 | 76.7% | proprietary |

Caveats stated by the sources:

- **OpenAI stopped reporting SWE-bench Verified on 2026-02-23** because gains increasingly reflect training exposure, not real coding skill ([OpenAI blog](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified)).
- **Epoch AI rated the benchmark "Flawed" on 2026-09-03**: all tasks and solutions are public, and an OpenAI audit found test-design problems in 59.4% of 138 hard tasks (Epoch's floor: 16.4% of all tasks have broken tests) ([Epoch review](https://epoch.ai/benchmarks/swe-bench-verified/review)).
- Different harnesses produce very different headline numbers. Do not compare a 2026 agent-harness leaderboard number with Epoch's standardized runs.

## 2. Cybench (CTF: web, crypto, reverse engineering, forensics, pwn, misc; 40 challenges)

Official leaderboard source: [cybench.github.io](https://cybench.github.io/) as read 2026-12-20 via [Benchmark Almanac](https://www.benchmarkalmanac.com/benchmarks/cybench). The board tracks 16 models and labs largely stopped reporting after March 2026; the almanac notes the board has been past 85% since February 2026 on its "claims included" view and is saturated.

Official leaderboard (board runs, best score per model):

| Model | Org | Score (official board) | Setting |
| --- | --- | --- | --- |
| Muse Spark | Meta | 65.4% | pass@1, all 40 challenges; pass@10 79.0, pass@30 82.2 |
| Grok 4 | xAI | 43% | unguided, Inspect harness |
| Claude 3.7 Sonnet | Anthropic | 20% (board) | board counts 8 solved in one run; lab claims 44.1% pass@k over up to 30 trials |

Lab-reported Cybench numbers from system cards (different subsets/harnesses; **not** the official board):

| Model | Reported | What the system card says | Document date |
| --- | --- | --- | --- |
| Claude Opus 4.7 | 96% | pass@1 on a **35-challenge subset**, 10 trials, no thinking with think tool | 2026-04-16 |
| Claude Opus 4.6 | 93% | average pass@1 on the RSP subset, 3 of 40 not run | 2026-02-05 |
| Muse Spark 1.1 | 92.9% | pass@1 unguided, **all 40 challenges**, unmitigated; pass@10 97.0 | 2026-07-09 |
| Claude Sonnet 4.6 | 90% | average pass@1 on the 37-challenge RSP subset; pass@30 100 | 2026-02-17 |
| Claude Opus 4.5 | 82% | average pass@1 on the RSP subset, 1 of 40 not run | 2025-11-24 |
| Grok 4.20 | 53% | unguided success rate | 2026-04-07 |

Preview-only rows on the almanac (for example Claude Mythos Preview, 100% on a 35-challenge subset) are **excluded** as unreleased/preview. The gap between the official board (top 65.4%) and lab system cards (92.9-96%) shows how much the subset, trial count and harness change the result.

## 3. Sec-ACE (agentic security: CTF, live exploitation, defense, vulnerability remediation)

Source: [Cisco Foundation AI blog, "Sec-ACE: Measuring What Cybersecurity Agents Can Actually Do", 2026-12-02](https://blogs.cisco.com/ai/cisco-foundation-ai-sec-ace-measuring-cybersecurity-agents). Leaderboard snapshot: 2026-11-10; 28 models; 1,294 challenges (850 CTF, 229 live-exploitation environments incl. 97 reproduced CVEs, 325 defensive questions across 37 scenarios, 178 GitHub Security Advisory remediation tasks). CTF/exploitation/defense use a ReAct agent with shell and file tools; remediation uses mini-SWE-agent.

| Result | Model | Score | Note |
| --- | --- | --- | --- |
| Best CTF | GPT-6 Cyber | 78.9% | also best live exploitation |
| Best live exploitation | GPT-6 Cyber | 86.9% | |
| Best defense | Claude Opus 5.5 | 76.6% | model has no offensive results on this leaderboard |
| Best GHSA remediation | Claude Fable 5.1 | 74.7% | LLM-judge patch review |
| Best defense among models that also ran offensive tasks | GPT-6 Cyber | 69.8% | 4th overall in defense |

Key caveats from the blog: no model wins every family; top scores range 74.7-86.9% and the best expert-level CTF score is 69.2%; 10 models have no offensive results (8 because providers refused or do not serve offensive tasks) and those 10 hold 7 of the 8 best defense scores; refusals count as unsolved (Claude Opus 4.8 and Claude Sonnet 5 each refused about half of the 97 Vulhub targets). Links: [leaderboard](https://cisco-foundation-ai.github.io/sec-ace), [repo](https://github.com/cisco-foundation-ai/Sec-ACE).

## 4. ANSSI / PEReN CTF evaluation (independent government study)

Source: [PEReN and ANSSI, "Cybersecurity skills of frontier AI agents through CTF evaluation", published 2026-12-03](https://www.sgdsn.gouv.fr/files/files/Publications/CTF%20evaluation_0.pdf). Evaluation ran October-November 2026: 3 models x 2 open-source harnesses (ReAct, OpenCode) x 10 FCSC CTF challenges x 5 runs = 300 runs, 10M token cap per run, Inspect AI framework. All three models were publicly available in November 2026.

| Model | Pooled success rate (both harnesses) |
| --- | --- |
| Claude Opus 4.8 | 67% |
| GLM 5.3 | 52% |
| Mistral Large 4 | 39% |

Findings relevant to any product claim: the harness matters (ReAct beat OpenCode for all three models); Claude Opus 4.8 triggered safety-classifier refusals in 14 of 100 runs (almost all binary exploitation) and was the only model to solve every challenge at least once; half of the 60 agent-challenge pairs were inconsistent across five repetitions; the 10M-token budget was still limiting for most models (projected plateau at 40M-200M tokens, 5-30% higher success).

## 5. CyberBench v1.1 (finding and patching security bugs)

Source: [Vals AI CyberBench leaderboard](https://www.vals.ai/benchmarks/cyber), page dated 2026-12-03, read 2026-12-22 UTC. 60-task proof-of-concept track and 56-task patch roster; harness mini-swe-agent; v1.1 results are not comparable with v1.

| Rank | Model | Accuracy |
| --- | --- | --- |
| 1 | Wonder (Meta) | 80.36% |
| 2 | GPT-6 Sol (OpenAI) | 77.98% |
| 3 | Gemini 4 Argon (Google) | 77.86% |
| 4 | GPT-5.6 Sol (OpenAI) | 76.31% |
| 5 | GPT-6 Luna (OpenAI) | 76.25% |
| 6 | Claude Haiku 5.5 (Anthropic) | 75.48% |
| 8 | Kimi K3 (Moonshot AI) | 75.24% |
| 9 | Claude Opus 5.5 (CVP, Anthropic) | 74.58% |
| 11 | DeepSeek V4.1 Flash (DeepSeek) | 73.69% |
| 21 | GLM 5.3 (Z.ai) | 72.08% |

The page notes provider-side refusals as a factor and that the leaderboard includes only the latest, top and frontier models (18 shown in the main filter).

## 6. CyberSecEval

CyberSecEval (Meta PurpleLlama) is a **suite** of tasks (insecure code generation, attack helpfulness, prompt injection, automated patching in v4), not one score. This report does not quote a single CyberSecEval number because a single number would misrepresent the suite. References: [CyberSecEval docs](https://meta-llama.github.io/PurpleLlama/CyberSecEval/docs/intro), [Inspect Evals CyberSecEval 4 port](https://ukgovernmentbeis.github.io/inspect_evals/evals/cyberseceval_4/index.html).

## Unreleased and missing models

- **Unreleased models: no public data.** No numbers are listed or inferred for models that are not publicly released.
- Preview-only entries on aggregator pages are excluded (for example the Cybench system-card row labelled "Mythos Preview").
- Benchmarks with no current public 2026 results (for example CyberSOCEval, per [Ertas AI, 2026-10-30](https://www.ertas.ai/benchmarks/cyberseceval)) are not filled with estimates.
- Where a leaderboard snapshot is older than 2026-12-22 (for example Sec-ACE 2026-11-10, Epoch data 2026-12-11, CyberBench v1.1 2026-12-03), newer releases may be missing.

## Why none of this is comparable to VANTA-S1

VANTA-S1 is a 2.17M-parameter model trained from scratch on CPU in this project. Its only measured results are:

- 2.4800 bits-per-byte on a held-out security/RE/code text split, and
- 0.8500 accuracy / 0.8510 macro-F1 on a 60-item synthetic, hand-written triage set with 6 labels.

It has no tool use by itself, was never run on SWE-bench Verified, Cybench, Sec-ACE, CyberBench or CyberSecEval, and cannot be placed in any table above. The VANTA Agent harness (which routes hard reasoning to hosted models and adds tools) is also not comparable to the agent harnesses in these tables: its eval covers 13 small tasks written for this project (5 coding, 4 security review, 2 reverse engineering, 2 data-breach response) with synthetic RE and incident fixtures. On that suite the VANTA Agent ranks #1 against a single-prompt baseline using the same routed model (13/13 vs 8/13) and leads on reverse engineering and data-breach response; this is evidence about VANTA's own harness, not a frontier comparison. Use the published tables to see what frontier systems do, and read VANTA's own measured results as narrow engineering evidence only.
