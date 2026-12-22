// Cross-implementation parity: JS inference must match vectors produced by the Rust trainer.
// Data: cloud/data/weights.json + cloud/data/parity.json (override with VANTA_WEIGHTS / VANTA_PARITY).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWeights, nextLogits, generate, classify } from "../lib/model.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const weightsPath = process.env.VANTA_WEIGHTS || path.join(root, "cloud", "data", "weights.json");
const parityPath = process.env.VANTA_PARITY || path.join(root, "cloud", "data", "parity.json");
const missing = [weightsPath, parityPath].filter((p) => !fs.existsSync(p));

test(
  "JS inference matches Rust parity vectors",
  { skip: missing.length ? `missing ${missing.join(", ")}` : false },
  () => {
    const weights = JSON.parse(fs.readFileSync(weightsPath, "utf8"));
    const parity = JSON.parse(fs.readFileSync(parityPath, "utf8"));
    assert.equal(parity.model, "VANTA-S1");
    assert.equal(weights.model, "VANTA-S1");
    assert.deepEqual(weights.config, parity.config);

    const model = loadWeights(weights);
    assert.equal(model.hasCls, true);
    assert.deepEqual(model.labels, [
      "sqli",
      "xss",
      "cmdi",
      "path_traversal",
      "insecure_deserialization",
      "safe"
    ]);

    assert.ok(parity.generate.length >= 5, "expected at least 5 generation parity vectors");
    assert.ok(
      parity.generate.some((vec) => vec.bytes && vec.bytes.length > model.config.max_ctx),
      "expected a parity vector longer than max_ctx"
    );
    let maxLogitDiff = 0;
    for (const vec of parity.generate) {
      assert.ok(Array.isArray(vec.bytes), `missing bytes array for prompt ${JSON.stringify(vec.prompt.slice(0, 40))}`);
      assert.deepEqual(vec.bytes, Array.from(Buffer.from(vec.prompt, "utf8")));
      if (vec.next_logits) {
        const logits = nextLogits(model, vec.prompt);
        assert.equal(logits.length, vec.next_logits.length);
        let diff = 0;
        for (let i = 0; i < logits.length; i += 1) {
          diff = Math.max(diff, Math.abs(logits[i] - vec.next_logits[i]));
        }
        maxLogitDiff = Math.max(maxLogitDiff, diff);
        assert.ok(diff < 2e-3, `next_logits max diff ${diff} for prompt ${JSON.stringify(vec.prompt)}`);
      }
      const out = generate(model, vec.prompt, { tokens: vec.greedy.length, temperature: 0 });
      assert.deepEqual(out.tokenIds, vec.greedy, `greedy tokens differ for ${JSON.stringify(vec.prompt)}`);
      assert.equal(out.generated, vec.greedy.length);
    }

    assert.equal(parity.triage.length, 6);
    let maxProbDiff = 0;
    for (const vec of parity.triage) {
      const result = classify(model, vec.text);
      assert.equal(result.label, vec.label, `label differs for ${JSON.stringify(vec.text.slice(0, 40))}`);
      assert.equal(result.labelIndex, model.labels.indexOf(vec.label));
      assert.equal(result.probs.length, 6);
      let diff = 0;
      for (let i = 0; i < vec.probs.length; i += 1) {
        diff = Math.max(diff, Math.abs(result.probs[i] - vec.probs[i]));
      }
      maxProbDiff = Math.max(maxProbDiff, diff);
      assert.ok(diff < 1e-3, `triage probs max diff ${diff} for ${vec.label}`);
    }
    console.log(
      `[parity] ok: prompts=${parity.generate.length} triage=${parity.triage.length} max_logit_diff=${maxLogitDiff.toExponential(2)} max_prob_diff=${maxProbDiff.toExponential(2)}`
    );
  }
);
