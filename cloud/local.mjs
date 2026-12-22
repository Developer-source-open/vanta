import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import health from "./api/health.js";
import stats from "./api/stats.js";
import bench from "./api/bench.js";
import generate from "./api/generate.js";
import triage from "./api/triage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");

const API_ROUTES = {
  "/api/health": health,
  "/api/stats": stats,
  "/api/bench": bench,
  "/api/generate": generate,
  "/api/triage": triage
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

function plain(res, status, text, extra = {}) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", ...extra });
  res.end(text);
}

async function handle(req, res) {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return plain(res, 400, "Bad request");
  }

  if (pathname.startsWith("/api/")) {
    const route = API_ROUTES[pathname];
    if (!route) {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      return res.end(JSON.stringify({ error: { message: "Not found" } }));
    }
    await route(req, res);
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return plain(res, 405, "Method not allowed", { allow: "GET, HEAD" });
  }

  const rel = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(publicDir, `.${rel}`);
  if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
    return plain(res, 403, "Forbidden");
  }
  let data;
  try {
    data = fs.readFileSync(filePath);
  } catch {
    return plain(res, 404, "Not found");
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "content-type": MIME[ext] || "application/octet-stream",
    "content-length": data.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  if (req.method === "HEAD") res.end();
  else res.end(data);
}

export function createLocalServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error("vanta-cloud local request failed:", String(err?.message || err));
      if (!res.headersSent) plain(res, 500, "Internal server error");
      else if (!res.writableEnded) res.end();
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 4100);
  const host = process.env.HOST || "127.0.0.1";
  const server = createLocalServer();
  server.listen(port, host, () => {
    console.log(`VANTA Cloud listening on http://${host}:${port}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}
