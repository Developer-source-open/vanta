# 01: Training corpus and triage dataset

**What to build:** A reproducible security/RE/code text corpus split into `train.txt` and `val.txt` with a provenance manifest, plus a 6-class triage dataset (`train.jsonl`, `test.jsonl`) with a hand-curated held-out test set.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Corpus in `data/corpus/` totals 2-8 MB, ASCII-safe UTF-8, from public sources with license notes.
- [ ] `val.txt` holds out whole documents/sources so it is not seen in training.
- [ ] `MANIFEST.json` lists source, URL or path, license, bytes, sha256, split.
- [ ] Triage labels are exactly `sqli`, `xss`, `cmdi`, `path_traversal`, `insecure_deserialization`, `safe`.
- [ ] Test set has 10 hand-written snippets per class (60 total), no template overlap with train, snippets <= 160 bytes where possible.
- [ ] Train set has >= 100 generated/curated snippets per class.
