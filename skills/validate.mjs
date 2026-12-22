#!/usr/bin/env node
// Validate the bundled VANTA agent skills and their eval files.
// Usage: node skills/validate.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const names = fs.readdirSync(HERE, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const errors = [];
let evals = 0;
let cases = 0;

for (const name of names) {
  const dir = path.join(HERE, name);
  const skillFile = path.join(dir, "SKILL.md");
  if (!fs.existsSync(skillFile)) {
    errors.push(`${name}: missing SKILL.md`);
    continue;
  }
  const raw = fs.readFileSync(skillFile, "utf8").trim();
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!fm) {
    errors.push(`${name}: missing YAML frontmatter`);
    continue;
  }
  const front = fm[1];
  const body = fm[2];
  const field = (key) => {
    const m = front.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
  };
  if (field("name") !== name) errors.push(`${name}: frontmatter name must equal the folder name`);
  const description = field("description");
  if (description.length < 40) errors.push(`${name}: description is too short for reliable triggering`);
  if (body.trim().length < 200) errors.push(`${name}: body is too short to be useful`);
  if (raw.split("\n").length > 500) errors.push(`${name}: SKILL.md is over 500 lines`);

  const evalFile = path.join(dir, "evals", "evals.json");
  if (!fs.existsSync(evalFile)) {
    errors.push(`${name}: missing evals/evals.json`);
    continue;
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(evalFile, "utf8"));
  } catch (error) {
    errors.push(`${name}: evals.json is not valid JSON (${error.message})`);
    continue;
  }
  evals++;
  if (data.skill_name !== name) errors.push(`${name}: evals.json skill_name mismatch`);
  if (!Array.isArray(data.evals) || data.evals.length < 2) {
    errors.push(`${name}: needs at least 2 eval cases`);
    continue;
  }
  for (const c of data.evals) {
    cases++;
    if (!Number.isInteger(c.id) || typeof c.prompt !== "string" || c.prompt.trim().length < 15) {
      errors.push(`${name}: eval ${c.id} needs an id and a realistic prompt`);
    }
    if (typeof c.expected_output !== "string" || c.expected_output.trim().length < 20) {
      errors.push(`${name}: eval ${c.id} needs expected_output`);
    }
    if (!Array.isArray(c.files)) errors.push(`${name}: eval ${c.id} needs a files array`);
    if (!Array.isArray(c.assertions) || c.assertions.length < 2) errors.push(`${name}: eval ${c.id} needs at least 2 assertions`);
  }
}

if (errors.length) {
  for (const e of errors) console.error(`FAIL ${e}`);
  process.exit(1);
}
console.log(JSON.stringify({ skills: names.length, eval_files: evals, eval_cases: cases, errors: 0 }));
