// Tests for the scorecard page script (cloud/public/app.js) without a browser.
// The script runs in a Node vm with a small fake DOM, so the benchmark table and note logic is checked directly.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_SOURCE = fs.readFileSync(path.join(HERE, "..", "public", "app.js"), "utf8");

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.className = "";
    this._text = "";
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.value = "";
  }
  append(...nodes) {
    for (const node of nodes) {
      if (typeof node === "string") this._text += node;
      else {
        node.parent = this;
        this.children.push(node);
      }
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this._text = "";
    this.append(...nodes);
  }
  querySelector(selector) {
    const tag = selector.toUpperCase();
    const walk = (node) => {
      for (const child of node.children) {
        if (child.tagName === tag) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
  }
  addEventListener() {}
  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
}

function loadApp() {
  const elements = new Map();
  const document = {
    readyState: "loading",
    addEventListener() {},
    createElement: (tag) => new FakeNode(tag),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new FakeNode("div"));
      return elements.get(id);
    },
  };
  const sandbox = { document, Node: FakeNode, console, URL };
  vm.runInNewContext(APP_SOURCE, sandbox, { filename: "cloud/public/app.js" });
  return { sandbox, elements };
}

function sampleBench({ unranked = true } = {}) {
  return {
    updated: "2026-12-22",
    compare: {
      leaderboard: [
        { rank: 1, entry: "VANTA Agent (harness + tools, upstage/solar-mini-4-5-free)", kind: "agent", passed: 13, n: 13, pass_rate: 1 },
        { rank: 2, entry: "stealth/glyph-cluster (no tools, single prompt, partial: 3 task errors)", kind: "baseline", passed: 9, n: 13, pass_rate: 0.6923, errors: 3 },
        { rank: 3, entry: "stealth/glyph-cluster (no tools, single prompt, partial: 0 task errors)", kind: "baseline", passed: 8, n: 13, pass_rate: 0.6154, errors: 0 },
      ],
      unranked: unranked ? [{ id: "nvidia/nemotron-3.5-lightning:free", status: "timeout" }, { id: "recursive/flint-v1.1:free", status: "error" }] : [],
      notes: [
        "Models with status ok or partial are ranked.",
        "Other entries use no tools. The VANTA Agent entry has tools, so this compares the shipped agent with strong single-prompt models, not with frontier-lab agent products.",
        "Frontier-lab flagship models need a paid API key: set the repository secret FRONTIER_API_KEY and dispatch .github/workflows/eval-compare.yml with the provider base URL and model ids to add rows.",
      ],
    },
  };
}

test("benchBlocks maps comparison rows and shows the unranked list with the paid-key note", () => {
  const { sandbox } = loadApp();
  const blocks = sandbox.benchBlocks(sampleBench());
  assert.equal(blocks.length, 1);
  const block = blocks[0];
  assert.equal(block.title, "Model comparison on the VANTA 13-task suite");
  // Copy vm-realm arrays into this realm before deep comparison.
  assert.deepEqual(Array.from(block.columns), ["Entry", "Pass rate", "Passed", "Mode"]);
  assert.deepEqual(Array.from(block.rows[0]), [
    "VANTA Agent (harness + tools, upstage/solar-mini-4-5-free)",
    "100.0%",
    "13/13",
    "VANTA harness + tools",
  ]);
  assert.deepEqual(Array.from(block.rows[1]), [
    "stealth/glyph-cluster (no tools, single prompt, partial: 3 task errors)",
    "69.2%",
    "9/13",
    "Single prompt, no tools",
  ]);
  assert.match(block.note, /^Unranked \(no usable score\): nvidia\/nemotron-3\.5-lightning:free \(timeout\), recursive\/flint-v1\.1:free \(error\)\. /);
  assert.match(block.note, /FRONTIER_API_KEY/);
  assert.doesNotMatch(block.note, /frontier-lab agent products/);
});

test("benchBlocks omits the note when nothing is unranked and no paid-key note exists", () => {
  const { sandbox } = loadApp();
  const bench = sampleBench({ unranked: false });
  bench.compare.notes = ["Other entries use no tools, not with frontier-lab agent products."];
  const blocks = sandbox.benchBlocks(bench);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].note, null);
});

test("renderResults puts the comparison table and its note into the results host", () => {
  const { sandbox, elements } = loadApp();
  sandbox.renderResults(sampleBench());
  const host = elements.get("results-body");
  assert.equal(host.children.length, 3);
  const block = host.children[0];
  assert.equal(block.tagName, "DIV");
  assert.equal(block.querySelector("h3").textContent, "Model comparison on the VANTA 13-task suite");
  const rows = block.querySelector("tbody").children;
  assert.equal(rows.length, 3);
  const firstCells = rows[0].children.map((cell) => cell.textContent);
  assert.deepEqual(firstCells, ["VANTA Agent (harness + tools, upstage/solar-mini-4-5-free)", "100.0%", "13/13", "VANTA harness + tools"]);
  const note = host.children[1];
  assert.equal(note.tagName, "P");
  assert.equal(note.className, "note");
  assert.match(note.textContent, /Unranked \(no usable score\):/);
  assert.match(note.textContent, /FRONTIER_API_KEY/);
  assert.equal(host.children[2].textContent, "Results file updated 2026-12-22");
});
