# VANTA

VANTA is an authorized security AI system: an own-weight model trained from scratch (VANTA-S1), a scope-guarded agent CLI, an MCP server, and a public Vercel scorecard with live inference.

Live: **https://vanta-security-gold.vercel.app**

## Read this first (hard truth)

- **VANTA is not "top 1" and does not beat frontier labs.** VANTA-S1 has 389,926 parameters, was trained from scratch on a CPU (GitHub Actions, 9.3 minutes for the language model), and cannot compete with frontier LLMs. No result here supports a "top 1 forever" claim.
- **Unreleased models have no public benchmark numbers.** None are listed or inferred.
- **Published tables are context, not a head-to-head comparison.** They use different harnesses, subsets, prompts and dates. See `bench/published_benchmarks.md`.
- **"Uncensored by construction"** means VANTA-S1 has no refusal fine-tune, no RLHF layer and no output filter. It does not mean its answers are safe, correct or useful; it mostly continues bytes in the style of its training corpus.
- **The agent routes hard reasoning to hosted models** through a free OpenAI-compatible route (`https://nitrogen-cloud.vercel.app/v1`). That route is shared and unstable (503 / 429 / upstream guardrail replies happen); the agent retries transient failures, and the eval below ran with `upstage/solar-mini-4-5-free`.
- **Authorized scope only.** The agent needs a scope file with `authorized: true` and explicit target paths. `run_command` is a guarded blocklist, not an OS sandbox.

## What is in this repo

| Part | Path | What it is |
| --- | --- | --- |
| VANTA-S1 core | `crates/vanta-core/` | Rust model, trainer, CLI, JS export and parity vector generator. Byte-level transformer with a tied LM head and a 6-class triage head. |
| Data | `data/` | Corpus split (`data/corpus/`) and 800 triage snippets (`data/triage/`: 740 template-generated train, 60 hand-written test across 9 languages). |
| VANTA agent | `agent/` | Zero-dependency Node CLI: `doctor`, `triage`, `review`, `code`, `re`, `ask`, `generate`. Scope guard, audit log, ReAct loop with Reflexion. |
| VANTA MCP | `mcp/` | Zero-dependency stdio MCP server with 7 tools, 3 resources and 3 skill prompts. |
| VANTA Cloud | `cloud/` | Vercel project `vanta-security` (root `cloud/`): scorecard page + `/api/health`, `/api/stats`, `/api/bench`, `/api/triage`, `/api/generate`. Real weights are bundled in `cloud/data/`. |
| Benchmarks | `bench/` | Harnesses, 8-task suite, measured results (`bench/results/`), sourced published rows (`bench/published_benchmarks.md`). |
| Skills | `skills/` | Three agent skill packs: authorized security review, agentic Rust TDD, static reverse engineering. |
| Spec and docs | `docs/` | `spec.md`, `model-card.md`, `report.md`. |

## Measured results (all from real runs in this repo)

### VANTA-S1 language model (`bench/results/lm.json`)

Trained on GitHub Actions (run [50954498006](https://github.com/Developer-source-open/vanta/actions/runs/50954498006)), 4 threads, 1500 steps, 3,072,000 tokens seen, 560.4 s.

| Measure | Value |
| --- | --- |
| Parameters | 389,926 |
| Held-out bits per byte, VANTA-S1 | **2.7939** |
| Add-1 unigram baseline (fit on train.txt, scored on val.txt) | 5.1818 |
| Uniform baseline | 8.0 |
| Validation bytes scored | 328,989 |

### Triage classification (`bench/results/triage.json`, 60 held-out items, live `/api/triage`)

| System | Accuracy | Macro-F1 |
| --- | --- | --- |
| VANTA-S1 own weights (live Vercel function) | **0.9500** | **0.9475** |
| Routed model prompt (`upstage/solar-mini-4-5-free`) | 0.9833 | 0.9833 |
| Majority-class baseline (`safe`) | 0.1667 | 0.0476 |

VANTA-S1 misses 3 of 10 `xss` items (2 predicted `safe`, 1 `path_traversal`). The 740-item training set is template-generated; the 60-item test set is hand-written and shares no text with train, but both cover the same six textbook patterns in short snippets. It measures surface pattern recognition, not security reasoning.

### Agent harness (`bench/results/agent.json`, 8 small tasks, same routed model both modes)

| Harness | Passed | Pass rate | Coding | Review |
| --- | --- | --- | --- | --- |
| Baseline single prompt, no tools | 7/8 | 0.875 | 3/4 | 4/4 |
| VANTA agent (scope guard, tools, skill) | 4/8 | 0.5 | 2/4 | 2/4 |

The agent **trails** the single-prompt baseline on this suite. Failure details: two review tasks ended with an upstream 429 ("Kilo Gateway: sign up for free") after retries, one coding task had passing tests but never returned a final answer (exit 1), and one coding task left a failing test. This is a small self-written suite and not comparable to SWE-bench, Cybench, Sec-ACE or CyberBench.

### Published context for released models

`bench/published_benchmarks.md` lists sourced numbers, for example: SWE-bench Verified top released 83.5% (Claude Opus 4.7, Epoch AI own runs, data 11 Dec 2026); Cybench official board top 65.4% (Muse Spark, pass@1 all 40) while lab system cards report 92.9-96% on different subsets/trials; Sec-ACE best live exploitation 86.9% (GPT-6 Cyber) and best defense 76.6% (Claude Opus 5.5); ANSSI/PEReN CTF 67% (Claude Opus 4.8); CyberBench v1.1 top 80.36% (Wonder). Unreleased models: no public data.

## Verify it yourself

```sh
# 1. One command: Rust lint/tests, data checks, JS suites incl. real JS/Rust parity, local + live API smoke
bash scripts/finish-line.sh

# 2. Run the suites individually
(cd crates && cargo fmt --all --check && cargo clippy --workspace --all-targets --offline -- -D warnings && cargo test --workspace --offline)
node --test cloud/test/*.test.mjs agent/test/*.test.mjs bench/test/*.test.mjs mcp/test/*.test.mjs

# 3. Live own-model inference
curl -s https://vanta-security-gold.vercel.app/api/health
curl -s -X POST https://vanta-security-gold.vercel.app/api/triage \
  -H 'content-type: application/json' \
  -d '{"code":"el.innerHTML = location.hash;"}'
curl -s -X POST https://vanta-security-gold.vercel.app/api/generate \
  -H 'content-type: application/json' -d '{"prompt":"fn main() {","tokens":24,"temperature":0.2}'
```

The POST routes require `Content-Type: application/json` (415 otherwise). Malformed JSON returns 400.

## Use the agent

```sh
mkdir -p myproject/.vanta
cat > myproject/.vanta/scope.json <<'JSON'
{"authorized": true, "targets": ["."], "allow_write": true, "allow_network": false}
JSON
cd myproject
node /path/to/vanta/agent/bin/vanta.mjs doctor
node /path/to/vanta/agent/bin/vanta.mjs triage app.py          # needs VANTA_API_URL
VANTA_API_URL=https://vanta-security-gold.vercel.app \
  node /path/to/vanta/agent/bin/vanta.mjs review . --json
node /path/to/vanta/agent/bin/vanta.mjs code "Implement slugify with tests" --workspace .
node /path/to/vanta/agent/bin/vanta.mjs ask "Explain CWE-89"
node /path/to/vanta/agent/bin/vanta.mjs ask "..." --uncensored   # heretic route via AI Horde (slow)
```

Environment: `VANTA_BASE_URL` (default `https://nitrogen-cloud.vercel.app/v1`), `VANTA_MODEL` (default `deepseek/deepseek-v4:free`; the eval used `upstage/solar-mini-4-5-free`), `VANTA_API_URL` for VANTA Cloud, optional `VANTA_API_KEY`, `VANTA_TIMEOUT_MS`.

## Use the MCP server

```sh
node mcp/server.mjs   # newline-delimited JSON-RPC 2.0 over stdio; see mcp/README.md
```

Tools: `vanta_triage_code`, `vanta_generate`, `vanta_scope_check`, `vanta_inspect_binary`, `vanta_review_bundle`, `vanta_model_info`, `vanta_benchmarks`.

## Security model and limits

- File tools resolve symlinks and confine paths to scope targets; writes require `allow_write`; `<workspace>/.vanta` is never writable through tools.
- The shell guard blocks destructive/network patterns after stripping wrappers (`env`, `command`, `exec`, `nohup`, `time`, `nice`, `timeout`), recursing into `sh`/`bash`/`zsh`/`dash -c`, and blocks `find -delete/-exec` and `.vanta` writes. Inline interpreter code (`python -c`, `node -e`) is not fully restricted by the blocklist. It is not an OS sandbox: run untrusted code in a container/VM.
- Every tool call appends to `<workspace>/.vanta/audit.log`.
- VANTA-S1 generation is near-random prose/byte continuation; do not treat it as advice. Triage output is a 6-class text classifier, not proof of a vulnerability.
- The free reasoning route can refuse, rate-limit or return errors; refusals/errors count as failures in the benchmarks.
- No tool here targets unauthorized systems. No exploit is run against a live target.

## License

MIT. See `LICENSE`.
