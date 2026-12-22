// Deterministic mock weights in the exact VANTA-S1 JS export schema. MOCK ONLY: not trained, no real skill.
// Usage: node scripts/make_mock_weights.mjs [--out <path>] [--no-cls]

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { LABELS } from "../lib/model.js";

export const MOCK_CONFIG = Object.freeze({ vocab: 256, d_model: 96, layers: 4, heads: 4, d_ff: 256, max_ctx: 192 });

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

export function encodeTensor(values) {
  const arr = values instanceof Float32Array ? values : Float32Array.from(values);
  const buf = Buffer.allocUnsafe(arr.length * 4);
  for (let i = 0; i < arr.length; i += 1) buf.writeFloatLE(arr[i], i * 4);
  return buf.toString("base64");
}

function randomMatrix(rng, count, std) {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    // Sum of uniforms gives a bounded, deterministic pseudo-normal spread.
    out[i] = ((rng() + rng() + rng()) - 1.5) * 2 * std;
  }
  return out;
}

export function makeMockWeights({ config = MOCK_CONFIG, hasCls = true, seed = 7 } = {}) {
  const rng = makeRng(seed);
  const { vocab, d_model: d, layers, d_ff: ff, max_ctx } = config;
  const tensors = {};
  const put = (name, values) => {
    tensors[name] = encodeTensor(values);
  };

  put("tok_emb", randomMatrix(rng, vocab * d, 0.02));
  put("pos_emb", randomMatrix(rng, max_ctx * d, 0.02));
  for (let i = 0; i < layers; i += 1) {
    put(`l${i}.ln1_g`, new Float32Array(d).fill(1));
    put(`l${i}.wq`, randomMatrix(rng, d * d, 0.02));
    put(`l${i}.wk`, randomMatrix(rng, d * d, 0.02));
    put(`l${i}.wv`, randomMatrix(rng, d * d, 0.02));
    put(`l${i}.wo`, randomMatrix(rng, d * d, 0.02));
    put(`l${i}.ln2_g`, new Float32Array(d).fill(1));
    put(`l${i}.w1`, randomMatrix(rng, ff * d, 0.02));
    put(`l${i}.b1`, new Float32Array(ff));
    put(`l${i}.w2`, randomMatrix(rng, d * ff, 0.02));
    put(`l${i}.b2`, new Float32Array(d));
  }
  put("ln_f", new Float32Array(d).fill(1));
  if (hasCls) {
    put("cls_w", randomMatrix(rng, LABELS.length * d, 0.02));
    put("cls_b", new Float32Array(LABELS.length));
  }

  return {
    model: "VANTA-S1",
    mock: true,
    config: { ...config },
    labels: LABELS.slice(),
    has_cls: hasCls,
    dtype: "f32le",
    tensors
  };
}

function main() {
  const args = process.argv.slice(2);
  let out = "/tmp/vanta-mock-weights.json";
  let hasCls = true;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--out" && args[i + 1]) out = args[i + 1];
    else if (args[i] === "--no-cls") hasCls = false;
  }
  const json = makeMockWeights({ hasCls });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(json));
  console.log(`wrote mock weights (${Object.keys(json.tensors).length} tensors) to ${out}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
