// Shared helpers for VANTA bench scripts. Zero npm dependencies.
import { readFile } from "node:fs/promises";

export const LABELS = ["sqli", "xss", "cmdi", "path_traversal", "insecure_deserialization", "safe"];
export const DEFAULT_BASE_URL = process.env.VANTA_BASE_URL || "https://nitrogen-cloud.vercel.app/v1";
export const DEFAULT_MODEL = process.env.VANTA_MODEL || "upstage/solar-mini-4-5-free";
export const DEFAULT_FALLBACKS = ["deepseek/deepseek-v4:free"];

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function argValue(argv, name, fallback) {
  const i = argv.indexOf(name);
  if (i === -1) return fallback;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith("--")) return true;
  return v;
}

export function hasFlag(argv, name) {
  return argv.includes(name);
}

export function round(n, digits = 4) {
  if (typeof n !== "number" || !Number.isFinite(n)) return n;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export async function readJsonl(file) {
  const txt = await readFile(file, "utf8");
  const rows = [];
  const lines = txt.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch (e) {
      throw new Error(`${file}:${i + 1}: invalid JSON: ${e.message}`);
    }
  }
  return rows;
}

export async function postJson(url, body, { timeoutMs = 60000, headers = {} } = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // leave json null; caller reports raw text
  }
  return { status: res.status, ok: res.ok, json, text };
}

// OpenAI-compatible chat call with model fallback and retry on 429/5xx/empty content.
export async function chatCompletion({
  baseUrl = DEFAULT_BASE_URL,
  apiKey = "",
  models,
  messages,
  maxTokens = 120,
  temperature = 0,
  timeoutMs = 60000,
  retryDelays = [2000, 6000],
  onAttempt,
} = {}) {
  const list = (Array.isArray(models) ? models : [models]).filter(Boolean);
  const errors = [];
  for (const model of list) {
    let budget = maxTokens;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        const { status, ok, json, text } = await postJson(
          `${baseUrl.replace(/\/$/, "")}/chat/completions`,
          { model, messages, temperature, max_tokens: budget },
          { timeoutMs, headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {} },
        );
        const msg = json?.choices?.[0]?.message;
        let content = msg?.content;
        if (Array.isArray(content)) {
          content = content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
        }
        const errMsg = json?.error
          ? typeof json.error === "string"
            ? json.error
            : json.error.message || JSON.stringify(json.error)
          : null;
        if (ok && !errMsg && typeof content === "string" && content.trim()) {
          return {
            content,
            model: json.model || model,
            requested_model: model,
            usage: json.usage || null,
            attempts: attempt + 1,
          };
        }
        const finishReason = json?.choices?.[0]?.finish_reason ?? "unknown";
        const reason =
          errMsg ||
          (ok ? `empty content (finish_reason=${finishReason})` : `HTTP ${status}: ${String(text || "").slice(0, 200)}`);
        errors.push({ model, attempt, reason });
        if (onAttempt) onAttempt({ model, attempt, reason });
        const emptyOk = ok && !errMsg && !content;
        // Reasoning models can spend the whole completion budget on reasoning and return no
        // visible content with finish_reason=length. Grow the budget and try again instead of
        // repeating the same cap; stop once the cap (16384) is reached.
        const lengthCut = emptyOk && finishReason === "length" && budget < 16384;
        if (lengthCut) budget = Math.min(16384, budget * 2);
        const retryable = status === 429 || status >= 500 || (emptyOk && (lengthCut || finishReason !== "length"));
        if (!retryable || attempt === retryDelays.length) break;
        await sleep(retryDelays[attempt]);
      } catch (error) {
        const reason = `network: ${error?.message || error}`;
        errors.push({ model, attempt, reason });
        if (onAttempt) onAttempt({ model, attempt, reason });
        if (attempt === retryDelays.length) break;
        await sleep(retryDelays[attempt]);
      }
    }
  }
  throw new Error(
    `all models failed: ${errors.map((e) => `${e.model}: ${e.reason}`).join(" | ").slice(0, 900)}`,
  );
}

// Extract a triage label from free-form model text. Returns null when unclear.
export function extractLabel(content) {
  if (typeof content !== "string") return null;
  const text = content.replace(/```(?:json)?/gi, " ").replace(/```/g, " ");
  const tryParse = (s) => {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === "object" && !Array.isArray(o)) {
        const raw = String(o.label ?? o.category ?? o.cwe_label ?? o.answer ?? "").trim().toLowerCase();
        return LABELS.includes(raw) ? raw : null;
      }
    } catch {
      // not JSON
    }
    return null;
  };
  const whole = tryParse(text.trim());
  if (whole) return whole;
  const objRe = /\{[^{}]*\}/g;
  let m;
  while ((m = objRe.exec(text))) {
    const l = tryParse(m[0]);
    if (l) return l;
  }
  const lower = text.toLowerCase();
  const word = (lab) => new RegExp(`(^|[^a-z_])${lab}([^a-z_]|$)`);
  const idx = lower.lastIndexOf("label");
  const scope = idx >= 0 ? lower.slice(idx, idx + 100) : lower;
  for (const lab of LABELS) if (word(lab).test(scope)) return lab;
  const found = LABELS.filter((lab) => word(lab).test(lower));
  return found.length === 1 ? found[0] : null;
}

// Parse one JSON object from noisy stdout (e.g., CLI output with log lines). Returns null on failure.
export function parseJsonObjectLoose(text) {
  if (typeof text !== "string") return null;
  const candidates = [];
  candidates.push(text.trim());
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("{") && t.endsWith("}")) candidates.push(t);
  }
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try {
      const o = JSON.parse(c);
      if (o && typeof o === "object" && !Array.isArray(o)) return o;
    } catch {
      // try next
    }
  }
  return null;
}

export function printHelp(lines) {
  console.log(lines.join("\n"));
}
