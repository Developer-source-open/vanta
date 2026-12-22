import test from "node:test";
import assert from "node:assert/strict";

import { LABELS, loadWeights, generate, classify, nextLogits } from "../lib/model.js";
import { encodeTensor, makeMockWeights } from "../scripts/make_mock_weights.mjs";

const CONFIG_2 = { vocab: 256, d_model: 2, layers: 1, heads: 1, d_ff: 2, max_ctx: 8 };

function handModel({ hasCls = true } = {}) {
  const tokEmb = new Float32Array(256 * 2);
  tokEmb[65 * 2] = 3;
  tokEmb[65 * 2 + 1] = 4;
  tokEmb[66 * 2] = 1;
  tokEmb[66 * 2 + 1] = 2;
  const tensors = {
    tok_emb: encodeTensor(tokEmb),
    pos_emb: encodeTensor(new Float32Array(8 * 2)),
    "l0.ln1_g": encodeTensor([1, 1]),
    "l0.wq": encodeTensor(new Float32Array(4)),
    "l0.wk": encodeTensor(new Float32Array(4)),
    "l0.wv": encodeTensor(new Float32Array(4)),
    "l0.wo": encodeTensor(new Float32Array(4)),
    "l0.ln2_g": encodeTensor([1, 1]),
    "l0.w1": encodeTensor(new Float32Array(4)),
    "l0.b1": encodeTensor(new Float32Array(2)),
    "l0.w2": encodeTensor(new Float32Array(4)),
    "l0.b2": encodeTensor(new Float32Array(2)),
    ln_f: encodeTensor([1, 1])
  };
  if (hasCls) {
    tensors.cls_w = encodeTensor([1, 0, 0, 1, 0, 0, 0, 0, 0, 0, -1, -1]);
    tensors.cls_b = encodeTensor(new Float32Array(6));
  }
  return loadWeights({ model: "VANTA-S1", config: CONFIG_2, labels: LABELS, has_cls: hasCls, tensors });
}

test("hand-computed next logits and greedy generation", () => {
  const model = handModel();
  const n0 = 3 / Math.sqrt(12.50001);
  const n1 = 4 / Math.sqrt(12.50001);
  const logits = nextLogits(model, "A");
  assert.equal(logits.length, 256);
  assert.ok(Math.abs(logits[65] - (3 * n0 + 4 * n1)) < 1e-4);
  assert.ok(Math.abs(logits[66] - (n0 + 2 * n1)) < 1e-4);
  assert.equal(logits[0], 0);

  const result = generate(model, "A", { tokens: 3, temperature: 0 });
  assert.deepEqual(result.tokenIds, [65, 65, 65]);
  assert.equal(result.text, "AAA");
  assert.equal(result.generated, 3);
  assert.deepEqual(result.bytes, [65, 65, 65]);
});

test("hand-computed triage probabilities", () => {
  const model = handModel();
  const n0 = 3 / Math.sqrt(12.50001);
  const n1 = 4 / Math.sqrt(12.50001);
  const raw = [n0, n1, 0, 0, 0, -(n0 + n1)];
  const max = Math.max(...raw);
  const exp = raw.map((v) => Math.exp(v - max));
  const sum = exp.reduce((a, b) => a + b, 0);
  const expected = exp.map((v) => v / sum);

  const result = classify(model, "A");
  assert.equal(result.label, "xss");
  assert.equal(result.labelIndex, 1);
  assert.equal(result.probs.length, 6);
  result.probs.forEach((p, i) => assert.ok(Math.abs(p - expected[i]) < 1e-6));
  assert.ok(Math.abs(result.confidence - expected[1]) < 1e-6);
  assert.ok(Math.abs(result.probs.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomTinyModel(seed = 11) {
  const config = { vocab: 256, d_model: 4, layers: 2, heads: 2, d_ff: 6, max_ctx: 8 };
  const { vocab, d_model: d, layers, d_ff: ff, max_ctx } = config;
  const rng = mulberry32(seed);
  const rand = (n, std = 0.35) => Float64Array.from({ length: n }, () => (rng() * 2 - 1) * std);
  const raw = {
    config,
    tokEmb: rand(vocab * d, 0.8),
    posEmb: rand(max_ctx * d, 0.5),
    lnF: Float64Array.from({ length: d }, () => 1 + (rng() - 0.5) * 0.2),
    clsW: rand(6 * d),
    clsB: rand(6, 0.1),
    layers: []
  };
  const tensors = {
    tok_emb: encodeTensor(Float64Array.from(raw.tokEmb)),
    pos_emb: encodeTensor(Float64Array.from(raw.posEmb))
  };
  for (let i = 0; i < layers; i += 1) {
    const layer = {
      ln1G: Float64Array.from({ length: d }, () => 1 + (rng() - 0.5) * 0.2),
      wq: rand(d * d),
      wk: rand(d * d),
      wv: rand(d * d),
      wo: rand(d * d),
      ln2G: Float64Array.from({ length: d }, () => 1 + (rng() - 0.5) * 0.2),
      w1: rand(ff * d),
      b1: rand(ff, 0.1),
      w2: rand(d * ff),
      b2: rand(d, 0.1)
    };
    raw.layers.push(layer);
    tensors[`l${i}.ln1_g`] = encodeTensor(layer.ln1G);
    tensors[`l${i}.wq`] = encodeTensor(layer.wq);
    tensors[`l${i}.wk`] = encodeTensor(layer.wk);
    tensors[`l${i}.wv`] = encodeTensor(layer.wv);
    tensors[`l${i}.wo`] = encodeTensor(layer.wo);
    tensors[`l${i}.ln2_g`] = encodeTensor(layer.ln2G);
    tensors[`l${i}.w1`] = encodeTensor(layer.w1);
    tensors[`l${i}.b1`] = encodeTensor(layer.b1);
    tensors[`l${i}.w2`] = encodeTensor(layer.w2);
    tensors[`l${i}.b2`] = encodeTensor(layer.b2);
  }
  tensors.ln_f = encodeTensor(raw.lnF);
  tensors.cls_w = encodeTensor(raw.clsW);
  tensors.cls_b = encodeTensor(raw.clsB);
  const model = loadWeights({ model: "VANTA-S1", config, labels: LABELS, has_cls: true, tensors });
  return { raw, model };
}

// Independent, cache-free reference forward pass written straight from the spec.
function referenceForward(raw, tokens) {
  const { d_model: d, heads, d_ff: ff, layers: L, vocab } = raw.config;
  const hd = d / heads;
  const matvec = (W, x, b, outDim) => {
    const y = new Array(outDim).fill(0);
    for (let o = 0; o < outDim; o += 1) {
      let s = b ? b[o] : 0;
      for (let i = 0; i < x.length; i += 1) s += W[o * x.length + i] * x[i];
      y[o] = s;
    }
    return y;
  };
  const rms = (x, g) => {
    let ss = 0;
    for (const v of x) ss += v * v;
    const inv = 1 / Math.sqrt(ss / x.length + 1e-5);
    return x.map((v, i) => v * inv * g[i]);
  };
  const softmax = (a) => {
    const m = Math.max(...a);
    const e = a.map((v) => Math.exp(v - m));
    const s = e.reduce((p, c) => p + c, 0);
    return e.map((v) => v / s);
  };

  let xs = tokens.map((t, pos) => Array.from({ length: d }, (_, i) => raw.tokEmb[t * d + i] + raw.posEmb[pos * d + i]));
  for (let l = 0; l < L; l += 1) {
    const W = raw.layers[l];
    const hs = xs.map((x) => rms(x, W.ln1G));
    const qs = hs.map((h) => matvec(W.wq, h, null, d));
    const ks = hs.map((h) => matvec(W.wk, h, null, d));
    const vs = hs.map((h) => matvec(W.wv, h, null, d));
    xs = xs.map((x, pos) => {
      const attn = new Array(d).fill(0);
      for (let head = 0; head < heads; head += 1) {
        const off = head * hd;
        const scores = [];
        for (let j = 0; j <= pos; j += 1) {
          let dot = 0;
          for (let i = 0; i < hd; i += 1) dot += qs[pos][off + i] * ks[j][off + i];
          scores.push(dot / Math.sqrt(hd));
        }
        const p = softmax(scores);
        for (let i = 0; i < hd; i += 1) {
          let s = 0;
          for (let j = 0; j <= pos; j += 1) s += p[j] * vs[j][off + i];
          attn[off + i] = s;
        }
      }
      const o = matvec(W.wo, attn, null, d);
      const x1 = x.map((v, i) => v + o[i]);
      const h2 = rms(x1, W.ln2G);
      const f1 = matvec(W.w1, h2, W.b1, ff).map((v) => Math.max(0, v));
      const f2 = matvec(W.w2, f1, W.b2, d);
      return x1.map((v, i) => v + f2[i]);
    });
  }
  const normed = xs.map((x) => rms(x, raw.lnF));
  const last = normed[normed.length - 1];
  const logits = Array.from({ length: vocab }, (_, v) => {
    let s = 0;
    for (let i = 0; i < d; i += 1) s += raw.tokEmb[v * d + i] * last[i];
    return s;
  });
  const pooled = new Array(d).fill(0);
  for (const x of normed) for (let i = 0; i < d; i += 1) pooled[i] += x[i] / normed.length;
  const cls = Array.from({ length: 6 }, (_, c) => {
    let s = raw.clsB[c];
    for (let i = 0; i < d; i += 1) s += raw.clsW[c * d + i] * pooled[i];
    return s;
  });
  return { logits, clsProbs: softmax(cls) };
}

test("matches independent reference forward pass on a random 2-layer model", () => {
  const { raw, model } = randomTinyModel(11);
  const tokens = [65, 66, 32, 67];
  const ref = referenceForward(raw, tokens);

  const logits = nextLogits(model, Buffer.from(tokens));
  assert.equal(logits.length, 256);
  let maxDiff = 0;
  for (let i = 0; i < 256; i += 1) maxDiff = Math.max(maxDiff, Math.abs(logits[i] - ref.logits[i]));
  assert.ok(maxDiff < 1e-4, `logit max diff ${maxDiff}`);

  const result = classify(model, Buffer.from(tokens));
  let probDiff = 0;
  for (let i = 0; i < 6; i += 1) probDiff = Math.max(probDiff, Math.abs(result.probs[i] - ref.clsProbs[i]));
  assert.ok(probDiff < 1e-4, `prob max diff ${probDiff}`);
  const refLabelIndex = ref.clsProbs.indexOf(Math.max(...ref.clsProbs));
  assert.equal(result.label, LABELS[refLabelIndex]);
});

test("generation is deterministic, seeded, and bounded", () => {
  const model = loadWeights(makeMockWeights({ seed: 3 }));

  const a = generate(model, "Security review finding: ", { tokens: 12, temperature: 0.9, seed: 42 });
  const b = generate(model, "Security review finding: ", { tokens: 12, temperature: 0.9, seed: 42 });
  assert.deepEqual(a.tokenIds, b.tokenIds);
  assert.equal(a.generated, 12);

  const c = generate(model, "Security review finding: ", { tokens: 12, temperature: 0.9, seed: 43 });
  assert.notDeepEqual(a.tokenIds, c.tokenIds);

  const greedy1 = generate(model, "abc", { tokens: 6, temperature: 0 });
  const greedy2 = generate(model, "abc", { tokens: 6, temperature: 0, seed: 999 });
  assert.deepEqual(greedy1.tokenIds, greedy2.tokenIds);

  const clamped = generate(model, "abc", { tokens: 500, temperature: 0 });
  assert.equal(clamped.generated, 64);
  assert.ok(clamped.tokenIds.every((t) => Number.isInteger(t) && t >= 0 && t < 256));

  const zero = generate(model, "abc", { tokens: 0, temperature: 0 });
  assert.equal(zero.generated, 0);
  assert.equal(zero.text, "");
});

test("long prompts keep the recent bytes and still generate requested tokens", () => {
  const model = loadWeights(makeMockWeights({ seed: 5 }));
  const longPrompt = "x".repeat(5000);
  const result = generate(model, longPrompt, { tokens: 16, temperature: 0 });
  assert.equal(result.generated, 16);
  assert.equal(result.tokenIds.length, 16);

  const longClassify = classify(model, "y".repeat(3000));
  assert.ok(LABELS.includes(longClassify.label));
  assert.ok(Math.abs(longClassify.probs.reduce((s, p) => s + p, 0) - 1) < 1e-9);
});

test("mock weights classify within the six labels with valid probabilities", () => {
  const model = loadWeights(makeMockWeights());
  assert.ok(model.paramCount > 300000);
  assert.ok(model.hasCls);
  const result = classify(model, "cur.execute('SELECT * FROM users WHERE id = ' + id)");
  assert.ok(LABELS.includes(result.label));
  assert.equal(result.probs.length, 6);
  assert.ok(Math.abs(result.probs.reduce((s, p) => s + p, 0) - 1) < 1e-9);
  assert.ok(result.confidence >= 1 / 6 - 1e-9 && result.confidence <= 1);
  assert.ok(result.probs.every((p) => p >= 0 && p <= 1));
});

test("input and weights validation", () => {
  const model = handModel({ hasCls: false });
  assert.equal(model.hasCls, false);
  assert.throws(() => classify(model, "code"), /triage head/);
  assert.throws(() => generate(model, "", { tokens: 1 }), /must not be empty/);
  assert.throws(() => classify(model, ""), /must not be empty/);
  assert.throws(() => generate(model, "a", { tokens: Number.NaN }), /tokens must be/);
  assert.throws(() => generate(model, "a", { temperature: Number.NaN }), /temperature must be/);

  assert.throws(() => loadWeights(null), /JSON object/);
  assert.throws(() => loadWeights({}), /config is missing/);
  assert.throws(() => loadWeights({ config: { ...CONFIG_2, vocab: 100 }, tensors: {} }), /byte-level/);
  assert.throws(() => loadWeights({ config: CONFIG_2, has_cls: false, tensors: {} }), /tok_emb is missing/);

  const bad = makeMockWeights();
  const tok = Buffer.from(bad.tensors.tok_emb, "base64");
  bad.tensors.tok_emb = tok.subarray(0, tok.length - 4).toString("base64");
  assert.throws(() => loadWeights(bad), /tok_emb has length/);

  const noLayer = makeMockWeights();
  delete noLayer.tensors["l2.wq"];
  assert.throws(() => loadWeights(noLayer), /wq for layer 2 is missing/);
});

test("accepts alternate per-layer tensor key styles", () => {
  const json = makeMockWeights();
  const tensors = {};
  for (const [key, value] of Object.entries(json.tensors)) {
    const match = /^l(\d+)\.(.+)$/.exec(key);
    tensors[match ? `layer_${match[1]}.${match[2]}` : key] = value;
  }
  const model = loadWeights({ ...json, tensors });
  const result = classify(model, "x");
  assert.ok(LABELS.includes(result.label));
});
