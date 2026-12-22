import { readDataJson } from "../lib/store.js";
import { sendJson, methodNotAllowed, handleError } from "../lib/http.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return methodNotAllowed(res, "GET");
  try {
    const metrics = readDataJson("metrics.json");
    if (metrics === null) return sendJson(res, 200, { pending: true });
    return sendJson(res, 200, metrics);
  } catch (err) {
    return handleError(res, err, "stats");
  }
}
