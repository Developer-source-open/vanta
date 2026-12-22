import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";

import { HttpError, readJsonBody, isPlainObject } from "../lib/http.js";

function streamReq(chunks) {
  return Readable.from(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c))), { objectMode: false });
}

async function expectHttpError(promise, status, pattern) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof HttpError, `expected HttpError, got ${err}`);
    assert.equal(err.status, status);
    if (pattern) assert.match(err.message, pattern);
    return true;
  });
}

test("readJsonBody parses a JSON stream", async () => {
  const req = streamReq(['{"prompt":', '"hello"}']);
  const body = await readJsonBody(req, { maxBytes: 1024 });
  assert.deepEqual(body, { prompt: "hello" });
});

test("readJsonBody rejects invalid, empty, and oversized streams", async () => {
  await expectHttpError(readJsonBody(streamReq(["{not json"]), { maxBytes: 1024 }), 400, /valid JSON/);
  await expectHttpError(readJsonBody(streamReq(["   "]), { maxBytes: 1024 }), 400, /must be JSON/);
  await expectHttpError(readJsonBody(streamReq(["a".repeat(600), "b".repeat(600)]), { maxBytes: 1024 }), 413, /too large/);
});

test("readJsonBody handles Vercel pre-parsed bodies", async () => {
  assert.deepEqual(await readJsonBody({ body: { code: "x=1" } }, { maxBytes: 1024 }), { code: "x=1" });
  assert.deepEqual(await readJsonBody({ body: '{"code":"x=1"}' }, { maxBytes: 1024 }), { code: "x=1" });
  assert.deepEqual(await readJsonBody({ body: Buffer.from('{"code":"x=1"}') }, { maxBytes: 1024 }), { code: "x=1" });
  await expectHttpError(readJsonBody({ body: { code: "x".repeat(2000) } }, { maxBytes: 1024 }), 413, /too large/);
  await expectHttpError(readJsonBody({ body: "x".repeat(2000) }, { maxBytes: 1024 }), 413, /too large/);
});

test("isPlainObject rejects arrays and null", () => {
  assert.equal(isPlainObject({}), true);
  assert.equal(isPlainObject([]), false);
  assert.equal(isPlainObject(null), false);
  assert.equal(isPlainObject("x"), false);
});
