// Unit tests for chatCompletion: bearer token header and budget growth on reasoning length cuts.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chatCompletion } from "../lib/common.mjs";

function startServer(responder) {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body || "{}");
      seen.push({ max_tokens: payload.max_tokens, authorization: req.headers.authorization || null });
      const out = responder(seen.length, payload);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, seen }));
  });
}

const reply = (content, finish = "stop") => ({
  model: "mock-model",
  choices: [{ message: { role: "assistant", content }, finish_reason: finish }],
});

test("chatCompletion grows max_tokens when reasoning returns empty content with finish_reason=length", async () => {
  const mock = await startServer((call) => (call === 1 ? reply("", "length") : reply("final answer")));
  try {
    const res = await chatCompletion({
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      models: ["reasoner"],
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 1000,
      retryDelays: [0, 0],
      apiKey: "test-token",
    });
    assert.equal(res.content, "final answer");
    assert.equal(res.attempts, 2);
    assert.deepEqual(mock.seen.map((s) => s.max_tokens), [1000, 2000]);
    assert.deepEqual(mock.seen.map((s) => s.authorization), ["Bearer test-token", "Bearer test-token"]);
  } finally {
    mock.server.close();
  }
});

test("chatCompletion does not retry an empty length cut at the 16384 cap", async () => {
  const mock = await startServer(() => reply("", "length"));
  try {
    await assert.rejects(
      chatCompletion({
        baseUrl: `http://127.0.0.1:${mock.port}/v1`,
        models: ["reasoner"],
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 16384,
        retryDelays: [0, 0],
      }),
      /empty content \(finish_reason=length\)/,
    );
    assert.equal(mock.seen.length, 1);
  } finally {
    mock.server.close();
  }
});
