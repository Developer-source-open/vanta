# 03: VANTA Cloud API and scorecard

**What to build:** A zero-dependency Vercel project in `cloud/` that runs VANTA-S1 inference in Node, serves health/stats/generate/triage endpoints, and shows a branded scorecard page with live demo, model card and measured numbers.

**Blocked by:** 02 for real weights (mock weights are fine for tests).

**Status:** ready-for-agent

- [ ] JS transformer gives the same greedy ids and triage probabilities as Rust parity vectors.
- [ ] API handlers validate input, cap tokens and body size, and return actionable errors.
- [ ] Scorecard page works on desktop and phone, shows limits and real numbers from data files.
- [ ] `node --test cloud/test/*.test.mjs` passes.
