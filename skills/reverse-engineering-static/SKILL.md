---
name: reverse-engineering-static
description: Performs static reverse engineering of local binaries, packages, firmware and scripts on authorized artifacts using metadata, hashing, magic bytes, strings, headers and model analysis. Use for crackmes, CTF binaries, unknown files, format identification, behavior explanation and next-step triage without executing the target.
---

# Static reverse engineering

Explain an authorized artifact from its bytes without running it. Every claim comes from evidence you can cite, or it is marked unknown.

## Authorization

Analyze only artifacts inside the authorized workspace targets. If asked to inspect something outside scope, stop and name the limit. Static inspection only: do not execute the artifact unless the task explicitly authorizes execution inside the scope.

## Procedure

1. **Fingerprint.** Run `inspect_binary` on the target. Record size, SHA-256, magic bytes, detected kind (ELF, Mach-O, PE, ZIP, script, text, WebAssembly, and so on) and printable ratio.
2. **Inventory readable evidence.** Read the strings sample for URLs, file paths, format strings, error messages, symbol and section names, compiler or packer markers. For scripts or text configs, use `read_file` and `search` before forming a theory.
3. **Form hypotheses and test them against evidence.** Connect each observation to a concrete claim: what the format is, which language or toolchain produced it, whether it is packed or stripped, which inputs it likely reads. Note where each claim comes from.
4. **Name the next static checks.** Suggest the smallest next inspection that would resolve each unknown (for example section headers, imports, disassembly around a referenced string, archive member listing). Keep the list short and specific to this artifact.
5. **Separate what you know from what you infer.**

```markdown
### Observations
- <byte-level fact with offset, string or hash>

### Inferences
- <claim> — supported by <observation>

### Unknowns
- <open question> — next check: <specific static step>
```

## Rules

- Prefer exact values: offsets, hex prefixes, full hashes, verbatim strings.
- Packed, encrypted or stripped files hide structure. Say so and list the unknown instead of guessing.
- Do not claim a behavior was observed at runtime from static bytes alone.

## Done when

The report lists the fingerprint, the readable evidence, the inferences tied to that evidence, and the remaining unknowns with next static checks (or states plainly that no further structure was found).
