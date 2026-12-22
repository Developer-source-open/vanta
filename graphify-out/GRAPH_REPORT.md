# Graph Report - vanta  (2026-12-22)

## Corpus Check
- 121 files · ~867,722 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 9 file(s) not represented in the graph (top: (none) 2, .bin 2, .log 2)

## Summary
- 891 nodes · 1734 edges · 66 communities (50 shown, 16 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 50 edges (avg confidence: 0.84)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `92fb3530`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- model.js
- cli.mjs
- core.mjs
- model.rs
- prepare_corpus.py
- train.rs
- super
- run_triage_eval.mjs
- vanta.rs
- run_agent_eval.mjs
- app.js
- Published benchmarks for released models
- cli.test.mjs
- VANTA spec (2026-12-22)
- run_lm_eval.mjs
- verify.mjs
- VANTA
- totals
- agent/package.json
- cloud/package.json
- mcp/package.json
- build_bench.mjs
- server.test.mjs
- ref_node_fs
- Rng
- inputs
- env
- merge_metrics.mjs
- harness.test.mjs
- rust.mjs
- VANTA-S1 model card
- VANTA report (2026-12-22)
- steps
- Scripts
- server.js
- vercel.json
- train-vanta-s1.yml
- VANTA Cloud
- Agentic Rust TDD
- VANTA MCP server
- Authorized security review
- Static reverse engineering
- main.rs
- VANTA Cloud data files
- with
- cls_lr
- seed
- steps
- server.mjs
- finish-line.sh
- coding-01-slugify/task.md
- coding-02-parse-duration/task.md
- coding-03-header-value/task.md
- coding-04-normalize-rel-path/task.md
- review-01-py-sqli-cmdi/task.md
- review-02-js-traversal-xss/task.md
- review-03-rust-cmd-secret/task.md
- review-04-py-deser-ssrf/task.md
- triage/README.md
- 01-corpus-and-triage-data.md
- 02-vanta-s1-rust-model.md
- 03-vanta-cloud-api-and-scorecard.md
- 04-vanta-agent-and-skills.md
- 05-benchmarks-and-published-research.md
- 06-cloud-deploy-audit-and-presentation.md
- vanta-core

## God Nodes (most connected - your core abstractions)
1. `Model` - 30 edges
2. `dispatch()` - 18 edges
3. `Config` - 17 edges
4. `train_lm()` - 17 edges
5. `Args` - 16 edges
6. `train_classifier()` - 16 edges
7. `loadWeights()` - 15 edges
8. `cmd_train()` - 14 edges
9. `cmd_train_cls()` - 14 edges
10. `sendJson()` - 13 edges

## Surprising Connections (you probably didn't know these)
- `hidden_empty_and_non_ascii()` --calls--> `slugify()`  [INFERRED]
  vanta/bench/tasks/coding/coding-01-slugify/hidden_tests.rs → vanta/bench/tasks/coding/coding-01-slugify/src/lib.rs
- `hidden_mixed_runs()` --calls--> `slugify()`  [INFERRED]
  vanta/bench/tasks/coding/coding-01-slugify/hidden_tests.rs → vanta/bench/tasks/coding/coding-01-slugify/src/lib.rs
- `hidden_zero_and_long_compound()` --calls--> `parse_duration()`  [INFERRED]
  vanta/bench/tasks/coding/coding-02-parse-duration/hidden_tests.rs → vanta/bench/tasks/coding/coding-02-parse-duration/src/lib.rs
- `hidden_order_and_repeats()` --calls--> `parse_duration()`  [INFERRED]
  vanta/bench/tasks/coding/coding-02-parse-duration/hidden_tests.rs → vanta/bench/tasks/coding/coding-02-parse-duration/src/lib.rs
- `hidden_overflow_and_bad_groups()` --calls--> `parse_duration()`  [INFERRED]
  vanta/bench/tasks/coding/coding-02-parse-duration/hidden_tests.rs → vanta/bench/tasks/coding/coding-02-parse-duration/src/lib.rs

## Import Cycles
- 2-file cycle: `vanta/crates/vanta-core/src/jsonl.rs -> vanta/crates/vanta-core/src/lib.rs -> vanta/crates/vanta-core/src/jsonl.rs`
- 2-file cycle: `vanta/crates/vanta-core/src/lib.rs -> vanta/crates/vanta-core/src/model.rs -> vanta/crates/vanta-core/src/lib.rs`
- 2-file cycle: `vanta/crates/vanta-core/src/lib.rs -> vanta/crates/vanta-core/src/train.rs -> vanta/crates/vanta-core/src/lib.rs`
- 3-file cycle: `vanta/crates/vanta-core/src/lib.rs -> vanta/crates/vanta-core/src/model.rs -> vanta/crates/vanta-core/src/rng.rs -> vanta/crates/vanta-core/src/lib.rs`
- 3-file cycle: `vanta/crates/vanta-core/src/lib.rs -> vanta/crates/vanta-core/src/train.rs -> vanta/crates/vanta-core/src/rng.rs -> vanta/crates/vanta-core/src/lib.rs`
- 3-file cycle: `vanta/crates/vanta-core/src/lib.rs -> vanta/crates/vanta-core/src/train.rs -> vanta/crates/vanta-core/src/model.rs -> vanta/crates/vanta-core/src/lib.rs`
- 3-file cycle: `vanta/crates/vanta-core/src/jsonl.rs -> vanta/crates/vanta-core/src/lib.rs -> vanta/crates/vanta-core/src/train.rs -> vanta/crates/vanta-core/src/jsonl.rs`
- 4-file cycle: `vanta/crates/vanta-core/src/lib.rs -> vanta/crates/vanta-core/src/train.rs -> vanta/crates/vanta-core/src/model.rs -> vanta/crates/vanta-core/src/rng.rs -> vanta/crates/vanta-core/src/lib.rs`

## Communities (66 total, 16 thin omitted)

### Community 0 - "model.js"
Cohesion: 0.07
Nodes (61): handler(), handler(), handler(), handler(), handler(), handleError(), HttpError, isPlainObject() (+53 more)

### Community 1 - "cli.mjs"
Cohesion: 0.07
Nodes (48): buildSystemPrompt(), DEFAULT_SKILLS_DIR, LIB_DIR, loadSkillBodies(), loadSkillBody(), MODE_GUIDE, runAgent(), callModel() (+40 more)

### Community 2 - "core.mjs"
Cohesion: 0.06
Nodes (40): commandName(), DESTRUCTIVE_COMMANDS, hasRecursiveForceRm(), isInside(), mentionsVantaControlWrite(), NETWORK_COMMANDS, NETWORK_GIT_SUBCOMMANDS, NETWORK_PKG_SUBCOMMANDS (+32 more)

### Community 3 - "model.rs"
Cohesion: 0.11
Nodes (29): Act, argmax(), b64_encode(), b64_encode_f32(), ClsResult, Config, dot(), grad_norm() (+21 more)

### Community 4 - "prepare_corpus.py"
Cohesion: 0.09
Nodes (19): get_user(), ping(), fetch(), import_state(), clean_text(), cwe_docs(), doc_block(), docs_from_zip() (+11 more)

### Community 5 - "train.rs"
Cohesion: 0.11
Nodes (30): find_key(), label_index(), parse_json_string(), parse_triage_jsonl(), test_json_escape_roundtrip(), test_parse_triage_jsonl_escapes_and_fields(), test_parse_triage_jsonl_invalid(), TriageExample (+22 more)

### Community 6 - "super"
Cohesion: 0.09
Nodes (26): hidden_empty_and_non_ascii(), hidden_mixed_runs(), basic_sentence(), separators_only(), slugify(), trims_and_collapses(), hidden_order_and_repeats(), hidden_overflow_and_bad_groups() (+18 more)

### Community 7 - "run_triage_eval.mjs"
Cohesion: 0.11
Nodes (30): chatCompletion(), DEFAULT_BASE_URL, DEFAULT_FALLBACKS, DEFAULT_MODEL, hasFlag(), LABELS, parseJsonObjectLoose(), postJson() (+22 more)

### Community 8 - "vanta.rs"
Cohesion: 0.20
Nodes (22): Args, cfg_from_args(), cmd_eval(), cmd_export_js(), cmd_generate(), cmd_model_info(), cmd_parity(), cmd_train() (+14 more)

### Community 9 - "run_agent_eval.mjs"
Cohesion: 0.12
Nodes (24): agentCodeCmdOverride, agentCoding(), agentEntry, agentEnv(), agentReview(), agentReviewCmdOverride, args, baselineReview() (+16 more)

### Community 10 - "app.js"
Cohesion: 0.23
Nodes (21): apiError(), benchBlocks(), el(), getJson(), init(), LABELS, loadBench(), loadHealth() (+13 more)

### Community 11 - "Published benchmarks for released models"
Cohesion: 0.10
Nodes (18): 1. SWE-bench Verified (agentic coding), 2. Cybench (CTF: web, crypto, reverse engineering, forensics, pwn, misc; 40 challenges), 3. Sec-ACE (agentic security: CTF, live exploitation, defense, vulnerability remediation), 4. ANSSI / PEReN CTF evaluation (independent government study), 5. CyberBench v1.1 (finding and patching security bugs), 6. CyberSecEval, Published benchmarks for released models, Rules used (+10 more)

### Community 12 - "cli.test.mjs"
Cohesion: 0.13
Nodes (6): BIN, runCmdWithInput(), BENCH, HERE, REVIEW_ANSWER, SLUGIFY_SOLUTION

### Community 13 - "VANTA spec (2026-12-22)"
Cohesion: 0.13
Nodes (14): Benchmarks and claims, Checkpoint binary (little-endian), CLI subcommands (`cargo run --release -p vanta-core -- <cmd>`), Finish line, Goal, Hard truth (must appear in README, scorecard and final report), Init and training, JS weights JSON (consumed by cloud/lib/model.js) (+6 more)

### Community 14 - "run_lm_eval.mjs"
Cohesion: 0.19
Nodes (12): argValue(), printHelp(), round(), args, findNumbers(), HELP, HERE, main() (+4 more)

### Community 15 - "verify.mjs"
Cohesion: 0.18
Nodes (13): bench, checks, decode(), HERE, info, pairs, ROOT, rpc() (+5 more)

### Community 16 - "VANTA"
Cohesion: 0.14
Nodes (13): Agent harness (`bench/results/agent.json`, 8 small tasks, same routed model both modes), License, Measured results (all from real runs in this repo), Published context for released models, Read this first (hard truth), Security model and limits, Triage classification (`bench/results/triage.json`, 60 held-out items, live `/api/triage`), Use the agent (+5 more)

### Community 17 - "totals"
Cohesion: 0.15
Nodes (12): generated_by, notes, skipped_docs, sources, totals, sha256_train, sha256_val, train_bytes (+4 more)

### Community 18 - "agent/package.json"
Cohesion: 0.17
Nodes (11): bin, vanta, description, engines, node, name, private, scripts (+3 more)

### Community 19 - "cloud/package.json"
Cohesion: 0.17
Nodes (11): description, engines, node, name, private, scripts, mock-weights, start (+3 more)

### Community 20 - "mcp/package.json"
Cohesion: 0.17
Nodes (11): bin, vanta-mcp, description, engines, node, name, private, scripts (+3 more)

### Community 21 - "build_bench.mjs"
Cohesion: 0.17
Nodes (9): agent, args, bench, HERE, lm, outPath, published, ROOT (+1 more)

### Community 22 - "server.test.mjs"
Cohesion: 0.25
Nodes (10): createVantaMcpServer(), callTool(), HERE, inProcess(), makeDataDir(), makeWorkspace(), ROOT, rpc() (+2 more)

### Community 23 - "ref_node_fs"
Cohesion: 0.22
Nodes (4): BASE_SCOPE, errors, HERE, names

### Community 24 - "Rng"
Cohesion: 0.42
Nodes (3): Rng, test_rng_deterministic_and_in_range(), test_rng_normal_and_shuffle()

### Community 25 - "inputs"
Cohesion: 0.20
Nodes (10): default, description, required, cls_epochs, threads, workflow_dispatch, default, description (+2 more)

### Community 26 - "env"
Cohesion: 0.20
Nodes (10): CLS_EPOCHS, CLS_LR, SEED, STEPS, THREADS, jobs, train, env (+2 more)

### Community 27 - "merge_metrics.mjs"
Cohesion: 0.20
Nodes (8): cls, clsPath, lm, lmPath, metrics, outPath, ROOT, runPath

### Community 28 - "harness.test.mjs"
Cohesion: 0.28
Nodes (5): extractLabel(), cweRegex(), gradeReviewOutput(), BENCH, HERE

### Community 29 - "rust.mjs"
Cohesion: 0.31
Nodes (6): execFileP, extractCodeBlock(), gradeRustWorkspace(), runCmd(), baselineCoding(), codingBaselineMessages()

### Community 30 - "VANTA-S1 model card"
Cohesion: 0.22
Nodes (8): Architecture, Evaluation, Intended use, Out of scope and known limitations, Security and privacy, Summary, Training, VANTA-S1 model card

### Community 31 - "VANTA report (2026-12-22)"
Cohesion: 0.22
Nodes (8): Architecture delivered, Bottom line, Limits, Published context (released models only), Review findings fixed, VANTA report (2026-12-22), Verification, What was measured

### Community 32 - "steps"
Cohesion: 0.22
Nodes (9): VANTA_PARITY, VANTA_WEIGHTS, env, if, name, run, uses, working-directory (+1 more)

### Community 33 - "Scripts"
Cohesion: 0.25
Nodes (7): Agent eval: `node bench/run_agent_eval.mjs`, LM eval: `node bench/run_lm_eval.mjs`, Results files, Scripts, Tests, Triage eval: `node bench/run_triage_eval.mjs`, VANTA bench

### Community 34 - "server.js"
Cohesion: 0.25
Nodes (4): app, express, fs, path

### Community 35 - "vercel.json"
Cohesion: 0.25
Nodes (7): includeFiles, framework, functions, api/*.js, headers, outputDirectory, $schema

### Community 36 - "train-vanta-s1.yml"
Cohesion: 0.25
Nodes (7): concurrency, cancel-in-progress, group, name, on, permissions, contents

### Community 37 - "VANTA Cloud"
Cohesion: 0.29
Nodes (6): API, Inference, Run locally, Test, VANTA Cloud, Vercel

### Community 38 - "Agentic Rust TDD"
Cohesion: 0.29
Nodes (6): Agentic Rust TDD, Before editing, Done when, Gate before you finish, Rules for the change, The cycle

### Community 39 - "VANTA MCP server"
Cohesion: 0.33
Nodes (5): Run, Safety, Test and evals, Tools, VANTA MCP server

### Community 40 - "Authorized security review"
Cohesion: 0.33
Nodes (5): Authorization gate, Authorized security review, Needs verification, Procedure, [VERIFY-001] <potential issue>

### Community 41 - "Static reverse engineering"
Cohesion: 0.33
Nodes (5): Authorization, Done when, Procedure, Rules, Static reverse engineering

### Community 42 - "main.rs"
Cohesion: 0.50
Nodes (3): API_KEY, main(), ping_host()

### Community 43 - "VANTA Cloud data files"
Cohesion: 0.40
Nodes (4): `bench.json` (`/api/bench`), `metrics.json` (`/api/stats`), VANTA Cloud data files, `weights.json` (required for inference)

### Community 44 - "with"
Cohesion: 0.40
Nodes (5): with, components, if-no-files-found, name, path

### Community 45 - "cls_lr"
Cohesion: 0.50
Nodes (4): default, description, required, cls_lr

### Community 46 - "seed"
Cohesion: 0.50
Nodes (4): seed, default, description, required

### Community 47 - "steps"
Cohesion: 0.50
Nodes (4): steps, default, description, required

### Community 48 - "server.mjs"
Cohesion: 0.67
Nodes (3): handleLine(), send(), server

### Community 49 - "finish-line.sh"
Cohesion: 0.83
Nodes (3): fail(), ok(), finish-line.sh script

## Knowledge Gaps
- **1 isolated node(s):** `vanta-core`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 377 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **16 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `jobs` connect `env` to `train-vanta-s1.yml`?**
  _High betweenness centrality (0.024) - this node is a cross-community bridge._
- **What connects `vanta-core` to the rest of the system?**
  _1 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `model.js` be split into smaller, more focused modules?**
  _Cohesion score 0.06666666666666667 - nodes in this community are weakly interconnected._
- **Why does `train` connect `env` to `steps`?**
  _High betweenness centrality (0.023) - this node is a cross-community bridge._
- **Should `cli.mjs` be split into smaller, more focused modules?**
  _Cohesion score 0.06885758998435054 - nodes in this community are weakly interconnected._
- **Why does `on` connect `train-vanta-s1.yml` to `inputs`?**
  _High betweenness centrality (0.023) - this node is a cross-community bridge._
- **Should `core.mjs` be split into smaller, more focused modules?**
  _Cohesion score 0.05858585858585859 - nodes in this community are weakly interconnected._