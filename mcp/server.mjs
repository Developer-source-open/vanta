#!/usr/bin/env node
// VANTA MCP server over stdio: newline-delimited JSON-RPC 2.0.
// Run: node mcp/server.mjs   (configure as a stdio MCP server in any MCP client)
import { createVantaMcpServer } from "./lib/core.mjs";

const MAX_LINE_BYTES = 1024 * 1024;
const server = createVantaMcpServer({ env: process.env });
let buffer = "";
let discarding = false;

function send(message) {
  if (message) process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } });
    return;
  }
  send(server.handle(message));
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  let data = chunk;
  if (discarding) {
    const nl = data.indexOf("\n");
    if (nl === -1) return;
    data = data.slice(nl + 1);
    discarding = false;
  }
  buffer += data;
  let newline;
  while ((newline = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    handleLine(line);
  }
  if (Buffer.byteLength(buffer, "utf8") > MAX_LINE_BYTES) {
    buffer = "";
    discarding = true;
    send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request line too large (limit 1 MiB)" } });
  }
});

process.stdin.on("end", () => {
  if (!discarding && buffer.trim()) handleLine(buffer);
});
