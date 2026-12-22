import { generate } from "../lib/model.js";
import { loadModel } from "../lib/store.js";
import { HttpError, sendJson, methodNotAllowed, requireJsonContentType, readJsonBody, isPlainObject, handleError } from "../lib/http.js";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_PROMPT_BYTES = 4000;

export default async function handler(req, res) {
  if (req.method !== "POST") return methodNotAllowed(res, "POST");
  try {
    requireJsonContentType(req);
    const body = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
    if (!isPlainObject(body)) throw new HttpError(400, "Request body must be a JSON object");

    const prompt = body.prompt;
    if (typeof prompt !== "string") throw new HttpError(400, "prompt must be a string");
    const promptBytes = Buffer.byteLength(prompt, "utf8");
    if (promptBytes === 0) throw new HttpError(400, "prompt must not be empty");
    if (promptBytes > MAX_PROMPT_BYTES) throw new HttpError(400, `prompt must be at most ${MAX_PROMPT_BYTES} bytes`);

    let tokens = 32;
    if (body.tokens !== undefined && body.tokens !== null) {
      if (typeof body.tokens !== "number" || !Number.isFinite(body.tokens)) throw new HttpError(400, "tokens must be a number");
      tokens = Math.min(64, Math.max(1, Math.trunc(body.tokens)));
    }
    let temperature = 0.7;
    if (body.temperature !== undefined && body.temperature !== null) {
      if (typeof body.temperature !== "number" || !Number.isFinite(body.temperature)) {
        throw new HttpError(400, "temperature must be a number");
      }
      temperature = Math.min(1.2, Math.max(0, body.temperature));
    }
    let seed = 1337;
    if (body.seed !== undefined && body.seed !== null) {
      if (typeof body.seed !== "number" || !Number.isInteger(body.seed)) throw new HttpError(400, "seed must be an integer");
      seed = body.seed;
    }

    const model = loadModel();
    if (!model) {
      return sendJson(res, 503, { error: { message: "VANTA-S1 weights not loaded yet" } });
    }

    const started = performance.now();
    const result = generate(model, prompt, { tokens, temperature, seed });
    const latency_ms = Math.round((performance.now() - started) * 10) / 10;
    return sendJson(res, 200, {
      text: result.text,
      tokens: result.generated,
      latency_ms,
      model: "VANTA-S1"
    });
  } catch (err) {
    return handleError(res, err, "generate");
  }
}
