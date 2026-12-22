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

### LM eval: `node bench/run_lm_eval.mjs`

Reads `vanta/artifacts/metrics.json` (written by the Rust trainer) and computes real baselines on the same `data/corpus/val.txt`: uniform 8.0 bpb and add-1 unigram bpb (unigram counts fit on `data/corpus/train.txt`, scored on `val.txt`; falls back to fitting on `val.txt` when no train file exists). Output: `bench/results/lm.json`.

```sh
node bench/run_lm_eval.mjs
```

### Agent eval: `node bench/run_agent_eval.mjs`

Runs the 8-task suite in `bench/tasks/`:

- `tasks/coding/`: 4 standalone Rust TDD tasks. The workspace gets `task.md` and `src/lib.rs`; hidden tests live only in the bench dir and are appended at grading time (`rustc --edition 2021 --test`), so deleting or weakening visible tests does not help.
- `tasks/review/`: 4 authorized security-review cases, each with 1-2 seeded vulnerabilities and `expected.json`. A finding matches when the CWE id appears with the file name and a line number within +-2 of the seeded line.

Modes: `baseline` (one model call, no tools) and `agent` (the VANTA agent CLI with a `.vanta/scope.json` file and tools). Output: `bench/results/agent.json`.

```sh
node bench/run_agent_eval.mjs --mode baseline --only coding-01-slugify
node bench/run_agent_eval.mjs --mode agent --api-url https://<vanta>.vercel.app
node bench/run_agent_eval.mjs --mode both --api-url https://<vanta>.vercel.app
node bench/run_agent_eval.mjs --mode both --model upstage/solar-mini-4-5-free \
  --base-url https://ai-gateway.kilo.ai/api/v1 --fallback none \
  --api-url https://vanta-security-gold.vercel.app --agent-delay-ms 1500
```

In GitHub Actions, `.github/workflows/eval-agent.yml` runs the same script on a cloud runner, records `bench/results/agent.json` and `bench/results/agent.log`, rebuilds `cloud/data/bench.json`, and commits all three. The current results use the direct Kilo Gateway base URL with `upstage/solar-mini-4-5-free` and `--fallback none` for both modes.

Agent resilience options: `--fallback <ids>` sets the fallback model list (`VANTA_FALLBACK_MODELS`) tried after a 429 or server error; `--fallback none` disables fallbacks and the runner aborts before writing results if either mode receives a 429/rate-limit reply. A rate-limited model is skipped for 60 s and then tried first again. `--agent-delay-ms <n>` spaces agent model calls (default 0; the workflow uses 1500) to stay under free-route rate limits. The agent prompt tells review runs to use only `list_files`/`read_file` (numbered lines) and return a findings JSON array with CWE id, file and line; coding runs follow `task.md` exactly, keep the existing tests, use simple Rust without extra test scaffolding, and check order/repeat/overflow rules before finishing. The coding-02 hidden test expectation was corrected so `1m30m` sums to 1860 seconds as `task.md` specifies.

Notes and limits:

- Review grading is a text heuristic, not a semantic judge. A model that writes the right CWE, file and line in prose can pass even if its reasoning is weak; a correct finding in an unusual format can fail.
- The suite is small (8 tasks) and written for this project. It cannot be compared to SWE-bench, Cybench, Sec-ACE or CyberBench.
- Baseline calls go to the same base URL and model as the agent's reasoning model, to keep the comparison about the harness.

### Tests

```sh
node --test bench/test/*.test.mjs
```

Unit tests cover label extraction, metrics, review matching and bpb; integration tests run the triage and agent runners against local mock servers and grade a real Rust compile.

## Results files

- `results/lm.json`: held-out bpb of VANTA-S1 vs unigram/uniform baselines.
- `results/triage.json`: majority vs frontier route vs VANTA-S1 on the 60-item test set.
- `results/agent.json`: baseline vs VANTA agent on the 8-task suite.
- `published_benchmarks.md`: sourced public numbers for released models.
- `report.md`: synthesis with limits.
