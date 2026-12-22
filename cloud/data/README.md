# VANTA Cloud data files

The API reads these files from `cloud/data/` (override the folder with `VANTA_DATA_DIR` for tests or local runs). Missing files fail soft: health reports `has_weights: false`, stats/bench answer `{ "pending": true }`, inference endpoints answer 503.

## `weights.json` (required for inference)

Exact export from `vanta export-js`:

```json
{
  "model": "VANTA-S1",
  "config": { "vocab": 256, "d_model": 96, "layers": 4, "heads": 4, "d_ff": 256, "max_ctx": 192 },
  "labels": ["sqli", "xss", "cmdi", "path_traversal", "insecure_deserialization", "safe"],
  "has_cls": true,
  "dtype": "f32le",
  "tensors": {
    "tok_emb": "<base64 f32le>",
    "pos_emb": "<base64 f32le>",
    "l0.ln1_g": "<base64 f32le>",
    "l0.wq": "<base64 f32le>",
    "l0.wk": "<base64 f32le>",
    "l0.wv": "<base64 f32le>",
    "l0.wo": "<base64 f32le>",
    "l0.ln2_g": "<base64 f32le>",
    "l0.w1": "<base64 f32le>",
    "l0.b1": "<base64 f32le>",
    "l0.w2": "<base64 f32le>",
    "l0.b2": "<base64 f32le>",
    "ln_f": "<base64 f32le>",
    "cls_w": "<base64 f32le>",
    "cls_b": "<base64 f32le>"
  }
}
```

Per-layer keys are `l{i}.ln1_g`, `l{i}.wq`, `l{i}.wk`, `l{i}.wv`, `l{i}.wo`, `l{i}.ln2_g`, `l{i}.w1`, `l{i}.b1`, `l{i}.w2`, `l{i}.b2` for `i = 0 .. layers-1`. The loader also accepts `layer_{i}.` and `layer{i}.` prefixes and `g1`/`g2` aliases, so a small naming mismatch in the exporter is survivable.

Arrays are row-major, little-endian f32, in this order: `tok_emb [vocab*d]`, `pos_emb [max_ctx*d]`, per layer `ln1_g[d]`, `wq[d*d]`, `wk[d*d]`, `wv[d*d]`, `wo[d*d]`, `ln2_g[d]`, `w1[ff*d]`, `b1[ff]`, `w2[d*ff]`, `b2[d]`, then `ln_f[d]`, and with `has_cls` true `cls_w[6*d]`, `cls_b[6]`. `y[o] = sum_i x[i] * W[o*in + i] + b[o]`.

A clearly marked mock file for local testing can be made with `node scripts/make_mock_weights.mjs --out /tmp/vanta-mock-weights.json`.

## `metrics.json` (`/api/stats`)

Preferred shape (flat aliases are also accepted by the page):

```json
{
  "model": "VANTA-S1",
  "config": { "vocab": 256, "d_model": 96, "layers": 4, "heads": 4, "d_ff": 256, "max_ctx": 192 },
  "params": 389926,
  "lm": { "steps": 1500, "tokens_seen": 3072000, "train_loss": 1.871616, "val_bpb": 2.793893, "elapsed_sec": 560.358, "seed": 1337 },
  "triage": { "epochs": 20, "train_accuracy": 1.0, "test_accuracy": 0.95, "macro_f1": 0.9475, "n_test": 60 },
  "cloud": { "runner": "github-actions ubuntu-latest", "run_url": "https://github.com/...", "completed_at": "2026-12-22T04:00:00Z" }
}
```

## `bench.json` (`/api/bench`)

```json
{
  "updated": "2026-12-22",
  "lm": { "val_bpb": 2.31, "unigram_bpb": 4.7, "n_val_bytes": 250000, "params": 389926, "tokens_seen": 6144000, "train_seconds": 640, "runner": "github-actions ubuntu-latest" },
  "triage": {
    "n": 60,
    "own": { "accuracy": 0.72, "macro_f1": 0.70 },
    "frontier": { "model": "deepseek/deepseek-v4:free", "accuracy": 0.9, "macro_f1": 0.89 },
    "majority": { "accuracy": 0.167 }
  },
  "agent": { "n": 8, "baseline": { "model": "...", "pass_rate": 0.25, "passed": 2, "total": 8 }, "vanta": { "model": "...", "pass_rate": 0.75, "passed": 6, "total": 8 } },
  "published": [
    { "model": "Example Model", "benchmark": "SWE-bench Verified", "score": "80.0%", "source": "https://example.org/report", "accessed": "2026-12-22", "note": "vendor-reported" }
  ]
}
```

Scores are fractions in `0..1`; the page renders them as percentages. Any section that is absent is skipped; a section with no rows shows an empty state.
