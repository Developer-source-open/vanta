# 02: VANTA-S1 Rust model, trainer and CLI

**What to build:** A zero-dependency Rust crate `vanta-core` with the pinned byte-level transformer, AdamW trainer, classifier stage, checkpoint format, CLI subcommands, JS export and parity vectors.

**Blocked by:** 01 for real training (fixtures are enough for tests).

**Status:** ready-for-agent

- [ ] `cargo test` covers RMSNorm, attention, gradient check, checkpoint roundtrip, JSONL parsing, triage inference.
- [ ] `train` writes a checkpoint and metrics JSON with val bpb; `train-cls` writes combined checkpoint with accuracy and macro-F1.
- [ ] `generate`, `triage`, `export-js`, `parity`, `model-info` work.
- [ ] Local smoke run trains 20 steps on a small fixture under 60 seconds.
