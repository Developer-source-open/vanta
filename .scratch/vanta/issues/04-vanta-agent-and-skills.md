# 04: VANTA Agent CLI and skills

**What to build:** A zero-dependency Node CLI in `agent/` with scope guard, audit log, provider routes (Nitrogen Cloud, uncensored route, own model API), ReAct/Reflexion loop, tools, and skill packs in `skills/`.

**Blocked by:** None for build and mock tests; 03 for live own-model calls.

**Status:** ready-for-agent

- [ ] Scope guard denies out-of-scope paths, writes without `allow_write`, network commands without `allow_network`, and destructive shell patterns.
- [ ] Agent loop handles JSON actions, tool errors, step limit and final answers; tests pass with a mock provider.
- [ ] Commands: `doctor`, `triage`, `review`, `code`, `re`, `ask` exist and print usage.
- [ ] `skills/authorized-security-review`, `skills/agentic-rust-tdd`, `skills/reverse-engineering-static` exist with trigger-focused descriptions.
- [ ] `node --test agent/test/*.test.mjs` passes.
