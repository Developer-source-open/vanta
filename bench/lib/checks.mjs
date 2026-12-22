// Helpers for reverse-engineering and data-breach (incident) tasks:
// a hex dump for the single-prompt baseline and a strict JSON field grader.

export function hexdump(buf, width = 16) {
  const lines = [];
  for (let off = 0; off < buf.length; off += width) {
    const chunk = buf.subarray(off, off + width);
    const hex = [...chunk].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = [...chunk].map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${off.toString(16).padStart(8, "0")}  ${hex.padEnd(width * 3 - 1, " ")}  |${ascii}|`);
  }
  return lines.join("\n");
}

function matchingBrace(text, openIdx) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function collectObjects(text, depth = 0, out = []) {
  if (typeof text !== "string" || depth > 3) return out;
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) out.push({ obj, pos: 0 });
    } catch {
      // fall through to scanning
    }
  }
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    const end = matchingBrace(text, i);
    if (end === -1) continue;
    const slice = text.slice(i, end + 1);
    let obj;
    try {
      obj = JSON.parse(slice);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
    out.push({ obj, pos: i });
    if (typeof obj.final === "string" && obj.final.includes("{")) {
      collectObjects(obj.final, depth + 1, out);
    }
    i = end;
  }
  return out;
}

/** Pick the JSON object that answers the task (the one with the most required keys). */
export function extractAnswerJson(output, requiredKeys = []) {
  const candidates = collectObjects(String(output || ""));
  let best = null;
  let bestScore = -1;
  for (const candidate of candidates) {
    const score = requiredKeys.reduce((n, key) => n + (Object.prototype.hasOwnProperty.call(candidate.obj, key) ? 1 : 0), 0);
    if (score >= bestScore) {
      best = candidate.obj;
      bestScore = score;
    }
  }
  return best;
}

function oneField(spec, value) {
  if (spec === null || spec === undefined) return value !== undefined && value !== null;
  if (typeof spec === "string") return typeof value === "string" && value.trim().toLowerCase() === spec.trim().toLowerCase();
  if (typeof spec === "number") return Number(value) === spec;
  if (typeof spec !== "object") return false;
  if (Array.isArray(spec.equals_ci_any)) {
    if (typeof value !== "string" && typeof value !== "number") return false;
    const v = String(value).trim().toLowerCase();
    return spec.equals_ci_any.some((x) => String(x).trim().toLowerCase() === v);
  }
  if (typeof spec.equals_ci === "string") {
    return (typeof value === "string" || typeof value === "number") && String(value).trim().toLowerCase() === spec.equals_ci.trim().toLowerCase();
  }
  if (typeof spec.contains_ci === "string") {
    return (typeof value === "string" || typeof value === "number") && String(value).toLowerCase().includes(spec.contains_ci.toLowerCase());
  }
  if (spec.equals_number !== undefined) {
    if (value === null || value === undefined || value === "") return false;
    return Number(value) === Number(spec.equals_number);
  }
  return false;
}

/** Grade an answer against expected.fields: every field must match. */
export function gradeFields(output, fields) {
  const requiredKeys = Object.keys(fields || {});
  const answer = extractAnswerJson(output, requiredKeys);
  const results = {};
  let matched = 0;
  for (const key of requiredKeys) {
    const value = answer ? answer[key] : undefined;
    const ok = value !== undefined && oneField(fields[key], value);
    if (ok) matched++;
    results[key] = { found: ok, got: value === undefined ? null : value };
  }
  return {
    pass: requiredKeys.length > 0 && matched === requiredKeys.length,
    matched,
    expected: requiredKeys.length,
    fields: results,
    answer,
  };
}
