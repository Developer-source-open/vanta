# VANTA bench

Zero-dependency Node scripts that measure VANTA-S1 and the VANTA agent harness, plus sourced published numbers for other models.

## Scripts

### Triage eval: `node bench/run_triage_eval.mjs`

Evaluates the 60-item held-out triage set (`vanta/data/triage/test.jsonl`) for:

- **majority** baseline: most frequent label in `data/triage/train.jsonl` (740 rows; label source is recorded in the JSON);
- **frontier** prompt: one chat call per item via Nitrogen Cloud, temperature 0, asks for `{"label":"..."}`, max_tokens 600; 300 ms delay between calls, retries on 429/5xx. Default model is `upstage/solar-mini-4-5-free` with fallback `deepseek/deepseek-v4:free`, because on 2026-12-22 the deepseek free route routed to a slow reasoning backend (29-37 s/call) and returned truncated content at low max_tokens. `nvidia/nemotron-3-super-120b` failed without a GrexLabs key ("only free \":free\" models work"). Override with `--model` / `--fallback`; the JSON records both requested and responded model ids;
- **own** VANTA-S1: `--own-url <Vercel URL>` (POST `/api/triage`) or `--own-cmd "<shell command>"` (snippet on stdin, prints JSON with `label`).

Output: `bench/results/triage.json` with accuracy, macro-F1, per-class precision/recall/F1, confusion matrix, raw predictions and errors. When own model is not passed, it is recorded as `skipped` with the reason.

```sh
node bench/run_triage_eval.mjs --skip-own                       # majority + frontier only
node bench/run_triage_eval.mjs --own-url https://<vanta>.vercel.app
node bench/run_triage_eval.mjs --help
```

The shipped `bench/results/triage.json` and `bench/results/triage.log` come from the live rerun against the deployed 2.17M-parameter weights with `upstage/solar-mini-4-5-free` on the direct Kilo Gateway:

```sh
node bench/run_triage_eval.mjs --own-url https://vanta-security-gold.vercel.app \
  --base-url https://ai-gateway.kilo.ai/api/v1 --model upstage/solar-mini-4-5-free \
  --fallback upstage/solar-mini-4-5-free --delay-ms 1500
```

Results: majority 0.1667 / 0.0476, routed prompt 1.0000 / 1.0000, own VANTA-S1 0.8500 / 0.8510 (51/60, macro-F1 0.8510). In GitHub Actions, `.github/workflows/eval-triage.yml` runs this command from `workflow_dispatch` inputs, rebuilds `cloud/data/bench.json`, uploads the result and commits `bench/results/triage.json`, `bench/results/triage.log` and `cloud/data/bench.json`. The shipped triage results come from run [51076007262](https://github.com/Developer-source-open/vanta/actions/runs/51076007262).

### LM eval: `node bench/run_lm_eval.mjs`

Reads `vanta/artifacts/metrics.json` (written by the Rust trainer) and computes real baselines on the same `data/corpus/val.txt`: uniform 8.0 bpb and add-1 unigram bpb (unigram counts fit on `data/corpus/train.txt`, scored on `val.txt`; falls back to fitting on `val.txt` when no train file exists). Output: `bench/results/lm.json`. The shipped run is GitHub Actions run 51043732370: 1500 steps, 3,072,000 tokens, 3086.8 s; VANTA-S1 2.479993 bpb vs add-1 unigram 5.1818 and uniform 8.0.

```sh
node bench/run_lm_eval.mjs
```

### Agent eval: `node bench/run_agent_eval.mjs`

Runs the 13-task four-area suite in `bench/tasks/`:

- `tasks/coding/`: 5 standalone Rust TDD tasks. The workspace gets `task.md` and `src/lib.rs`; hidden tests live only in the bench dir and are appended at grading time. The grader compiles and RUNS the tests (`rustc --edition 2021 --test ... && ./binary`), so deleting or weakening visible tests does not help.
- `tasks/review/`: 4 authorized security-review cases, each with 1-2 seeded vulnerabilities and `expected.json`. A finding matches when the CWE id appears with the file name and a line number within +-2 of the seeded line.
- `tasks/re/`: 2 static reverse-engineering tasks. Each workspace gets `task.md` and `artifact.bin` (built from the committed `artifact.hex`); expected fields are `kind` (an allowlist of type names such as `ELF` or `PE`), `sha256`, `url` and `token`.
- `tasks/data/`: 2 authorized data-breach incident dumps (synthetic fixtures under `files/`). Expected fields are `file`, `line`, `token` and `sha256`.

Modes: `baseline` (one model call, no tools; for RE and data the whole artifact hex dump or numbered file dump is placed in the prompt) and `agent` (the VANTA agent CLI with a `.vanta/scope.json` file and tools: `review` for review, `code` for coding, and the read-only `investigate` command for RE and data). Output: `bench/results/agent.json` with `summary`, `by_kind`, `suite` and per-task details.

```sh
node bench/run_agent_eval.mjs --mode baseline --only coding-01-slugify
node bench/run_agent_eval.mjs --mode agent --api-url https://<vanta>.vercel.app
node bench/run_agent_eval.mjs --mode both --api-url https://<vanta>.vercel.app
node bench/run_agent_eval.mjs --mode both --model upstage/solar-mini-4-5-free \
  --base-url https://ai-gateway.kilo.ai/api/v1 --fallback none \
  --api-url https://vanta-security-gold.vercel.app --agent-delay-ms 1500
```

In GitHub Actions, `.github/workflows/eval-agent.yml` runs the same script on a cloud runner, records `bench/results/agent.json` and `bench/results/agent.log`, rebuilds `cloud/data/bench.json` (including the four-area breakdown), and commits all three. The shipped result is run [51149090679](https://github.com/Developer-source-open/vanta/actions/runs/51149090679): baseline 8/13, VANTA agent 13/13 (coding 5/5 vs 4/5, review 4/4 vs 4/4, RE 2/2 vs 0/2, data 2/2 vs 0/2), using the direct Kilo Gateway base URL with `upstage/solar-mini-4-5-free` and `--fallback none` for both modes.

Agent resilience options: `--fallback <ids>` sets the fallback model list (`VANTA_FALLBACK_MODELS`) tried after a 429 or server error; `--fallback none` disables fallbacks and the runner aborts before writing results if either mode receives a 429/rate-limit reply. A rate-limited model is skipped for 60 s and then tried first again. `--agent-delay-ms <n>` spaces agent model calls (default 0; the workflow uses 1500) to stay under free-route rate limits. The agent prompt tells review runs to use only `list_files`/`read_file` (numbered lines) and return a findings JSON array with CWE id, file and line; review mode sends one schema reminder if an answer lacks that JSON (prose, or a long JSON final without a findings array). Coding runs follow `task.md` exactly, keep the existing tests, compile and RUN the test binary (`rustc --edition 2021 --test src/lib.rs -o vanta_self_test && ./vanta_self_test`), have a default budget of 12 steps, and check order/repeat/overflow rules before finishing. RE/data runs use the read-only `investigate` command (`list_files`, `search`, `read_file`, `inspect_binary`, default 6 steps) and must put an exact JSON answer in `final`; grading checks each required field.

Model comparison: `node bench/run_model_compare.mjs --models <id,id> --base-url <url> [--api-key-env <ENV_NAME>]` runs the no-tools baseline suite (`run_agent_eval.mjs --mode baseline`) for each model, merges rows by model id + base URL into `bench/results/compare.json`, ranks rows with a score (`ok`, or `partial` with the task-error count shown; clean runs rank ahead of partial ties), and prints a markdown table next to the shipped VANTA Agent row and same-model no-tools baseline from `bench/results/agent.json` (the `isRankedModel` helper is shared with `scripts/build_bench.mjs`). `--api-key-env` reads an optional bearer token from an environment variable (the value is never logged) for paid endpoints; `run_agent_eval.mjs` accepts the same flag and passes the token to the agent as `VANTA_API_KEY`. `.github/workflows/eval-compare.yml` runs the comparison in Actions, rebuilds `cloud/data/bench.json` (including the leaderboard), and commits `bench/results/compare.json`, `bench/results/compare.log` and the rebuilt data file. Shipped comparison (runs [51154739170](https://github.com/Developer-source-open/vanta/actions/runs/51154739170) and [51166986342](https://github.com/Developer-source-open/vanta/actions/runs/51166986342)): VANTA Agent 13/13; `stealth/glyph-cluster` 9/13 (partial, 3 task errors); same-model no-tools baseline `upstage/solar-mini-4-5-free` 8/13; `reflection/beam-contributor` 8/13 (partial, 2 task errors); three Nemotron free routes timed out and `recursive/flint-v1.1:free` hit a sign-up wall, so they are unranked. The site table also lists the unranked models and the frontier-key note under the comparison table. Tests: `bench/test/compare.test.mjs` covers ranking, the same-model baseline row, tie ordering, unranked exclusion and markdown; `cloud/test/app.test.mjs` runs `cloud/public/app.js` in a Node `vm` with a stub DOM and checks the comparison rows and note; a `build_bench.mjs` regression test checks that partial rows stay out of `unranked`. Baseline calls start with larger completion budgets for reasoning models (6144 coding, 4096 review, 8192 structured) and double the budget up to 16384 when a reply is empty with `finish_reason=length`. Free routes used for the open-model rows can retain prompts; the suite uses only public synthetic fixtures. Frontier-lab flagship models (Claude, GPT, Gemini) need a paid API key (the gateway returns HTTP 401 `PAID_MODEL_AUTH_REQUIRED` for anonymous callers): set the repository secret `FRONTIER_API_KEY` and dispatch the workflow with the provider base URL and model ids.

Notes and limits:

- The model comparison sets strong single-prompt models (no tools) against the VANTA Agent, which has tools; it measures the shipped agent against those models, not against frontier-lab agent products.
- Review grading is a text heuristic, not a semantic judge. A model that writes the right CWE, file and line in prose can pass even if its reasoning is weak; a correct finding in an unusual format can fail.
- The suite is small (13 tasks, self-written, with synthetic RE/data fixtures) and cannot be compared to SWE-bench, Cybench, Sec-ACE or CyberBench. Free-model variance across reruns was 12/13 or 13/13 for the agent and 8/13 for the baseline.
- Baseline calls go to the same base URL and model as the agent's reasoning model, to keep the comparison about the harness.

### Tests

```sh
node --test bench/test/*.test.mjs
```

Unit tests cover label extraction, metrics, review matching and bpb; integration tests run the triage and agent runners against local mock servers and grade a real Rust compile.

## Results files

- `results/lm.json`: held-out bpb of VANTA-S1 vs unigram/uniform baselines.
- `results/triage.json` and `results/triage.log`: majority vs routed prompt vs VANTA-S1 on the 60-item test set (live `/api/triage`, 0.8500 accuracy / 0.8510 macro-F1 for own weights).
- `results/agent.json`: baseline vs VANTA agent on the 13-task four-area suite.
- `results/compare.json` and `results/compare.log`: single-prompt baseline for each compared model, next to the shipped VANTA Agent row.
- `published_benchmarks.md`: sourced public numbers for released models.
- `report.md`: synthesis with limits.
