# VANTA-S1 model card

## Summary

VANTA-S1 is a small byte-level transformer with two heads on one backbone, trained from random initialization in Rust on a CPU. It is the own-weight part of VANTA. It has **389,926 parameters** and is **not** a frontier model.

- Weights: `artifacts/vanta-s1.bin` (Rust checkpoint), `artifacts/vanta-s1-lm.bin` (LM-only checkpoint), `cloud/data/weights.json` (base64 f32le for JS; the training workflow exports it to `artifacts/weights.json` and copies that file here).
- Training run: GitHub Actions run [50954498006](https://github.com/Developer-source-open/vanta/actions/runs/50954498006), `ubuntu-latest` Linux X64, 4 threads, 2026-12-22 02:30:30Z to 02:43:14Z.
- License: MIT.

## Architecture

| Field | Value |
| --- | --- |
| Tokenizer | Byte-level (token id = byte value, vocab 256) |
| Layers | 4 pre-norm residual transformer blocks |
| d_model | 96 |
| Heads | 4 (head dim 24), causal self-attention |
| FFN | ReLU, d_ff 256 |
| Max context | 192 bytes |
| Positions | Learned `pos_emb[192][96]` |
| Normalization | RMSNorm, eps 1e-5 |
| LM head | Tied to `tok_emb` |
| Triage head | Mean-pooled final normed state -> linear (6 classes) |
| Labels | `sqli, xss, cmdi, path_traversal, insecure_deserialization, safe` |
| Params | 389,344 (LM) / 389,926 (with triage head) |

Generation matches JS and Rust: keep the most recent bytes while leaving room for the requested new tokens (`room = max(1, max_ctx - tokens)`), never exceed `max_ctx`, stop at `max_ctx`.

## Training

| Stage | Recipe | Measured outcome |
| --- | --- | --- |
| Language model | AdamW, lr 3e-3 cosine to 10%, warmup 100, betas (0.9, 0.95), eps 1e-8, weight decay 0.01 on embeddings and matrices only, grad-norm clip 1.0; batch 16 x 128 bytes; 1500 steps; seed 1337 | train loss 1.8716, final loss 1.7193, held-out **val bpb 2.7939** over 326,400 scored bytes (full val split 328,989 bytes; baselines scored on val.txt: add-1 unigram fit on train.txt 5.1818, uniform 8.0), 560.4 s |
| Triage | Start from LM checkpoint, add classifier head, train all params, AdamW lr 2e-3, 20 epochs, batch 16, seed 1337 | train acc 1.000, test acc **0.9500**, macro-F1 **0.9475**, 60 held-out items, 160.7 s |

Corpus: `data/corpus/train.txt` (6,287,069 bytes) and `val.txt` (328,989 bytes), assembled from project-authored security/RE/code text. Triage data: `data/triage/` (800 snippets: 740 template-generated train, 60 hand-written test across 9 languages, 10 per class; template-generated training data teaches surface patterns).

Training logs: subset estimates during training ended at 2.5014 bpb on 16 windows; the reported figure is the final full held-out evaluation (2.793893).

## Intended use

- Demonstration of an end-to-end own-weight training, export, deployment and parity pipeline.
- Live code triage demo (`POST /api/triage`) and byte continuation demo (`POST /api/generate`) in VANTA Cloud.
- Triage tool inside VANTA Agent and the VANTA MCP server.

## Out of scope and known limitations

- Not a general assistant, not a coding model, not a security reasoner, not comparable to frontier LLMs.
- Generation quality is very low: 0.4M parameters and 1500 CPU steps produce mostly byte-level continuation artifacts, not reliable text.
- Triage is a 6-class pattern classifier on short snippets (<=2000 bytes); it can be fooled and is not proof of vulnerability. XSS recall is 0.70 on the held-out set.
- Train (740 template-generated) and test (60 hand-written, no shared text, 9 languages, 10 per class) are separate sets, but both cover the same six textbook patterns in short snippets; scores likely overstate performance on real-world code.
- "Uncensored by construction": no refusal fine-tune, no RLHF, no output filter. It has no concept of authorization or safety.
- The full validation split is 328,989 bytes; the trainer's val loop scored 326,400 bytes (a multiple of the 128-byte window); baselines in `bench/results/lm.json` cover all 328,989 bytes. The difference is 0.8% of the split.

## Evaluation

- `bench/results/lm.json`: held-out bits-per-byte vs uniform and add-1 unigram (fit on `data/corpus/train.txt`) scored on the val split.
- `bench/results/triage.json`: 60-item test set, live Vercel `/api/triage` for own weights, routed model prompt, majority baseline.
- JS/Rust parity test (`cloud/test/parity.test.mjs`): 5 generation vectors (including a 272-byte prompt over `max_ctx=192`) and 6 triage vectors; max logit difference 3.32e-6, max probability difference 4.65e-7, greedy tokens identical.

## Security and privacy

- API requests are not logged; bodies are bounded (16 KiB generate, 8 KiB triage) and must be JSON. Malformed JSON returns 400 on local and Vercel.
- No personal data was used; corpus and triage data are project-authored.
