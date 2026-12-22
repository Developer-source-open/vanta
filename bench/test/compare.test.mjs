// Unit tests for the model comparison merge, ranking and markdown rendering.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCompare, entryFromEvalResult, isRankedModel, modelKey, renderMarkdown } from "../run_model_compare.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

const AGENT_REF = {
  config: { model: "upstage/solar-mini-4-5-free" },
  summary: {
    agent: {
      n: 13,
      passed: 13,
      pass_rate: 1,
      by_kind: {
        coding: { n: 5, passed: 5, pass_rate: 1 },
        review: { n: 4, passed: 4, pass_rate: 1 },
        re: { n: 2, passed: 2, pass_rate: 1 },
        data: { n: 2, passed: 2, pass_rate: 1 },
      },
    },
  },
};

function fakeEvalResult({ coding = 0, review = 0, re = 0, data = 0, errorTasks = [] } = {}) {
  const counts = { coding: 5, review: 4, re: 2, data: 2 };
  const passCounts = { coding, review, re, data };
  const tasks = [];
  for (const [kind, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) {
      const id = `${kind}-${i + 1}`;
      const isError = errorTasks.includes(id);
      const pass = !isError && i < passCounts[kind];
      tasks.push({
        id,
        kind,
        modes: {
          baseline: {
            pass,
            detail: isError ? "error: all models failed: HTTP 503" : pass ? "ok" : "missed",
            duration_ms: 10,
            responded_model: isError ? undefined : "provider/model-a",
          },
        },
      });
    }
  }
  return { tasks };
}

test("entryFromEvalResult counts passes, per-kind and responded model", () => {
  const entry = entryFromEvalResult({
    id: "provider/model-a",
    baseUrl: "https://gateway.example/v1",
    result: fakeEvalResult({ coding: 5, review: 4 }),
  });
  assert.equal(entry.key, "provider/model-a@https://gateway.example/v1");
  assert.equal(entry.status, "ok");
  assert.equal(entry.n, 13);
  assert.equal(entry.passed, 9);
  assert.equal(entry.errors, 0);
  assert.equal(entry.by_kind.coding.pass_rate, 1);
  assert.equal(entry.by_kind.re.passed, 0);
  assert.deepEqual(entry.responded_models, ["provider/model-a"]);
  assert.equal(entry.error, null);
});

test("entryFromEvalResult marks partial and error runs", () => {
  const partial = entryFromEvalResult({
    id: "m",
    baseUrl: "https://x/v1",
    result: fakeEvalResult({ coding: 1, errorTasks: ["review-1", "re-1"] }),
  });
  assert.equal(partial.status, "partial");
  assert.equal(partial.errors, 2);
  assert.match(partial.error, /HTTP 503/);
  const allError = entryFromEvalResult({
    id: "m",
    baseUrl: "https://x/v1",
    result: { tasks: ["coding-1", "coding-2"].map((id) => ({ id, kind: "coding", modes: { baseline: { pass: false, detail: "error: HTTP 401" } } })) },
  });
  assert.equal(allError.status, "error");
});

test("buildCompare ranks the agent first, keeps existing rows and excludes unranked models", () => {
  const strong = entryFromEvalResult({ id: "big/model", baseUrl: "https://gw/v1", result: fakeEvalResult({ coding: 5, review: 4 }) });
  const old = entryFromEvalResult({ id: "old/model", baseUrl: "https://gw/v1", result: fakeEvalResult({ coding: 3, review: 2 }) });
  const rateLimited = { key: modelKey("paid/frontier", "https://paid/v1"), id: "paid/frontier", base_url: "https://paid/v1", status: "rate_limited", n: 0, passed: 0, pass_rate: null, error: "HTTP 429" };
  const compare = buildCompare({
    existing: { models: [old] },
    runs: [strong, rateLimited],
    agentRef: AGENT_REF,
    updated: "2026-12-22",
  });
  assert.equal(compare.suite.n, 13);
  assert.equal(compare.models.length, 3);
  assert.deepEqual(
    compare.leaderboard.map((r) => [r.rank, r.kind, r.passed]),
    [
      [1, "agent", 13],
      [2, "baseline", 9],
      [3, "baseline", 5],
    ],
  );
  assert.equal(compare.leaderboard[0].pass_rate, 1);
  assert.match(compare.leaderboard[1].entry, /big\/model \(no tools, single prompt\)/);
  assert.ok(compare.models.find((m) => m.id === "paid/frontier" && m.status === "rate_limited"));
  assert.equal(compare.leaderboard.some((r) => /paid\/frontier/.test(r.entry)), false);
});

test("buildCompare ranks partial rows with their task-error count", () => {
  const partial = entryFromEvalResult({
    id: "partial/model",
    baseUrl: "https://gw/v1",
    result: fakeEvalResult({ coding: 5, review: 2, data: 1, errorTasks: ["review-3", "review-4", "re-1", "re-2"] }),
  });
  assert.equal(partial.status, "partial");
  const compare = buildCompare({ runs: [partial], agentRef: AGENT_REF, updated: "2026-12-22" });
  assert.equal(compare.leaderboard.length, 2);
  assert.equal(compare.leaderboard[1].passed, 8);
  assert.equal(compare.leaderboard[1].errors, 4);
  assert.equal(compare.leaderboard[1].status, "partial");
  assert.match(compare.leaderboard[1].entry, /partial: 4 task errors/);
  assert.equal(compare.leaderboard[1].by_kind.data.passed, 1);
  const md = renderMarkdown(compare);
  assert.match(md, /partial\/model \(no tools, single prompt, partial: 4 task errors\) \| 8\/13 \|/);
  assert.doesNotMatch(md, /Unranked/);
});

test("buildCompare replaces a row with the same model key and keeps different base URLs apart", () => {
  const base = { id: "m", base_url: "https://a/v1", status: "ok", n: 13, passed: 5, pass_rate: 0.3846, by_kind: {} };
  const existing = { models: [{ ...base, key: modelKey("m", "https://a/v1/") }, { ...base, base_url: "https://b/v1", passed: 7, key: modelKey("m", "https://b/v1") }] };
  const rerun = { ...base, key: modelKey("m", "https://a/v1"), passed: 8, pass_rate: 0.6154 };
  const compare = buildCompare({ existing, runs: [rerun], agentRef: null });
  assert.equal(compare.models.length, 2);
  const a = compare.models.find((x) => x.base_url === "https://a/v1");
  const b = compare.models.find((x) => x.base_url === "https://b/v1");
  assert.equal(a.passed, 8);
  assert.equal(b.passed, 7);
  assert.equal(compare.reference_agent, null);
});

test("buildCompare adds the shipped same-model baseline and ranks clean runs ahead of partial ties", () => {
  const refFull = {
    ...AGENT_REF,
    summary: {
      ...AGENT_REF.summary,
      baseline: {
        n: 13,
        passed: 8,
        pass_rate: 0.6154,
        by_kind: {
          coding: { n: 5, passed: 4, pass_rate: 0.8 },
          review: { n: 4, passed: 4, pass_rate: 1 },
          re: { n: 2, passed: 0, pass_rate: 0 },
          data: { n: 2, passed: 0, pass_rate: 0 },
        },
      },
    },
  };
  const partial = entryFromEvalResult({
    id: "reflection/beam-contributor",
    baseUrl: "https://gw/v1",
    result: fakeEvalResult({ coding: 4, review: 4, errorTasks: ["re-1", "re-2"] }),
  });
  assert.equal(partial.status, "partial");
  const compare = buildCompare({ runs: [partial], agentRef: refFull, updated: "2026-12-22" });
  assert.deepEqual(
    compare.leaderboard.map((r) => [r.rank, r.kind, r.passed, r.errors ?? 0]),
    [
      [1, "agent", 13, 0],
      [2, "baseline", 8, 0],
      [3, "baseline", 8, 2],
    ],
  );
  assert.equal(compare.leaderboard[1].entry, "upstage/solar-mini-4-5-free (no tools, single prompt; same model as VANTA Agent)");
  const md = renderMarkdown(compare);
  assert.match(md, /\| 2 \| upstage\/solar-mini-4-5-free \(no tools, single prompt; same model as VANTA Agent\) \| 8\/13 \| 61\.5% \| 4\/5 \| 4\/4 \| 0\/2 \| 0\/2 \|/);
  assert.match(md, /\| 3 \| reflection\/beam-contributor \(no tools, single prompt, partial: 2 task errors\) \| 8\/13 \|/);
});

test("isRankedModel accepts ok and partial rows only", () => {
  assert.equal(isRankedModel({ status: "ok" }), true);
  assert.equal(isRankedModel({ status: "partial" }), true);
  for (const status of ["timeout", "error", "rate_limited", undefined, null]) {
    assert.equal(isRankedModel({ status }), false, `status ${status} must not be ranked`);
  }
  assert.equal(isRankedModel(null), false);
});

test("buildCompare orders equal scores by task-error count and keeps rate-limited rows out of the table", () => {
  // Ids are chosen so alphabetical order is the reverse of the expected rank; only the error-count sort can produce this order.
  const clean = entryFromEvalResult({ id: "z-clean/model", baseUrl: "https://gw/v1", result: fakeEvalResult({ coding: 4, review: 4 }) });
  const twoErrors = entryFromEvalResult({ id: "m-two/model", baseUrl: "https://gw/v1", result: fakeEvalResult({ coding: 4, review: 4, errorTasks: ["re-1", "re-2"] }) });
  const threeErrors = entryFromEvalResult({ id: "a-three/model", baseUrl: "https://gw/v1", result: fakeEvalResult({ coding: 4, review: 4, errorTasks: ["re-1", "re-2", "data-1"] }) });
  const rateLimited = { key: modelKey("rl/model", "https://gw/v1"), id: "rl/model", base_url: "https://gw/v1", status: "rate_limited", n: 0, passed: 0, pass_rate: null, error: "HTTP 429" };
  const compare = buildCompare({ runs: [threeErrors, twoErrors, clean, rateLimited], agentRef: null, updated: "2026-12-22" });
  assert.deepEqual(
    compare.leaderboard.map((r) => [r.rank, r.entry, r.errors]),
    [
      [1, "z-clean/model (no tools, single prompt)", 0],
      [2, "m-two/model (no tools, single prompt, partial: 2 task errors)", 2],
      [3, "a-three/model (no tools, single prompt, partial: 3 task errors)", 3],
    ],
  );
  const md = renderMarkdown(compare);
  assert.match(md, /\| 1 \| z-clean\/model \(no tools, single prompt\) \| 8\/13 \|/);
  assert.match(md, /Unranked \(not counted as a score\):\n- rl\/model @ https:\/\/gw\/v1: rate_limited/);
  assert.doesNotMatch(md, /\| [0-9] \| rl\/model/);
});

test("build_bench excludes partial rows from unranked and lists the same-model baseline row", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vanta-bench-test-"));
  try {
    const out = path.join(dir, "bench.json");
    execFileSync(process.execPath, ["scripts/build_bench.mjs", "--out", out], { cwd: ROOT, stdio: "pipe" });
    const bench = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.equal(bench.compare.leaderboard.length, 4);
    assert.deepEqual(bench.compare.leaderboard.map((r) => r.passed), [13, 9, 8, 8]);
    assert.match(bench.compare.leaderboard[2].entry, /same model as VANTA Agent/);
    assert.deepEqual(bench.compare.unranked.map((u) => u.status).sort(), ["error", "timeout", "timeout", "timeout"]);
    for (const id of ["stealth/glyph-cluster", "reflection/beam-contributor"]) {
      assert.equal(bench.compare.unranked.some((u) => u.id === id), false, `${id} is ranked and must not be unranked`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("renderMarkdown prints the ranked table and unranked notes", () => {
  const ok = entryFromEvalResult({ id: "big/model", baseUrl: "https://gw/v1", result: fakeEvalResult({ coding: 5, review: 4 }) });
  const failed = { key: modelKey("paid/frontier", "https://paid/v1"), id: "paid/frontier", base_url: "https://paid/v1", status: "error", n: 13, passed: 0, pass_rate: 0, error: "HTTP 401 PAID_MODEL_AUTH_REQUIRED" };
  const md = renderMarkdown(buildCompare({ runs: [ok, failed], agentRef: AGENT_REF, updated: "2026-12-22" }));
  assert.match(md, /\| 1 \| VANTA Agent \(harness \+ tools, upstage\/solar-mini-4-5-free\) \| 13\/13 \| 100% \| 5\/5 \| 4\/4 \| 2\/2 \| 2\/2 \|/);
  assert.match(md, /\| 2 \| big\/model \(no tools, single prompt\) \| 9\/13 \| 69\.2% \| 5\/5 \| 4\/4 \| 0\/2 \| 0\/2 \|/);
  assert.match(md, /Unranked \(not counted as a score\):/);
  assert.match(md, /paid\/frontier @ https:\/\/paid\/v1: error \(HTTP 401 PAID_MODEL_AUTH_REQUIRED\)/);
});
