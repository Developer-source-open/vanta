// Shared HTTP helpers for VANTA Cloud functions.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  res.end(body);
}

export function requireJsonContentType(req) {
  const header = req?.headers?.["content-type"];
  const type = Array.isArray(header) ? header[0] : header;
  if (typeof type !== "string" || type.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "Content-Type must be application/json");
  }
}

export function methodNotAllowed(res, allow) {
  sendJson(res, 405, { error: { message: `Method not allowed. Use ${allow}.` } }, { allow });
}

function readStream(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      fn();
    };
    req.on("data", (chunk) => {
      if (tooLarge) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      finish(() => {
        if (tooLarge) reject(new HttpError(413, "Request body too large"));
        else resolve(Buffer.concat(chunks).toString("utf8"));
      });
    });
    req.on("error", () => finish(() => reject(new HttpError(400, "Could not read request body"))));
    req.on("aborted", () => finish(() => reject(new HttpError(400, "Request aborted"))));
  });
}

// Accepts either a raw stream (local server, tests) or a body pre-parsed by Vercel.
export async function readJsonBody(req, { maxBytes = 16 * 1024 } = {}) {
  let raw;
  let body;
  try {
    body = req?.body;
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
  if (body !== undefined) {
    if (typeof body === "string") raw = body;
    else if (Buffer.isBuffer(body)) raw = body.toString("utf8");
    else {
      let serialized;
      try {
        serialized = JSON.stringify(body);
      } catch {
        throw new HttpError(400, "Request body must be valid JSON");
      }
      if (serialized === undefined) throw new HttpError(400, "Request body must be valid JSON");
      if (Buffer.byteLength(serialized, "utf8") > maxBytes) throw new HttpError(413, "Request body too large");
      return body;
    }
    if (Buffer.byteLength(raw, "utf8") > maxBytes) throw new HttpError(413, "Request body too large");
  } else if (req?.readableEnded || req?.complete || req?.destroyed) {
    // Vercel's runtime consumed the stream before the handler ran.
    raw = "";
  } else {
    try {
      raw = await readStream(req, maxBytes);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, "Request body must be valid JSON");
    }
  }
  if (raw.trim() === "") throw new HttpError(400, "Request body must be JSON");
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
}

export function handleError(res, err, label) {
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: { message: err.message } });
    return;
  }
  // Body-parser failures from the hosting runtime are client errors, not 500s.
  const status = Number(err?.status || err?.statusCode);
  if (err?.type === "entity.parse.failed" || status === 400) {
    sendJson(res, 400, { error: { message: "Request body must be valid JSON" } });
    return;
  }
  // Log only a short server-side note; never echo request contents.
  console.error(`vanta-cloud ${label} error: ${String(err?.name || "Error")}: ${String(err?.message || "")}`.slice(0, 300));
  sendJson(res, 500, { error: { message: "Internal server error" } });
}
