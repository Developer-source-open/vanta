import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  chatCompletion,
  createProvider,
  getConfig,
  triageRemote,
  generateRemote,
  ProviderError,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  DEFAULT_UNCENSORED_MODEL,
} from "../lib/providers.mjs";

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn({ base: `http://127.0.0.1:${port}/v1`, root: `http://127.0.0.1:${port}` });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("getConfig reads defaults and env overrides", () => {
  const defaults = getConfig({});
  assert.equal(defaults.baseUrl, DEFAULT_BASE_URL);
  assert.equal(defaults.model, DEFAULT_MODEL);
  assert.equal(defaults.uncensoredModel, DEFAULT_UNCENSORED_MODEL);
  assert.equal(defaults.apiUrl, "");
  assert.equal(defaults.timeoutMs, 90000);

  const custom = getConfig({
    VANTA_BASE_URL: "https://route.example/v1///",
    VANTA_MODEL: "custom/model",
    VANTA_FALLBACK_MODELS: "backup/one, backup/two ,",
    VANTA_UNCENSORED_MODEL: "custom/unc",
    VANTA_API_KEY: " k ",
    VANTA_API_URL: "https://vanta.example/",
    VANTA_TIMEOUT_MS: "1234",
    VANTA_MAX_TOKENS: "777",
    VANTA_TEMPERATURE: "0",
    VANTA_REQUEST_DELAY_MS: "1500",
  });
  assert.equal(custom.baseUrl, "https://route.example/v1");
  assert.equal(custom.model, "custom/model");
  assert.deepEqual(custom.fallbackModels, ["backup/one", "backup/two"]);
  assert.deepEqual(defaults.fallbackModels, []);
  assert.equal(custom.uncensoredModel, "custom/unc");
  assert.equal(custom.apiKey, "k");
  assert.equal(custom.apiUrl, "https://vanta.example");
  assert.equal(custom.timeoutMs, 1234);
  assert.equal(custom.maxTokens, 777);
  assert.equal(custom.temperature, 0);
  assert.equal(defaults.temperature, 0.2);
  assert.equal(custom.requestDelayMs, 1500);
  assert.equal(defaults.requestDelayMs, 0);
});

test("chatCompletion retries a 503 then succeeds and sends auth + model", async () => {
  let calls = 0;
  let seenAuth = null;
  let seenBody = null;
  await withServer(async (req, res) => {
    calls++;
    seenAuth = req.headers.authorization;
    seenBody = JSON.parse(await readBody(req));
    if (calls === 1) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "busy" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: "routed/model", choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage: { total_tokens: 3 } }));
  }, async ({ base }) => {
    const reply = await chatCompletion({
      baseUrl: base,
      apiKey: "secret-key",
      model: "test/model",
      messages: [{ role: "user", content: "ping" }],
      sleep: async () => {},
    });
    assert.equal(reply.text, "OK");
    assert.equal(reply.model, "routed/model");
    assert.equal(reply.finish_reason, "stop");
    assert.equal(calls, 2);
    assert.equal(seenAuth, "Bearer secret-key");
    assert.equal(seenBody.model, "test/model");
    assert.equal(seenBody.messages[0].content, "ping");
  });
});

test("chatCompletion falls back to reasoning_content when content is empty", async () => {
  await withServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: null, reasoning_content: "reasoned answer" }, finish_reason: "length" }] }));
    });
  }, async ({ base }) => {
    const reply = await chatCompletion({ baseUrl: base, model: "m", messages: [{ role: "user", content: "x" }] });
    assert.equal(reply.text, "reasoned answer");
    assert.equal(reply.finish_reason, "length");
  });
});

test("chatCompletion does not retry a 400 and reports the status", async () => {
  let calls = 0;
  await withServer((req, res) => {
    calls++;
    req.resume();
    req.on("end", () => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad model" } }));
    });
  }, async ({ base }) => {
    await assert.rejects(
      () => chatCompletion({ baseUrl: base, model: "bad", messages: [{ role: "user", content: "x" }], sleep: async () => {} }),
      (error) => error instanceof ProviderError && error.status === 400 && /bad model/.test(error.message),
    );
    assert.equal(calls, 1);
  });
});

test("chatCompletion wraps network errors after one retry", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new Error("connect ECONNREFUSED");
  };
  await assert.rejects(
    () => chatCompletion({ baseUrl: "http://127.0.0.1:9/v1", model: "m", messages: [{ role: "user", content: "x" }], fetchImpl, sleep: async () => {} }),
    (error) => error instanceof ProviderError && /request failed/.test(error.message) && /ECONNREFUSED/.test(error.message),
  );
  assert.equal(calls, 2);
});

test("createProvider binds config model and forwards messages", async () => {
  let seenModel = null;
  await withServer(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    seenModel = body.model;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "pong" } }] }));
  }, async ({ base }) => {
    const provider = createProvider({ ...getConfig({}), baseUrl: base, model: "bound/model" });
    const reply = await provider.chat([{ role: "user", content: "ping" }]);
    assert.equal(reply.text, "pong");
    assert.equal(provider.model, "bound/model");
    assert.equal(seenModel, "bound/model");
  });
});

test("createProvider rotates to a fallback model on 429 and returns to the primary", async () => {
  const seen = [];
  await withServer(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    seen.push(body.model);
    if (body.model === "primary/model") {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "rate limit reached" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "from backup" } }] }));
  }, async ({ base }) => {
    const provider = createProvider({ ...getConfig({}), baseUrl: base, model: "primary/model", fallbackModels: ["backup/model"] });
    assert.deepEqual(provider.models, ["primary/model", "backup/model"]);
    assert.equal(provider.activeModel, "primary/model");
    const reply = await provider.chat([{ role: "user", content: "ping" }]);
    assert.equal(reply.text, "from backup");
    assert.deepEqual(seen, ["primary/model", "backup/model"]);
    assert.equal(provider.activeModel, "backup/model");
    assert.equal(provider.rotate(), "primary/model");
  });
});

test("triageRemote and generateRemote call VANTA Cloud endpoints and validate base URL", async () => {
  const seen = [];
  await withServer(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    seen.push({ url: req.url, body });
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/api/triage") {
      res.end(JSON.stringify({ label: "sqli", confidence: 0.91, probs: [0.91, 0.01, 0.01, 0.01, 0.01, 0.05], model: "VANTA-S1" }));
    } else if (req.url === "/api/generate") {
      res.end(JSON.stringify({ text: "hello", tokens: 5, model: "VANTA-S1" }));
    } else {
      res.writeHead(404);
      res.end("{}");
    }
  }, async ({ root }) => {
    const triage = await triageRemote({ apiUrl: root, code: "query(f'SELECT {x}')" });
    assert.equal(triage.label, "sqli");
    assert.equal(seen[0].body.code, "query(f'SELECT {x}')");

    const generated = await generateRemote({ apiUrl: root, prompt: "hi", tokens: 5, temperature: 0.5, seed: 7 });
    assert.equal(generated.text, "hello");
    assert.deepEqual(seen[1].body, { prompt: "hi", tokens: 5, temperature: 0.5, seed: 7 });

    await assert.rejects(() => triageRemote({ apiUrl: "", code: "x" }), /VANTA_API_URL is not set/);
    await assert.rejects(() => generateRemote({ apiUrl: "http://127.0.0.1:9", prompt: "x" }), ProviderError);
  });
});
