// Unit tests for JSON field grading and the hex dump helper used by re/data tasks.
import test from "node:test";
import assert from "node:assert/strict";
import { gradeFields, extractAnswerJson, hexdump } from "../lib/checks.mjs";

test("hexdump renders offsets, hex bytes and ascii", () => {
  const out = hexdump(Buffer.from("ELF\x00hi", "binary"), 4);
  assert.match(out, /^00000000  45 4c 46 00  \|ELF\.\|/);
  assert.match(out, /00000004  68 69 +\|hi\|/);
});

test("gradeFields extracts the answer from a protocol-wrapped final string", () => {
  const fields = {
    kind: { contains_ci: "elf" },
    sha256: { equals_ci: "abc123" },
    line: { equals_number: 7 },
    token: { equals_ci: "VANTA-RE-test" },
  };
  const answer = { kind: "ELF executable", sha256: "ABC123", line: "7", token: "vanta-re-test" };
  const wrapped = JSON.stringify({ thought: "done", final: JSON.stringify(answer) });
  const grade = gradeFields(wrapped, fields);
  assert.equal(grade.pass, true);
  assert.equal(grade.matched, 4);
  assert.deepEqual(grade.answer, answer);
});

test("gradeFields fails a wrong field value", () => {
  const fields = {
    sha256: { equals_ci: "abc123" },
    line: { equals_number: 7 },
  };
  const wrong = JSON.stringify({ thought: "x", final: JSON.stringify({ sha256: "nope", line: 7 }) });
  const grade = gradeFields(wrong, fields);
  assert.equal(grade.pass, false);
  assert.equal(grade.matched, 1);
  assert.equal(grade.fields.sha256.found, false);
  assert.equal(grade.fields.line.found, true);
});

test("extractAnswerJson picks the object that has the required keys", () => {
  const text = 'Some prose {"a":1} then {"final":"{\\"sha256\\":\\"x\\"}"}';
  const obj = extractAnswerJson(text, ["sha256"]);
  assert.deepEqual(obj, { sha256: "x" });
});
