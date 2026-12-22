import { loadModel } from "../lib/store.js";
import { sendJson, methodNotAllowed, handleError } from "../lib/http.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return methodNotAllowed(res, "GET");
  try {
    const model = loadModel();
    return sendJson(res, 200, {
      ok: true,
      service: "vanta-cloud",
      model: "VANTA-S1",
      has_weights: Boolean(model),
      has_triage: Boolean(model && model.hasCls)
    });
  } catch (err) {
    return handleError(res, err, "health");
  }
}
