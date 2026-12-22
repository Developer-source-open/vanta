import { classify } from "../lib/model.js";
import { loadModel } from "../lib/store.js";
import { HttpError, sendJson, methodNotAllowed, requireJsonContentType, readJsonBody, isPlainObject, handleError } from "../lib/http.js";

const MAX_BODY_BYTES = 8 * 1024;
const MAX_CODE_BYTES = 2000;

export default async function handler(req, res) {
  if (req.method !== "POST") return methodNotAllowed(res, "POST");
  try {
    requireJsonContentType(req);
    const body = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
    if (!isPlainObject(body)) throw new HttpError(400, "Request body must be a JSON object");

    const code = body.code;
    if (typeof code !== "string") throw new HttpError(400, "code must be a string");
    const codeBytes = Buffer.byteLength(code, "utf8");
    if (codeBytes === 0) throw new HttpError(400, "code must not be empty");
    if (codeBytes > MAX_CODE_BYTES) throw new HttpError(400, `code must be at most ${MAX_CODE_BYTES} bytes`);

    const model = loadModel();
    if (!model) {
      return sendJson(res, 503, { error: { message: "VANTA-S1 weights not loaded yet" } });
    }
    if (!model.hasCls) {
      return sendJson(res, 503, { error: { message: "VANTA-S1 triage head not loaded yet" } });
    }

    const result = classify(model, code);
    const probs = {};
    model.labels.forEach((label, index) => {
      probs[label] = result.probs[index];
    });
    return sendJson(res, 200, {
      label: result.label,
      confidence: result.confidence,
      probs,
      model: "VANTA-S1"
    });
  } catch (err) {
    return handleError(res, err, "triage");
  }
}
