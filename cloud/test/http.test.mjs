import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";

import { HttpError, readJsonBody, isPlainObject, handleError } from "../lib/http.js";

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

test("readJsonBody maps consumed or unreadable bodies to 400", async () => {
  await expectHttpError(readJsonBody({ readableEnded: true, complete: true }), 400, /must be JSON/);
  await expectHttpError(readJsonBody({ body: undefined, on() { throw new TypeError("stream already consumed"); } }), 400, /valid JSON/);
  await expectHttpError(readJsonBody({ get body() { throw new SyntaxError("Unexpected token"); } }), 400, /valid JSON/);
});

test("handleError maps body-parser errors to 400 and hides internals", () => {
  const makeRes = () => ({
    statusCode: 0,
    headers: {},
    headersSent: false,
    writableEnded: false,
    setHeader(key, value) { this.headers[key] = value; },
    end(body) { this.payload = JSON.parse(body); },
  });
  for (const err of [
    Object.assign(new SyntaxError("Unexpected token n in JSON at position 0"), { status: 400, type: "entity.parse.failed" }),
    Object.assign(new Error("bad body"), { statusCode: 400 }),
  ]) {
    const res = makeRes();
    handleError(res, err, "test");
    assert.equal(res.statusCode, 400);
    assert.match(res.payload.error.message, /valid JSON/);
  }
  const serverRes = makeRes();
  handleError(serverRes, new SyntaxError("corrupt metrics file"), "test");
  assert.equal(serverRes.statusCode, 500);
  assert.equal(serverRes.payload.error.message, "Internal server error");
});
