// Classification metrics for the VANTA triage eval.
import { LABELS, round } from "./common.mjs";

export function majorityLabel(rows, trainRows) {
  const source = trainRows && trainRows.length ? "train.jsonl" : "test.jsonl (train.jsonl missing)";
  const counts = {};
  for (const lab of LABELS) counts[lab] = 0;
  for (const r of trainRows && trainRows.length ? trainRows : rows) {
    if (LABELS.includes(r.label)) counts[r.label] += 1;
  }
  let best = LABELS[0];
  for (const lab of LABELS) if (counts[lab] > counts[best]) best = lab;
  return { label: best, source, counts };
}

// rows: [{label}], preds: array of label string | null | "invalid"
export function triageMetrics(rows, preds) {
  const cols = [...LABELS, "invalid"];
  const confusion = {};
  for (const t of LABELS) {
    confusion[t] = {};
    for (const c of cols) confusion[t][c] = 0;
  }
  const perClass = {};
  for (const lab of LABELS) perClass[lab] = { tp: 0, fp: 0, fn: 0, support: 0, predicted: 0 };
  let correct = 0;
  let invalid = 0;
  for (let i = 0; i < rows.length; i++) {
    const truth = rows[i].label;
    let pred = preds[i];
    if (!LABELS.includes(pred)) pred = "invalid";
    if (pred === "invalid") invalid += 1;
    confusion[truth][pred] += 1;
    perClass[truth].support += 1;
    if (pred !== "invalid") perClass[pred].predicted += 1;
    if (pred === truth) {
      correct += 1;
      perClass[truth].tp += 1;
    } else {
      perClass[truth].fn += 1;
      if (pred !== "invalid") perClass[pred].fp += 1;
    }
  }
  const perClassOut = {};
  let macroF1 = 0;
  let macroClasses = 0;
  for (const lab of LABELS) {
    const c = perClass[lab];
    const precision = c.tp + c.fp > 0 ? c.tp / (c.tp + c.fp) : 0;
    const recall = c.tp + c.fn > 0 ? c.tp / (c.tp + c.fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    perClassOut[lab] = {
      precision: round(precision),
      recall: round(recall),
      f1: round(f1),
      support: c.support,
      predicted: c.predicted,
    };
    if (c.support > 0) {
      macroF1 += f1;
      macroClasses += 1;
    }
  }
  const n = rows.length;
  return {
    n,
    accuracy: n ? round(correct / n) : null,
    correct,
    invalid,
    macro_f1: macroClasses ? round(macroF1 / macroClasses) : null,
    per_class: perClassOut,
    confusion,
  };
}
