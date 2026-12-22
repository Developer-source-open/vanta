// Heuristic grading for security-review outputs.
// A finding matches when the CWE id appears with the file name and a line number
// within +-2 of the seeded line in the same local text window.

function cweRegex(cwe) {
  const num = String(cwe).toUpperCase().replace(/^CWE[-_ ]?/, "");
  return new RegExp(`cwe[-_ ]?0*${Number(num)}\\b`, "gi");
}

export function gradeReviewOutput(output, expectedFindings) {
  const text = String(output || "");
  const cweMentions = new Set();
  for (const m of text.matchAll(/\bcwe[-_ ]?(\d{1,4})\b/gi)) cweMentions.add(`CWE-${m[1]}`);

  const hits = [];
  for (const exp of expectedFindings) {
    const fileBase = exp.file.split(/[\\/]/).pop().toLowerCase();
    const fileFull = exp.file.toLowerCase();
    let found = false;
    let nearby = null;
    for (const m of text.matchAll(cweRegex(exp.cwe))) {
      const start = Math.max(0, m.index - 240);
      const end = Math.min(text.length, m.index + m[0].length + 240);
      const win = text.slice(start, end).toLowerCase();
      const fileOk = win.includes(fileBase) || win.includes(fileFull);
      const nums = [...win.matchAll(/\b(\d{1,5})\b/g)].map((x) => Number(x[1]));
      const lineOk = nums.some((n) => Math.abs(n - exp.line) <= 2);
      if (fileOk && lineOk) {
        found = true;
        nearby = { file_ok: true, line_ok: true };
        break;
      }
      if (!nearby && (fileOk || lineOk)) nearby = { file_ok: fileOk, line_ok: lineOk };
    }
    hits.push({
      file: exp.file,
      line: exp.line,
      cwe: String(exp.cwe).toUpperCase(),
      found,
      nearby,
    });
  }
  const expectedCwes = new Set(expectedFindings.map((e) => String(e.cwe).toUpperCase()));
  const extraCwes = [...cweMentions].filter((c) => !expectedCwes.has(c));
  const matched = hits.filter((h) => h.found).length;
  return {
    pass: hits.length > 0 && matched === hits.length,
    matched,
    expected: hits.length,
    hits,
    cwe_mentions: [...cweMentions],
    extra_cwe_mentions: extraCwes,
  };
}
