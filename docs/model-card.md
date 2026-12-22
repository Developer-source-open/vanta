# VANTA-S1 model card

## Summary

VANTA-S1 is a small byte-level transformer with two heads on one backbone, trained from random initialization in Rust on a CPU. It is the own-weight part of VANTA. It has **2,170,566 parameters** (2,169,408 in the language model and 1,158 in the triage head) and is **not** a frontier model. It cannot compete with frontier LLMs.

- Weights: `artifacts/vanta-s1.bin` (Rust checkpoint), `artifacts/vanta-s1-lm.bin` (LM-only checkpoint), `cloud/data/weights.json` (base64 f32le for JS; the training workflow exports it to `artifacts/weights.json` and copies that file here).
- Training run: GitHub Actions run [51043732370](https://github.com/Developer-source-open/vanta/actions/runs/51043732370), `ubuntu-latest` Linux X64 (GitHub Actions 1000000152), 4 threads, seed 1337, 2026-12-22T11:17:43Z to 2026-12-22T12:29:00Z.
- License: MIT.

## Architecture

| Field | Value |
| --- | --- |
| Tokenizer | Byte-level (token id = byte value, vocab 256) |
| Layers | 6 pre-norm residual transformer blocks |
| d_model | 192 |
| Heads | 6 (head dim 32), causal self-attention |
| FFN | ReLU, d_ff 512 |
| Max context | 256 bytes |
| Positions | Learned `pos_emb[256][192]` |
| Normalization | RMSNorm, eps 1e-5 |
| LM head | Tied to `tok_emb` |
| Triage head | Mean-pooled final normed state -> linear (6 classes) |
| Labels | `sqli, xss, cmdi, path_traversal, insecure_deserialization, safe` |
| Params | 2,169,408 (LM) / 2,170,566 (with triage head) |

Generation matches JS and Rust: keep the most recent bytes while leaving room for the requested new tokens (`room = max(1, max_ctx - tokens)`), never exceed `max_ctx`, stop at `max_ctx`.

## Training

| Stage | Recipe | Measured outcome |
| --- | --- | --- |
| Language model | AdamW, lr 3e-3 cosine to 10%, warmup 100, betas (0.9, 0.95), eps 1e-8, weight decay 0.01 on embeddings and matrices only, grad-norm clip 1.0; batch 16 x 128 bytes; 1500 steps; seed 1337 | train loss 1.6347, final loss 1.4396, held-out **val bpb 2.4800** (2.479993) over 326,400 scored bytes (full val split 328,989 bytes; baselines scored on val.txt: add-1 unigram fit on train.txt 5.1818, uniform 8.0), 3086.8 s (51.4 min) |
| Triage | Start from LM checkpoint, add classifier head, train all params, AdamW lr 2e-3, 20 epochs, batch 16, seed 1337 | train acc 1.0000, test acc **0.8500**, macro-F1 **0.8510**, 60 held-out items, 945.9 s (15.8 min) |

Corpus: `data/corpus/train.txt` (6,287,069 bytes) and `val.txt` (328,989 bytes), assembled from project-authored security/RE/code text. Triage data: `data/triage/` (800 snippets: 740 template-generated train, 60 hand-written test across 9 languages, 10 per class; template-generated training data teaches surface patterns).

Training logs: the reported figure is the final full held-out evaluation (2.479993) at step 1500, not an intermediate estimate.

## Intended use

- Demonstration of an end-to-end own-weight training, export, deployment and parity pipeline.
- Live code triage demo (`POST /api/triage`) and byte continuation demo (`POST /api/generate`) in VANTA Cloud.
- Triage tool inside VANTA Agent and the VANTA MCP server.

## Out of scope and known limitations

- Not a general assistant, not a coding model, not a security reasoner, not comparable to frontier LLMs. With 2.17M parameters trained on CPU it cannot compete with frontier systems.
- Generation quality is very low: 2.17M parameters and 1500 CPU steps produce mostly byte-level continuation artifacts, not reliable text.
- Triage is a 6-class pattern classifier on short snippets (<=2000 bytes); it can be fooled and is not proof of vulnerability. Per-class recall on the held-out set: `path_traversal` 0.60, `xss` 0.80, `insecure_deserialization` 0.80, `safe` 0.90, `sqli` 1.00, `cmdi` 1.00 (51/60 correct).
- Train (740 template-generated) and test (60 hand-written, no shared text, 9 languages, 10 per class) are separate sets, but both cover the same six textbook patterns in short snippets; scores likely overstate performance on real-world code.
- "Uncensored by construction": no refusal fine-tune, no RLHF, no output filter. It has no concept of authorization or safety.
- The full validation split is 328,989 bytes; the trainer's val loop scored 326,400 bytes (a multiple of the 128-byte window); baselines in `bench/results/lm.json` cover all 328,989 bytes. The difference is 0.8% of the split.

## Evaluation

- `bench/results/lm.json`: held-out bits-per-byte vs uniform and add-1 unigram (fit on `data/corpus/train.txt`) scored on the val split.
- `bench/results/triage.json`: 60-item test set, live Vercel `/api/triage` for own weights, routed model prompt, majority baseline.
- JS/Rust parity test (`cloud/test/parity.test.mjs`): 5 generation vectors (including a 408-byte prompt over `max_ctx=256`) and 6 triage vectors; max logit difference 8.12e-6, max probability difference 4.14e-7, greedy tokens identical.

## Security and privacy

- API requests are not logged; bodies are bounded (16 KiB generate, 8 KiB triage) and must be JSON. Malformed JSON returns 400 on local and Vercel.
- No personal data was used; corpus and triage data are project-authored.
