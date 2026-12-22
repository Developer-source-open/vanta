// Data loading for VANTA Cloud. Real files live in cloud/data/; VANTA_DATA_DIR overrides for tests/local runs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWeights } from "./model.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export function dataDir() {
  const override = process.env.VANTA_DATA_DIR;
  return override ? path.resolve(override) : path.resolve(here, "..", "data");
}

let cached = { key: null, model: null };

export function loadModel() {
  const file = path.join(dataDir(), "weights.json");
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    cached = { key: null, model: null };
    return null;
  }
  const key = `${file}:${stat.size}:${stat.mtimeMs}`;
  if (cached.key === key) return cached.model;
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    const model = loadWeights(json);
    cached = { key, model };
    return model;
  } catch (err) {
    console.error(`vanta-cloud weights load failed: ${String(err?.message || err)}`.slice(0, 300));
    cached = { key, model: null };
    return null;
  }
}

export function resetStoreCache() {
  cached = { key: null, model: null };
}

// Returns parsed JSON, or null when the file does not exist. Throws on unreadable/invalid files.
export function readDataJson(name) {
  const file = path.join(dataDir(), name);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  return JSON.parse(text);
}
