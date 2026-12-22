// VANTA-S1 pure-JS inference. Mirrors the pinned Rust architecture in docs/spec.md.
// Byte-level tokens, pre-norm transformer (RMSNorm + causal MHA + ReLU FFN),
// tied LM head, optional 6-class classifier head over mean-pooled final hidden state.

export const LABELS = Object.freeze([
  "sqli",
  "xss",
  "cmdi",
  "path_traversal",
  "insecure_deserialization",
  "safe"
]);

export const DEFAULT_CONFIG = Object.freeze({
  vocab: 256,
  d_model: 192,
  layers: 6,
  heads: 6,
  d_ff: 512,
  max_ctx: 256
});

const RMS_EPS = 1e-5;
const MAX_NEW_TOKENS = 64;

function requireInt(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`weights config.${name} must be a positive integer`);
  }
  return value;
}

function decodeTensor(value, name) {
  let out;
  if (typeof value === "string") {
    const buf = Buffer.from(value, "base64");
    if (buf.length % 4 !== 0) {
      throw new Error(`weights tensor ${name} is not valid f32le base64`);
    }
    out = new Float32Array(buf.length / 4);
    for (let i = 0; i < out.length; i += 1) out[i] = buf.readFloatLE(i * 4);
  } else if (Array.isArray(value) || value instanceof Float32Array) {
    out = Float32Array.from(value);
  } else {
    throw new Error(`weights tensor ${name} is missing`);
  }
  return out;
}

function expectLength(array, expected, name) {
  if (array.length !== expected) {
    throw new Error(`weights tensor ${name} has length ${array.length}, expected ${expected}`);
  }
  return array;
}

function pickTensor(tensors, names, label) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(tensors, name) && tensors[name] !== undefined) {
      return { value: tensors[name], name };
    }
  }
  throw new Error(`weights tensor ${label} is missing (tried ${names.join(", ")})`);
}

function layerTensor(tensors, layer, shortName, aliases = []) {
  const names = [];
  for (const prefix of [`l${layer}.`, `layer${layer}.`, `layer_${layer}.`, `${layer}.`]) {
    for (const key of [shortName, ...aliases]) names.push(prefix + key);
  }
  return pickTensor(tensors, names, `${shortName} for layer ${layer}`);
}

export function loadWeights(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error("weights file must be a JSON object");
  }
  const rawConfig = json.config;
  if (!rawConfig || typeof rawConfig !== "object") {
    throw new Error("weights config is missing");
  }
  const config = {
    vocab: requireInt(rawConfig.vocab, "vocab"),
    d_model: requireInt(rawConfig.d_model, "d_model"),
    layers: requireInt(rawConfig.layers, "layers"),
    heads: requireInt(rawConfig.heads, "heads"),
    d_ff: requireInt(rawConfig.d_ff, "d_ff"),
    max_ctx: requireInt(rawConfig.max_ctx, "max_ctx")
  };
  if (config.vocab !== 256) {
    throw new Error("VANTA-S1 is byte-level: config.vocab must be 256");
  }
  if (rawConfig !== null && config.d_model % config.heads !== 0) {
    throw new Error("config.d_model must be divisible by config.heads");
  }
  const rawTensors = json.tensors;
  if (!rawTensors || typeof rawTensors !== "object" || Array.isArray(rawTensors)) {
    throw new Error("weights tensors are missing");
  }
  const { vocab, d_model: d, layers, d_ff: ff, max_ctx } = config;
  const hasCls = json.has_cls === true;

  const tokEmbRaw = pickTensor(rawTensors, ["tok_emb"], "tok_emb");
  const tokEmb = expectLength(decodeTensor(tokEmbRaw.value, "tok_emb"), vocab * d, "tok_emb");
  const posEmbRaw = pickTensor(rawTensors, ["pos_emb"], "pos_emb");
  const posEmb = expectLength(decodeTensor(posEmbRaw.value, "pos_emb"), max_ctx * d, "pos_emb");
  const lnFRaw = pickTensor(rawTensors, ["ln_f"], "ln_f");
  const lnF = expectLength(decodeTensor(lnFRaw.value, "ln_f"), d, "ln_f");

  const layerWeights = [];
  for (let i = 0; i < layers; i += 1) {
    const ln1 = layerTensor(rawTensors, i, "ln1_g", ["g1"]);
    const wq = layerTensor(rawTensors, i, "wq");
    const wk = layerTensor(rawTensors, i, "wk");
    const wv = layerTensor(rawTensors, i, "wv");
    const wo = layerTensor(rawTensors, i, "wo");
    const ln2 = layerTensor(rawTensors, i, "ln2_g", ["g2"]);
    const w1 = layerTensor(rawTensors, i, "w1");
    const b1 = layerTensor(rawTensors, i, "b1");
    const w2 = layerTensor(rawTensors, i, "w2");
    const b2 = layerTensor(rawTensors, i, "b2");
    layerWeights.push({
      ln1G: expectLength(decodeTensor(ln1.value, ln1.name), d, ln1.name),
      wq: expectLength(decodeTensor(wq.value, wq.name), d * d, wq.name),
      wk: expectLength(decodeTensor(wk.value, wk.name), d * d, wk.name),
      wv: expectLength(decodeTensor(wv.value, wv.name), d * d, wv.name),
      wo: expectLength(decodeTensor(wo.value, wo.name), d * d, wo.name),
      ln2G: expectLength(decodeTensor(ln2.value, ln2.name), d, ln2.name),
      w1: expectLength(decodeTensor(w1.value, w1.name), ff * d, w1.name),
      b1: expectLength(decodeTensor(b1.value, b1.name), ff, b1.name),
      w2: expectLength(decodeTensor(w2.value, w2.name), d * ff, w2.name),
      b2: expectLength(decodeTensor(b2.value, b2.name), d, b2.name)
    });
  }

  let clsW = null;
  let clsB = null;
  if (hasCls) {
    const clsWRaw = pickTensor(rawTensors, ["cls_w"], "cls_w");
    const clsBRaw = pickTensor(rawTensors, ["cls_b"], "cls_b");
    clsW = expectLength(decodeTensor(clsWRaw.value, "cls_w"), LABELS.length * d, "cls_w");
    clsB = expectLength(decodeTensor(clsBRaw.value, "cls_b"), LABELS.length, "cls_b");
  }

  let labels = LABELS.slice();
  if (Array.isArray(json.labels)) {
    if (json.labels.length !== LABELS.length || json.labels.some((label) => typeof label !== "string")) {
      throw new Error(`weights labels must be ${LABELS.length} strings`);
    }
    labels = json.labels.slice();
  }

  return {
    model: typeof json.model === "string" ? json.model : "VANTA-S1",
    config,
    labels,
    hasCls,
    tensors: { tokEmb, posEmb, lnF, layers: layerWeights, clsW, clsB },
    paramCount: countParams({ config, hasCls })
  };
}

function countParams({ config, hasCls }) {
  const { vocab, d_model: d, layers, d_ff: ff, max_ctx } = config;
  const perLayer = 4 * d * d + d * ff + ff * d + ff + d + 2 * d;
  return vocab * d + max_ctx * d + layers * perLayer + d + (hasCls ? LABELS.length * d + LABELS.length : 0);
}

function rmsNorm(x, g, d, out) {
  let sumSq = 0;
  for (let i = 0; i < d; i += 1) sumSq += x[i] * x[i];
  const inv = 1 / Math.sqrt(sumSq / d + RMS_EPS);
  for (let i = 0; i < d; i += 1) out[i] = x[i] * inv * g[i];
}

// y[o] = sum_i x[i] * W[o*inDim + i] + (b ? b[o] : 0)
function linear(out, W, x, b, outDim, inDim) {
  for (let o = 0; o < outDim; o += 1) {
    const row = o * inDim;
    let sum = b ? b[o] : 0;
    for (let i = 0; i < inDim; i += 1) sum += W[row + i] * x[i];
    out[o] = sum;
  }
}

function softmaxInPlace(values, n) {
  let max = values[0];
  for (let i = 1; i < n; i += 1) if (values[i] > max) max = values[i];
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const e = Math.exp(values[i] - max);
    values[i] = e;
    sum += e;
  }
  const inv = 1 / sum;
  for (let i = 0; i < n; i += 1) values[i] *= inv;
}

function createCache(model) {
  const { d_model: d, layers, d_ff: ff, max_ctx: maxCtx } = model.config;
  const cache = {
    maxCtx,
    len: 0,
    layers: [],
    ws: {
      x: new Float32Array(d),
      h: new Float32Array(d),
      q: new Float32Array(d),
      k: new Float32Array(d),
      v: new Float32Array(d),
      attn: new Float32Array(d),
      o: new Float32Array(d),
      h2: new Float32Array(d),
      f1: new Float32Array(ff),
      f2: new Float32Array(d),
      xn: new Float32Array(d),
      scores: new Float32Array(maxCtx)
    }
  };
  for (let l = 0; l < layers; l += 1) {
    cache.layers.push({ k: new Float32Array(maxCtx * d), v: new Float32Array(maxCtx * d) });
  }
  return cache;
}

// Advance one byte token through the network, updating the KV cache.
// Returns ephemeral views: { logits: Float32Array|null, hidden: Float32Array (final normed state) }.
export function forwardToken(model, tokenId, cache, wantLogits = true) {
  if (!Number.isInteger(tokenId) || tokenId < 0 || tokenId >= model.config.vocab) {
    throw new RangeError(`token id ${tokenId} is out of range`);
  }
  const pos = cache.len;
  const { d_model: d, layers: layerCount, heads, d_ff: ff, max_ctx: maxCtx, vocab } = model.config;
  if (pos >= maxCtx) throw new RangeError(`context length ${maxCtx} exceeded`);
  const headDim = d / heads;
  const scale = 1 / Math.sqrt(headDim);
  const { tokEmb, posEmb, lnF, layers: layerWeights } = model.tensors;
  const ws = cache.ws;
  const x = ws.x;

  for (let i = 0; i < d; i += 1) x[i] = tokEmb[tokenId * d + i] + posEmb[pos * d + i];

  for (let l = 0; l < layerCount; l += 1) {
    const lw = layerWeights[l];
    const kv = cache.layers[l];

    rmsNorm(x, lw.ln1G, d, ws.h);
    linear(ws.q, lw.wq, ws.h, null, d, d);
    linear(ws.k, lw.wk, ws.h, null, d, d);
    linear(ws.v, lw.wv, ws.h, null, d, d);

    const offset = pos * d;
    for (let i = 0; i < d; i += 1) {
      kv.k[offset + i] = ws.k[i];
      kv.v[offset + i] = ws.v[i];
    }

    for (let h = 0; h < heads; h += 1) {
      const ho = h * headDim;
      const scores = ws.scores;
      for (let j = 0; j <= pos; j += 1) {
        const row = j * d + ho;
        let dot = 0;
        for (let i = 0; i < headDim; i += 1) dot += ws.q[ho + i] * kv.k[row + i];
        scores[j] = dot * scale;
      }
      softmaxInPlace(scores, pos + 1);
      for (let i = 0; i < headDim; i += 1) ws.attn[ho + i] = 0;
      for (let j = 0; j <= pos; j += 1) {
        const p = scores[j];
        const row = j * d + ho;
        for (let i = 0; i < headDim; i += 1) ws.attn[ho + i] += p * kv.v[row + i];
      }
    }

    linear(ws.o, lw.wo, ws.attn, null, d, d);
    for (let i = 0; i < d; i += 1) x[i] += ws.o[i];

    rmsNorm(x, lw.ln2G, d, ws.h2);
    linear(ws.f1, lw.w1, ws.h2, lw.b1, ff, d);
    for (let i = 0; i < ff; i += 1) if (ws.f1[i] < 0) ws.f1[i] = 0;
    linear(ws.f2, lw.w2, ws.f1, lw.b2, d, ff);
    for (let i = 0; i < d; i += 1) x[i] += ws.f2[i];
  }

  rmsNorm(x, lnF, d, ws.xn);
  cache.len = pos + 1;

  let logits = null;
  if (wantLogits) {
    logits = new Float32Array(vocab);
    for (let v = 0; v < vocab; v += 1) {
      const row = v * d;
      let sum = 0;
      for (let i = 0; i < d; i += 1) sum += tokEmb[row + i] * ws.xn[i];
      logits[v] = sum;
    }
  }
  return { logits, hidden: ws.xn };
}

function promptBytes(input, { allowEmpty = false } = {}) {
  let bytes;
  if (typeof input === "string") {
    bytes = Buffer.from(input, "utf8");
  } else if (input instanceof Uint8Array || Array.isArray(input)) {
    const arr = Array.from(input);
    for (const b of arr) {
      if (!Number.isInteger(b) || b < 0 || b > 255) throw new TypeError("byte sequences must contain integers 0..255");
    }
    bytes = Buffer.from(arr);
  } else {
    throw new TypeError("input must be a string or byte sequence");
  }
  if (!allowEmpty && bytes.length === 0) throw new RangeError("input must not be empty");
  return bytes;
}

function prefill(model, bytes) {
  const cache = createCache(model);
  let logits = null;
  for (let i = 0; i < bytes.length; i += 1) {
    logits = forwardToken(model, bytes[i], cache, i === bytes.length - 1).logits;
  }
  return { cache, logits };
}

// Next-token logits for a prompt (the last prompt byte is the final position). Test/parity helper.
export function nextLogits(model, prompt) {
  const bytes = promptBytes(prompt);
  const maxCtx = model.config.max_ctx;
  const ctx = bytes.length > maxCtx ? bytes.subarray(bytes.length - maxCtx) : bytes;
  return prefill(model, ctx).logits;
}

function makeRng(seed) {
  let state = (Number.isInteger(seed) ? seed : 1337) >>> 0;
  if (state === 0) state = 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

function pickToken(logits, temperature, rng) {
  let best = 0;
  if (!(temperature > 0)) {
    for (let i = 1; i < logits.length; i += 1) if (logits[i] > logits[best]) best = i;
    return best;
  }
  let max = logits[0];
  for (let i = 1; i < logits.length; i += 1) if (logits[i] > max) max = logits[i];
  const probs = new Float64Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i += 1) {
    const e = Math.exp((logits[i] - max) / temperature);
    probs[i] = e;
    sum += e;
  }
  let target = rng() * sum;
  for (let i = 0; i < logits.length; i += 1) {
    target -= probs[i];
    if (target < 0) return i;
  }
  return logits.length - 1;
}

export function generate(model, prompt, options = {}) {
  const bytes = promptBytes(prompt);
  const maxCtx = model.config.max_ctx;
  let tokens = options.tokens === undefined ? 32 : options.tokens;
  if (!Number.isFinite(tokens)) throw new TypeError("tokens must be a finite number");
  tokens = Math.min(MAX_NEW_TOKENS, Math.max(0, Math.trunc(tokens)));
  let temperature = options.temperature === undefined ? 0 : options.temperature;
  if (!Number.isFinite(temperature)) throw new TypeError("temperature must be a finite number");
  temperature = Math.min(1.2, Math.max(0, temperature));
  const seed = Number.isInteger(options.seed) ? options.seed : 1337;

  // Keep the most recent context while leaving room for the requested new bytes.
  const room = Math.max(1, maxCtx - tokens);
  const ctx = bytes.length > room ? bytes.subarray(bytes.length - room) : bytes;

  const { logits: firstLogits, cache } = prefill(model, ctx);
  let logits = firstLogits;
  const tokenIds = [];
  const rng = makeRng(seed);
  for (let step = 0; step < tokens; step += 1) {
    if (cache.len >= maxCtx || !logits) break;
    const token = pickToken(logits, temperature, rng);
    tokenIds.push(token);
    if (step + 1 < tokens && cache.len < maxCtx) {
      logits = forwardToken(model, token, cache, true).logits;
    }
  }
  return {
    text: Buffer.from(tokenIds).toString("utf8"),
    tokenIds,
    bytes: tokenIds.slice(),
    generated: tokenIds.length
  };
}

export function classify(model, input) {
  const bytes = promptBytes(input);
  if (!model?.hasCls || !model.tensors.clsW || !model.tensors.clsB) {
    throw new Error("model has no triage head");
  }
  const { d_model: d, max_ctx: maxCtx } = model.config;
  const { clsW, clsB } = model.tensors;
  const n = Math.min(bytes.length, maxCtx);
  const cache = createCache(model);
  const pooled = new Float64Array(d);
  for (let i = 0; i < n; i += 1) {
    const { hidden } = forwardToken(model, bytes[i], cache, false);
    for (let j = 0; j < d; j += 1) pooled[j] += hidden[j];
  }
  const inv = 1 / n;
  for (let j = 0; j < d; j += 1) pooled[j] *= inv;

  const classes = model.labels.length;
  const logits = new Float64Array(classes);
  for (let c = 0; c < classes; c += 1) {
    let sum = clsB[c];
    const row = c * d;
    for (let j = 0; j < d; j += 1) sum += clsW[row + j] * pooled[j];
    logits[c] = sum;
  }
  softmaxInPlace(logits, classes);
  let best = 0;
  for (let c = 1; c < classes; c += 1) if (logits[c] > logits[best]) best = c;
  return {
    label: model.labels[best],
    labelIndex: best,
    confidence: logits[best],
    probs: Array.from(logits)
  };
}
