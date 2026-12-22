#!/usr/bin/env bash
# One command that checks the whole VANTA build.
# Usage: bash scripts/finish-line.sh   (set SKIP_LIVE=1 to skip the deployed URL check)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
LIVE_URL="${VANTA_LIVE_URL:-https://vanta-security-gold.vercel.app}"
fail() { echo "FINISH-LINE FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

echo "== 1. Rust fmt, clippy and tests =="
(
  cd crates
  cargo fmt --all --check
  cargo clippy --workspace --all-targets --offline -- -D warnings
  cargo test --workspace --offline
) || fail "Rust checks failed"
ok "Rust fmt/clippy/tests"

echo "== 2. Checkpoint and measured results exist and parse =="
test -s artifacts/vanta-s1.bin || fail "missing artifacts/vanta-s1.bin"
test -s cloud/data/weights.json || fail "missing cloud/data/weights.json"
test -s cloud/data/parity.json || fail "missing cloud/data/parity.json"
for f in bench/results/lm.json bench/results/triage.json bench/results/agent.json bench/results/compare.json cloud/data/bench.json cloud/data/metrics.json; do
  test -s "$f" || fail "missing $f"
done
node - <<'NODE'
const fs = require("node:fs");
const need = {
  "bench/results/lm.json": (d) => typeof d.val?.vanta_s1_bpb === "number",
  "bench/results/triage.json": (d) => typeof d.models?.own?.accuracy === "number" && !d.models.own.skipped,
  "bench/results/agent.json": (d) => typeof d.summary?.baseline?.pass_rate === "number" && typeof d.summary?.agent?.pass_rate === "number",
  "bench/results/compare.json": (d) => Array.isArray(d.leaderboard) && d.leaderboard.length > 0 && Array.isArray(d.models) && d.models.every((m) => typeof m.status === "string") && d.leaderboard.every((r) => typeof r.passed === "number" && typeof r.n === "number"),
  "cloud/data/bench.json": (d) => typeof d.lm?.val_bpb === "number" && typeof d.triage?.own?.accuracy === "number" && d.published?.length > 0 && Array.isArray(d.compare?.leaderboard) && d.compare.leaderboard.length > 0,
  "cloud/data/metrics.json": (d) => d.params === 2170566 && typeof d.lm?.val_bpb === "number"
};
for (const [file, check] of Object.entries(need)) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!check(data)) { console.error(`invalid or incomplete: ${file}`); process.exit(1); }
  console.log(`  parsed ${file}`);
}
NODE
ok "measured results parse"

echo "== 3. Node suites (cloud, parity, agent, bench, MCP) =="
node --test cloud/test/*.test.mjs agent/test/*.test.mjs bench/test/*.test.mjs mcp/test/*.test.mjs > /tmp/vanta-finish-tests.log 2>&1 || { tail -40 /tmp/vanta-finish-tests.log; fail "Node tests failed"; }
grep -E "^ℹ (tests|pass|fail)" /tmp/vanta-finish-tests.log | tail -3
grep -q "^ℹ fail 0" /tmp/vanta-finish-tests.log || fail "a Node test failed"
grep -q "\[parity\] ok" /tmp/vanta-finish-tests.log || fail "real JS/Rust parity test did not run"
ok "Node suites + real parity"

echo "== 4. Local cloud server with real data =="
PORT="${VANTA_FINISH_PORT:-4199}"
HOST=127.0.0.1 PORT="$PORT" node cloud/local.mjs > /tmp/vanta-finish-server.log 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do
  curl -fsS -m 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break
  sleep 0.2
done
HEALTH="$(curl -fsS -m 5 "http://127.0.0.1:$PORT/api/health")" || fail "local /api/health did not answer"
echo "$HEALTH" | grep -q '"has_weights":true' || fail "local server has no weights"
curl -fsS -m 5 -X POST "http://127.0.0.1:$PORT/api/triage" -H 'content-type: application/json' \
  -d '{"code":"el.innerHTML = location.hash;"}' | grep -q '"model":"VANTA-S1"' || fail "local /api/triage failed"
BAD_LOCAL="$(curl -s -m 5 -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/triage" -H 'content-type: application/json' -d '{oops')"
[ "$BAD_LOCAL" = "400" ] || fail "local malformed JSON returned HTTP $BAD_LOCAL (expected 400)"
curl -fsS -m 5 -X POST "http://127.0.0.1:$PORT/api/generate" -H 'content-type: application/json' \
  -d '{"prompt":"fn main() {","tokens":8,"temperature":0.2}' | grep -q '"model":"VANTA-S1"' || fail "local /api/generate failed"
curl -fsS -m 5 "http://127.0.0.1:$PORT/api/bench" | grep -q '"published"' || fail "local /api/bench failed"
ok "local cloud API (health, triage, generate, bench)"
kill "$SERVER_PID" 2>/dev/null || true
trap - EXIT

echo "== 5. Live deployment =="
if [ "${SKIP_LIVE:-0}" = "1" ]; then
  echo "skipped (SKIP_LIVE=1)"
else
  curl -fsS -m 20 "$LIVE_URL/api/health" | grep -q '"has_weights":true' || fail "live health check failed: $LIVE_URL/api/health"
  curl -fsS -m 20 "$LIVE_URL/" | grep -q "VANTA" || fail "live page check failed: $LIVE_URL/"
  curl -fsS -m 20 "$LIVE_URL/api/bench" | grep -q '"published"' || fail "live bench check failed: $LIVE_URL/api/bench"
  curl -fsS -m 20 -X POST "$LIVE_URL/api/triage" -H 'content-type: application/json' \
    -d '{"code":"el.innerHTML = location.hash;"}' | grep -q '"model":"VANTA-S1"' || fail "live triage check failed"
  BAD_LIVE="$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST "$LIVE_URL/api/triage" -H 'content-type: application/json' -d '{oops')"
  [ "$BAD_LIVE" = "400" ] || fail "live malformed JSON returned HTTP $BAD_LIVE (expected 400)"
  ok "live $LIVE_URL"
fi

echo "== 6. Docs and limits statement =="
for f in README.md docs/model-card.md docs/report.md docs/spec.md bench/report.md bench/published_benchmarks.md mcp/README.md LICENSE; do
  test -s "$f" || fail "missing $f"
done
grep -qi "not.*top 1\|not \"top 1\"\|cannot compete" README.md || fail "README limits statement missing"
grep -qi "cannot compete\|not.*frontier" docs/model-card.md || fail "model card limits statement missing"
grep -qi "not.*top 1\|unreleased models have no public" docs/report.md || fail "limits statement missing"
ok "docs present with limits statements"

echo "FINISH-LINE PASS"
