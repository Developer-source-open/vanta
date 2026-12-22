export const DEFAULT_BASE_URL = "https://nitrogen-cloud.vercel.app/v1";
export const DEFAULT_MODEL = "deepseek/deepseek-v4:free";
export const DEFAULT_UNCENSORED_MODEL = "koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic";

export class ProviderError extends Error {
  constructor(message, { status = null, body = null, cause = null } = {}) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.body = body;
    this.cause = cause;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function trimUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

export function getConfig(env = process.env) {
  const timeout = Number(env.VANTA_TIMEOUT_MS);
  const maxTokens = Number(env.VANTA_MAX_TOKENS);
  return {
    baseUrl: trimUrl(env.VANTA_BASE_URL) || DEFAULT_BASE_URL,
    model: (env.VANTA_MODEL || "").trim() || DEFAULT_MODEL,
    uncensoredModel: (env.VANTA_UNCENSORED_MODEL || "").trim() || DEFAULT_UNCENSORED_MODEL,
    apiKey: (env.VANTA_API_KEY || "").trim(),
    apiUrl: trimUrl(env.VANTA_API_URL),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 90000,
    maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 2048,
  };
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms).unref?.();
  return controller.signal;
}

function extractReplyText(data) {
  const choice = data?.choices?.[0];
  const message = choice?.message;
  if (!message || typeof message !== "object") return { text: "", finishReason: choice?.finish_reason ?? null };
  const raw = [message.content, message.reasoning_content, message.reasoning]
    .find((value) => typeof value === "string" && value.trim().length > 0);
  return { text: raw || "", finishReason: choice?.finish_reason ?? null };
}

/** Call an OpenAI-compatible /chat/completions endpoint. Retries once on 429/5xx/network errors. */
export async function chatCompletion({
  baseUrl,
  apiKey = "",
  model,
  messages,
  maxTokens = 2048,
  temperature = 0.2,
  timeoutMs = 90000,
  retries = 1,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
} = {}) {
  const base = trimUrl(baseUrl);
  if (!base) throw new ProviderError("baseUrl is required");
  if (!model?.trim()) throw new ProviderError("model is required");
  if (!Array.isArray(messages) || messages.length === 0) throw new ProviderError("messages must be a non-empty array");
  if (typeof fetchImpl !== "function") throw new ProviderError("fetch is not available in this runtime");

  const headers = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const body = { model, messages };
  if (Number.isFinite(maxTokens)) body.max_tokens = maxTokens;
  if (Number.isFinite(temperature)) body.temperature = temperature;

  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let response;
    try {
      response = await fetchImpl(`${base}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: timeoutSignal(timeoutMs),
      });
    } catch (error) {
      lastError = new ProviderError(`provider request failed (${model} @ ${base}): ${error?.message || error}`, { cause: error });
      if (attempt < retries) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      throw lastError;
    }

    if (!response.ok) {
      let text = "";
      try {
        text = (await response.text()).slice(0, 600);
      } catch {
        // ignore body read failure
      }
      lastError = new ProviderError(`provider returned ${response.status} for ${model}: ${text || response.statusText}`, {
        status: response.status,
        body: text,
      });
      if ((response.status === 429 || response.status >= 500) && attempt < retries) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      throw lastError;
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw new ProviderError(`provider returned invalid JSON for ${model}: ${error?.message || error}`, { cause: error });
    }
    if (!data || !Array.isArray(data.choices) || data.choices.length === 0) {
      throw new ProviderError(`provider returned no choices for ${model}`);
    }
    const { text, finishReason } = extractReplyText(data);
    return {
      text,
      model: typeof data.model === "string" && data.model ? data.model : model,
      finish_reason: finishReason,
      usage: data.usage || null,
    };
  }
  throw lastError || new ProviderError("provider request failed");
}

/** Build a { model, chat(messages, overrides) } object for the agent loop. */
export function createProvider(config, { fetchImpl = globalThis.fetch, sleep = defaultSleep, modelOverride = null } = {}) {
  const model = modelOverride || config.model;
  return {
    model,
    config,
    async chat(messages, overrides = {}) {
      return chatCompletion({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model,
        messages,
        maxTokens: config.maxTokens,
        timeoutMs: config.timeoutMs,
        fetchImpl,
        sleep,
        ...overrides,
      });
    },
  };
}

async function postJson(url, payload, { fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  if (typeof fetchImpl !== "function") throw new ProviderError("fetch is not available in this runtime");
  let response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: timeoutSignal(timeoutMs),
    });
  } catch (error) {
    throw new ProviderError(`request failed (${url}): ${error?.message || error}`, { cause: error });
  }
  const text = await response.text();
  if (!response.ok) {
    throw new ProviderError(`VANTA Cloud returned ${response.status} for ${url}: ${text.slice(0, 400)}`, { status: response.status, body: text });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ProviderError(`VANTA Cloud returned invalid JSON for ${url}: ${error?.message || error}`, { cause: error });
  }
}

/** Call the VANTA-S1 classifier through the VANTA Cloud API. */
export async function triageRemote({ apiUrl, code, fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  const base = trimUrl(apiUrl);
  if (!base) {
    throw new ProviderError("VANTA_API_URL is not set; export it with the VANTA Cloud base URL (for example https://vanta.vercel.app)");
  }
  if (typeof code !== "string" || !code.trim()) throw new ProviderError("triage requires non-empty code text");
  const data = await postJson(`${base}/api/triage`, { code }, { fetchImpl, timeoutMs });
  if (!data || typeof data.label !== "string") {
    throw new ProviderError("VANTA Cloud triage response is missing a label");
  }
  return data;
}

/** Call the VANTA-S1 byte-level generator through the VANTA Cloud API. */
export async function generateRemote({ apiUrl, prompt, tokens = 32, temperature = 0.8, seed = 1337, fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  const base = trimUrl(apiUrl);
  if (!base) {
    throw new ProviderError("VANTA_API_URL is not set; export it with the VANTA Cloud base URL (for example https://vanta.vercel.app)");
  }
  if (typeof prompt !== "string") throw new ProviderError("generate requires a prompt string");
  const payload = { prompt, tokens, temperature };
  if (Number.isFinite(seed)) payload.seed = seed;
  return postJson(`${base}/api/generate`, payload, { fetchImpl, timeoutMs });
}

/** GET a VANTA Cloud health or stats endpoint. */
export async function getRemote(apiUrl, endpoint, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const base = trimUrl(apiUrl);
  if (!base) throw new ProviderError("VANTA_API_URL is not set");
  if (typeof fetchImpl !== "function") throw new ProviderError("fetch is not available in this runtime");
  let response;
  try {
    response = await fetchImpl(`${base}${endpoint}`, { method: "GET", signal: timeoutSignal(timeoutMs) });
  } catch (error) {
    throw new ProviderError(`request failed (${base}${endpoint}): ${error?.message || error}`, { cause: error });
  }
  const text = await response.text();
  if (!response.ok) {
    throw new ProviderError(`VANTA Cloud returned ${response.status} for ${endpoint}: ${text.slice(0, 300)}`, { status: response.status, body: text });
  }
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}
