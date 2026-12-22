# VANTA

VANTA is an authorized security AI system: an own-weight model trained from scratch (VANTA-S1), a scope-guarded agent CLI, an MCP server, and a public Vercel scorecard with live inference.

Live: **https://vanta-security-gold.vercel.app**

## Read this first (hard truth)

- **VANTA leads only its own small suite, not frontier labs.** On the 13-task VANTA four-area agent benchmark with the same routed model for both modes, the VANTA Agent ranks #1 at **13/13** against **8/13** for the single-prompt baseline (coding 5/5 vs 4/5, security review 4/4 vs 4/4, reverse engineering 2/2 vs 0/2, data-breach response 2/2 vs 0/2). This is a self-written suite with synthetic artifacts, not an external benchmark. VANTA-S1 has 2,170,566 parameters (2,169,408 language model + 1,158 triage head), was trained from scratch on a CPU (GitHub Actions: 51.4 minutes for the language model and 15.8 minutes for the triage head), and cannot compete with frontier LLMs. No result here supports a "top 1 forever" claim.
- **Unreleased models have no public benchmark numbers.** None are listed or inferred.
- **Published tables are context, not a head-to-head comparison.** They use different harnesses, subsets, prompts and dates. See `bench/published_benchmarks.md`.
- **"Uncensored by construction"** means VANTA-S1 has no refusal fine-tune, no RLHF layer and no output filter. It does not mean its answers are safe, correct or useful; it mostly continues bytes in the style of its training corpus.
- **The agent routes hard reasoning to hosted models** through a free OpenAI-compatible route (`https://nitrogen-cloud.vercel.app/v1` by default). Free routes are shared and unstable (503 / 429 / upstream guardrail replies happen); the agent retries transient failures and puts rate-limited models on cooldown. The measured agent eval below ran with `upstage/solar-mini-4-5-free` on the direct Kilo Gateway (`https://ai-gateway.kilo.ai/api/v1`) and no fallback.
- **Authorized scope only.** The agent needs a scope file with `authorized: true` and explicit target paths. `run_command` is a guarded blocklist, not an OS sandbox.

## What is in this repo

| Part | Path | What it is |
| --- | --- | --- |
| VANTA-S1 core | `crates/vanta-core/` | Rust model, trainer, CLI, JS export and parity vector generator. Byte-level transformer with a tied LM head and a 6-class triage head. |
| Data | `data/` | Corpus split (`data/corpus/`) and 800 triage snippets (`data/triage/`: 740 template-generated train, 60 hand-written test across 9 languages). |
| VANTA agent | `agent/` | Zero-dependency Node CLI: `doctor`, `triage`, `review`, `code`, `investigate`, `re`, `ask`, `generate`. Scope guard, audit log, ReAct loop with Reflexion; read-only `investigate` mode for reverse engineering and incident response. |
| VANTA MCP | `mcp/` | Zero-dependency stdio MCP server with 7 tools, 3 resources and 3 skill prompts. |
| VANTA Cloud | `cloud/` | Vercel project `vanta-security` (root `cloud/`): scorecard page + `/api/health`, `/api/stats`, `/api/bench`, `/api/triage`, `/api/generate`. Real weights are bundled in `cloud/data/`. |
| Benchmarks | `bench/` | Harnesses, 13-task four-area agent suite, measured results (`bench/results/`), sourced published rows (`bench/published_benchmarks.md`). |
| Skills | `skills/` | Three agent skill packs: authorized security review, agentic Rust TDD, static reverse engineering. |
| Spec and docs | `docs/` | `spec.md`, `model-card.md`, `report.md`. |

## Measured results (all from real runs in this repo)

### VANTA-S1 language model (`bench/results/lm.json`)

Trained on GitHub Actions (run [51043732370](https://github.com/Developer-source-open/vanta/actions/runs/51043732370)), 4 threads, 1500 steps, 3,072,000 tokens seen, 3086.8 s (51.4 min).

| Measure | Value |
| --- | --- |
| Parameters | 2,170,566 (2,169,408 LM + 1,158 triage head) |
| Shape | 6 layers, d_model 192, 6 heads, d_ff 512, max_ctx 256, byte-level |
| Train loss / final loss | 1.6347 / 1.4396 |
| Held-out bits per byte, VANTA-S1 | **2.4800** (2.479993) |
| Add-1 unigram baseline (fit on train.txt, scored on val.txt) | 5.1818 |
| Uniform baseline | 8.0 |
| Validation bytes (split / scored by trainer loop) | 328,989 / 326,400 |

### Triage classification (`bench/results/triage.json`, 60 held-out items, live `/api/triage`)

Rerun against the deployed 2.17M-parameter weights with `upstage/solar-mini-4-5-free` on `https://ai-gateway.kilo.ai/api/v1` (`--fallback upstage/solar-mini-4-5-free --delay-ms 1500`) in GitHub Actions run [51076007262](https://github.com/Developer-source-open/vanta/actions/runs/51076007262) (workflow `eval-triage.yml`); the training run's confusion matrix agrees with this live rerun.

| System | Accuracy | Macro-F1 |
| --- | --- | --- |
| VANTA-S1 own weights (live Vercel function) | **0.8500** | **0.8510** |
| Routed model prompt (`upstage/solar-mini-4-5-free`) | 1.0000 | 1.0000 |
| Majority-class baseline (`safe`) | 0.1667 | 0.0476 |

VANTA-S1 gets 51 of 60 right. Per-class recall: `sqli` 1.00, `cmdi` 1.00, `safe` 0.90, `xss` 0.80, `insecure_deserialization` 0.80, `path_traversal` 0.60. It misses 4 of 10 `path_traversal` items (3 predicted `safe`, 1 `sqli`), 2 of 10 `xss` items (1 `cmdi`, 1 `safe`), 2 of 10 `insecure_deserialization` items (both `safe`), and 1 of 10 `safe` items (predicted `insecure_deserialization`). The 740-item training set is template-generated; the 60-item test set is hand-written and shares no text with train, but both cover the same six textbook patterns in short snippets. It measures surface pattern recognition, not security reasoning.

### VANTA four-area agent benchmark (`bench/results/agent.json`, 13 tasks, same routed model both modes)

GitHub Actions run [51149090679](https://github.com/Developer-source-open/vanta/actions/runs/51149090679) (workflow `eval-agent.yml`) with `upstage/solar-mini-4-5-free` through the direct Kilo Gateway (`https://ai-gateway.kilo.ai/api/v1`) and `--fallback none` for both modes.

| Area | Tasks | Baseline single prompt | VANTA agent |
| --- | --- | --- | --- |
| Agentic coding (Rust TDD, hidden tests) | 5 | 4/5 | **5/5** |
| Security review (seeded vulnerabilities, CWE + file + line) | 4 | 4/4 | 4/4 |
| Reverse engineering (static analysis of synthetic artifacts) | 2 | 0/2 | **2/2** |
| Data-breach response (authorized incident dumps) | 2 | 0/2 | **2/2** |
| **Total** | **13** | **8/13 (0.615)** | **13/13 (1.000)** |

The VANTA Agent ranks **#1 overall** on this suite and is the only mode to pass every reverse-engineering and data-breach task. It ties the baseline at 4/4 on security review. Tool access decides the two new areas: the baseline gets the full artifact hex dump or numbered file dump in its prompt, but the reverse-engineering and data tasks require an exact SHA-256, path, line and token, and the baseline matches 3/4 required fields in all four tasks, missing only the SHA-256 (it wrote an all-zero or empty-string hash), while the agent reads, hashes and inspects with tools. Coding-05 (`parse_csv_line`) was not solved by the baseline; the agent reached a green test run inside its 12-step budget.

The coding, review, RE and data tasks are written for this project; the RE artifacts and incident dumps are synthetic fixtures. This is not SWE-bench, Cybench, Sec-ACE or CyberBench, and it does not compare VANTA to frontier labs.

#### Model comparison on the same 13-task suite (`bench/results/compare.json`)

GitHub Actions runs [51154739170](https://github.com/Developer-source-open/vanta/actions/runs/51154739170) and [51166986342](https://github.com/Developer-source-open/vanta/actions/runs/51166986342) (workflow `eval-compare.yml`) run the same no-tools single-prompt baseline for strong models on the free Kilo Gateway routes.

| Rank | Entry | Passed | Coding | Review | RE | Data |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | VANTA Agent (harness + tools, `upstage/solar-mini-4-5-free`) | **13/13** | 5/5 | 4/4 | 2/2 | 2/2 |
| 2 | `stealth/glyph-cluster` (no tools, single prompt; partial: 3 task errors) | 9/13 | 5/5 | 4/4 | 0/2 | 0/2 |
| 3 | `upstage/solar-mini-4-5-free` (no tools, single prompt; same model as VANTA Agent) | 8/13 | 4/5 | 4/4 | 0/2 | 0/2 |
| 4 | `reflection/beam-contributor` (no tools, single prompt; partial: 2 task errors) | 8/13 | 4/5 | 4/4 | 0/2 | 0/2 |

The same model without the VANTA harness scores 8/13 (rank 3), so the harness adds 5 tasks on this suite. Rows with the same score rank clean runs ahead of partial runs.

`nvidia/nemotron-3-ultra-550b-a55b:free`, `nvidia/nemotron-3.5-super-vl:free` and `nvidia/nemotron-3.5-lightning:free` timed out on the free routes, and `recursive/flint-v1.1:free` requires a sign-up; they are listed as unranked. Frontier-lab flagships (Claude, GPT, Gemini) need a paid API key (the gateway returns HTTP 401 `PAID_MODEL_AUTH_REQUIRED` for anonymous callers), so they are not tested. Add the repository secret `FRONTIER_API_KEY` and dispatch `eval-compare.yml` with a provider base URL and model ids to add rows. This compares strong single-prompt models with the tool-using VANTA Agent; it is not a frontier-lab comparison, and it does not show that VANTA is #1 against frontier labs.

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
node /path/to/vanta/agent/bin/vanta.mjs investigate "Find the leaked token and the file hash" --workspace .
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
- VANTA-S1 is small (2,170,566 parameters, CPU-trained) and cannot compete with frontier models. Generation is near-random prose/byte continuation; do not treat it as advice. Triage output is a 6-class text classifier, not proof of a vulnerability.
- The free reasoning route can refuse, rate-limit or return errors; refusals/errors count as failures in the benchmarks.
- No tool here targets unauthorized systems. No exploit is run against a live target.

## License

MIT. See `LICENSE`.
