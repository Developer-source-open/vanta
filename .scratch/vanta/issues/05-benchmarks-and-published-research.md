# 05: Benchmarks and published comparisons

**What to build:** Reproducible eval scripts and results for VANTA-S1 (held-out bpb, triage accuracy vs frontier prompt vs majority), for the agent harness (baseline vs VANTA agent on Rust TDD and security-review tasks), and a sourced table of published benchmark numbers for released models.

**Blocked by:** 01, 02, 03, 04 for live runs; harness can start now.

**Status:** ready-for-agent

- [ ] `bench/results/lm.json`, `triage.json`, `agent.json` produced from actual runs.
- [ ] Every number has n, date, model id and command in the JSON.
- [ ] `bench/published_benchmarks.md` cites source URLs and access dates; unreleased models marked no public data.
- [ ] `bench/report.md` states plainly that VANTA-S1 is not competitive with frontier models.
