// VANTA scorecard page. All values come from /api/health, /api/stats, /api/bench, /api/triage, /api/generate.
const LABELS = ["sqli", "xss", "cmdi", "path_traversal", "insecure_deserialization", "safe"];

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function num(value, digits = 0) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return digits > 0 ? value.toFixed(digits) : Math.round(value).toLocaleString("en-US");
}

function pct(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return `${(value * 100).toFixed(1)}%`;
}

function seconds(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value >= 60) return `${(value / 60).toFixed(1)} min`;
  return `${value.toFixed(1)} s`;
}

async function getJson(url, options) {
  try {
    const res = await fetch(url, options);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function apiError(result, fallback) {
  const message = result && result.data && result.data.error && result.data.error.message;
  return typeof message === "string" ? message : fallback;
}

function safeHttpUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/* ---------- health ---------- */

async function loadHealth() {
  const badge = $("model-state");
  const text = $("model-state-text");
  const result = await getJson("/api/health");
  if (result.ok && result.data && result.data.has_weights) {
    badge.dataset.state = "ready";
    text.textContent = result.data.has_triage ? "model loaded" : "model loaded, no triage head";
  } else if (result.ok) {
    badge.dataset.state = "pending";
    text.textContent = "weights pending";
  } else {
    badge.dataset.state = "error";
    text.textContent = "api unreachable";
  }
}

/* ---------- model card metrics ---------- */

function metricRows(metrics) {
  if (!metrics || metrics.pending || typeof metrics !== "object") return [];
  const lm = metrics.lm || metrics.language_model || {};
  const tri = metrics.triage || metrics.classifier || {};
  const cloud = metrics.cloud || {};
  const rows = [];
  const add = (label, value) => {
    if (value !== null && value !== undefined && value !== "") rows.push([label, String(value)]);
  };
  add("parameters", num(metrics.params !== undefined ? metrics.params : lm.params));
  add("training steps", num(lm.steps !== undefined ? lm.steps : metrics.steps));
  add("tokens seen", num(lm.tokens_seen !== undefined ? lm.tokens_seen : metrics.tokens_seen));
  add("train loss", num(lm.train_loss !== undefined ? lm.train_loss : metrics.train_loss, 3));
  add("val bits per byte", num(lm.val_bpb !== undefined ? lm.val_bpb : metrics.val_bpb, 3));
  add("train time", seconds(lm.elapsed_sec !== undefined ? lm.elapsed_sec : lm.train_seconds !== undefined ? lm.train_seconds : metrics.elapsed_sec !== undefined ? metrics.elapsed_sec : metrics.train_seconds));
  add("seed", lm.seed !== undefined ? lm.seed : metrics.seed);
  add("triage train accuracy", pct(tri.train_accuracy !== undefined ? tri.train_accuracy : metrics.train_accuracy));
  add("triage test accuracy", pct(tri.test_accuracy !== undefined ? tri.test_accuracy : tri.accuracy !== undefined ? tri.accuracy : metrics.test_accuracy));
  add("triage macro F1", pct(tri.macro_f1 !== undefined ? tri.macro_f1 : metrics.macro_f1));
  add("epochs", tri.epochs !== undefined ? tri.epochs : metrics.epochs);
  add("cloud runner", cloud.runner || lm.runner || metrics.runner);
  add("completed", cloud.completed_at || metrics.completed_at);
  return rows;
}

function renderKv(list, rows, emptyText) {
  list.replaceChildren();
  if (rows.length === 0) {
    const row = el("div");
    row.append(el("dt", "", "status"), el("dd", "", emptyText));
    list.append(row);
    return;
  }
  for (const [key, value] of rows) {
    const row = el("div");
    row.append(el("dt", "", key), el("dd", "", value));
    list.append(row);
  }
}

async function loadStats() {
  const list = $("metric-list");
  const result = await getJson("/api/stats");
  if (!result.ok) {
    renderKv(list, [], "Stats endpoint did not answer.");
    return;
  }
  renderKv(list, metricRows(result.data), "No measured training run loaded yet.");
}

/* ---------- tables ---------- */

function tableBlock(title, columns, rows, numericCols = []) {
  const block = el("div", "result-block");
  block.append(el("h3", "", title));
  const wrap = el("div", "table-wrap");
  const table = el("table");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  columns.forEach((column, index) => {
    const th = el("th", numericCols.includes(index) ? "num" : "", column);
    th.scope = "col";
    headRow.append(th);
  });
  thead.append(headRow);
  table.append(thead);
  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    row.forEach((cell, index) => {
      const isNum = numericCols.includes(index);
      const td = el("td", isNum ? "num" : "");
      if (cell instanceof Node) td.append(cell);
      else td.textContent = cell === null || cell === undefined ? "—" : String(cell);
      tr.append(td);
    });
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  block.append(wrap);
  return block;
}

function benchBlocks(bench) {
  const blocks = [];
  if (!bench || bench.pending || typeof bench !== "object") return blocks;

  const lm = bench.lm;
  if (lm && typeof lm === "object") {
    const rows = [];
    if (typeof lm.val_bpb === "number") rows.push(["VANTA-S1", "Held-out bits per byte", num(lm.val_bpb, 3), "lower is better"]);
    if (typeof lm.unigram_bpb === "number") rows.push(["Unigram baseline", "Held-out bits per byte", num(lm.unigram_bpb, 3), "lower is better"]);
    if (typeof lm.n_val_bytes === "number") rows.push(["Validation set", "Bytes scored", num(lm.n_val_bytes), ""]);
    if (typeof lm.params === "number") rows.push(["VANTA-S1", "Parameters", num(lm.params), ""]);
    if (typeof lm.tokens_seen === "number") rows.push(["VANTA-S1", "Training tokens", num(lm.tokens_seen), ""]);
    if (typeof lm.train_seconds === "number") rows.push(["Training run", "Wall time", seconds(lm.train_seconds), lm.runner || ""]);
    if (rows.length) blocks.push({ title: "Language model: held-out compression", columns: ["Model", "Measure", "Value", "Note"], rows, numeric: [2] });
  }

  const tri = bench.triage;
  if (tri && typeof tri === "object") {
    const rows = [];
    const push = (name, obj, note) => {
      if (!obj || typeof obj !== "object") return;
      const accuracy = obj.accuracy !== undefined ? obj.accuracy : obj.test_accuracy;
      rows.push([name, pct(accuracy) || "—", pct(obj.macro_f1) || "—", obj.model || note || "—"]);
    };
    push("VANTA-S1 triage head (own weights)", tri.own, "measured");
    push("Routed model prompt", tri.frontier, "measured");
    push("Majority-class baseline", tri.majority, "baseline");
    if (rows.length) {
      const n = tri.n !== undefined ? tri.n : "?";
      blocks.push({ title: `Code triage on curated test set (n = ${n})`, columns: ["System", "Accuracy", "Macro F1", "Model"], rows, numeric: [1, 2] });
    }
  }

  const ag = bench.agent;
  if (ag && typeof ag === "object") {
    const rows = [];
    const push = (name, obj) => {
      if (!obj || typeof obj !== "object") return;
      const rate = obj.pass_rate !== undefined ? obj.pass_rate : obj.rate;
      let tasks = "—";
      if (obj.passed !== undefined && obj.total !== undefined) tasks = `${obj.passed}/${obj.total}`;
      else if (ag.n !== undefined) tasks = `n = ${ag.n}`;
      rows.push([name, pct(rate) || "—", tasks, obj.model || "—"]);
    };
    push("Baseline: single prompt, no tools", ag.baseline);
    push("VANTA agent: scope guard, tools, skill", ag.vanta);
    if (rows.length) {
      const n = ag.n !== undefined ? ag.n : "?";
      blocks.push({ title: `Agent task suite (n = ${n})`, columns: ["Harness", "Pass rate", "Tasks", "Route"], rows, numeric: [1] });
    }
    if (Array.isArray(ag.areas) && ag.areas.length) {
      const areaRows = ag.areas.map((a) => {
        const total = a.n !== undefined ? a.n : "?";
        const base = a.baseline_passed === null || a.baseline_passed === undefined ? "—" : `${a.baseline_passed}/${total}`;
        const agent = a.vanta_passed === undefined ? "—" : `${a.vanta_passed}/${total}`;
        return [a.label || a.kind, total, base, agent];
      });
      blocks.push({ title: "VANTA four-area agent benchmark", columns: ["Area", "Tasks", "Baseline passed", "VANTA agent passed"], rows: areaRows, numeric: [1, 2, 3] });
    }
  }
  const cmp = bench.compare;
  if (cmp && Array.isArray(cmp.leaderboard) && cmp.leaderboard.length) {
    const rows = cmp.leaderboard.map((r) => {
      const rate = r.pass_rate !== undefined ? r.pass_rate : r.n ? r.passed / r.n : undefined;
      const tasks = r.passed !== undefined && r.n !== undefined ? `${r.passed}/${r.n}` : "—";
      const mode = r.kind === "agent" ? "VANTA harness + tools" : "Single prompt, no tools";
      return [r.entry || r.id || "—", pct(rate) || "—", tasks, mode];
    });
    const unranked = Array.isArray(cmp.unranked) ? cmp.unranked : [];
    const notes = Array.isArray(cmp.notes) ? cmp.notes : [];
    const unrankedText = unranked.length ? `Unranked (no usable score): ${unranked.map((u) => `${u.id} (${u.status})`).join(", ")}. ` : "";
    const keyNote = notes.find((t) => typeof t === "string" && /FRONTIER_API_KEY|paid API key/i.test(t)) || "";
    const note = unrankedText || keyNote ? `${unrankedText}${keyNote}`.trim() : null;
    blocks.push({ title: "Model comparison on the VANTA 13-task suite", columns: ["Entry", "Pass rate", "Passed", "Mode"], rows, numeric: [1, 2], note });
  }
  return blocks;
}

function renderResults(bench) {
  const host = $("results-body");
  host.replaceChildren();
  const blocks = benchBlocks(bench);
  if (blocks.length === 0) {
    host.append(el("p", "empty", bench && bench.pending ? "Measured results are not loaded yet." : "No measured results loaded yet."));
    return;
  }
  for (const block of blocks) {
    host.append(tableBlock(block.title, block.columns, block.rows, block.numeric));
    if (block.note) host.append(el("p", "note", block.note));
  }
  if (bench && typeof bench.updated === "string") host.append(el("p", "note", `Results file updated ${bench.updated}`));
}

function renderPublished(bench) {
  const host = $("published-body");
  host.replaceChildren();
  const rows = bench && Array.isArray(bench.published) ? bench.published : [];
  if (rows.length === 0) {
    host.append(el("p", "empty", "No published comparison rows loaded yet."));
    return;
  }
  const tableRows = rows.map((row) => {
    const cells = [row.model || "—", row.benchmark || "—", row.score || "—"];
    const href = safeHttpUrl(row.source);
    if (href) {
      const link = el("a", "", "source");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      cells.push(link);
    } else {
      cells.push("—");
    }
    cells.push(row.accessed || "—");
    if (row.note) cells.push(row.note);
    return cells;
  });
  const hasNote = rows.some((row) => row.note);
  const columns = ["Model", "Benchmark", "Score", "Source", "Accessed"];
  if (hasNote) columns.push("Note");
  host.append(tableBlock("", columns, tableRows, [2]));
  const tableTitle = host.querySelector("h3");
  if (tableTitle) tableTitle.remove();
}

async function loadBench() {
  const result = await getJson("/api/bench");
  if (!result.ok) {
    $("results-body").replaceChildren(el("p", "empty", "Benchmark endpoint did not answer."));
    $("published-body").replaceChildren(el("p", "empty", "Benchmark endpoint did not answer."));
    return;
  }
  renderResults(result.data);
  renderPublished(result.data);
}

/* ---------- live triage ---------- */

function renderBars(probs) {
  const list = $("triage-bars");
  list.replaceChildren();
  const order = LABELS.slice().sort((a, b) => {
    const pa = typeof probs[a] === "number" ? probs[a] : 0;
    const pb = typeof probs[b] === "number" ? probs[b] : 0;
    return pb - pa;
  });
  for (const label of order) {
    const raw = typeof probs[label] === "number" ? probs[label] : 0;
    const value = Math.max(0, Math.min(1, raw));
    const row = el("li", "bar-row");
    row.append(el("span", "bar-label", label));
    const track = el("span", "bar-track");
    const fill = el("span", "bar-fill");
    fill.style.width = `${(value * 100).toFixed(1)}%`;
    track.append(fill);
    row.append(track);
    row.append(el("span", "bar-pct", `${(value * 100).toFixed(1)}%`));
    list.append(row);
  }
}

async function runTriage() {
  const button = $("triage-run");
  const status = $("triage-status");
  const code = $("triage-code").value;
  status.dataset.kind = "";
  if (!code.trim()) {
    status.dataset.kind = "error";
    status.textContent = "Paste a snippet first.";
    return;
  }
  button.disabled = true;
  status.textContent = "Classifying";
  const result = await getJson("/api/triage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code })
  });
  button.disabled = false;
  if (!result.ok) {
    status.dataset.kind = "error";
    status.textContent = apiError(result, "Triage failed.");
    return;
  }
  const data = result.data;
  if (!data || typeof data.label !== "string" || !data.probs || typeof data.probs !== "object") {
    status.dataset.kind = "error";
    status.textContent = "Unexpected response from triage.";
    return;
  }
  $("triage-result").hidden = false;
  $("triage-label").textContent = data.label;
  $("triage-conf").textContent = `confidence ${(Number(data.confidence) * 100).toFixed(1)}%`;
  renderBars(data.probs);
  status.textContent = `done · ${data.model || "VANTA-S1"}`;
}

/* ---------- live generation ---------- */

async function runGenerate() {
  const button = $("gen-run");
  const status = $("gen-status");
  const out = $("gen-out");
  const meta = $("gen-meta");
  const prompt = $("gen-prompt").value;
  const tokens = Number($("gen-tokens").value);
  const temperature = Number($("gen-temp").value);
  status.dataset.kind = "";
  if (!prompt) {
    status.dataset.kind = "error";
    status.textContent = "Write a prompt first.";
    return;
  }
  button.disabled = true;
  status.textContent = "Running bytes";
  out.textContent = "";
  meta.textContent = "";
  const result = await getJson("/api/generate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt, tokens, temperature, seed: 1337 })
  });
  button.disabled = false;
  if (!result.ok) {
    status.dataset.kind = "error";
    status.textContent = apiError(result, "Generation failed.");
    out.textContent = "No output.";
    return;
  }
  const data = result.data;
  const text = typeof data.text === "string" ? data.text : "";
  out.textContent = text.length > 0 ? text : "(raw bytes were not printable text)";
  meta.textContent = `${data.tokens} tokens · ${data.latency_ms} ms · temperature ${temperature.toFixed(1)} · seed 1337 · ${data.model || "VANTA-S1"}`;
  status.textContent = "done";
}

function init() {
  $("triage-run").addEventListener("click", runTriage);
  $("gen-run").addEventListener("click", runGenerate);
  $("gen-temp").addEventListener("input", (event) => {
    $("gen-temp-out").textContent = Number(event.target.value).toFixed(1);
  });
  loadHealth();
  loadStats();
  loadBench();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
