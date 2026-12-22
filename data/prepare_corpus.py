#!/usr/bin/env python3
"""Build the VANTA-S1 training corpus from public sources.

Usage: python3 prepare_corpus.py [--work /tmp/vanta-data-work] [--out ./corpus]

Sources are downloaded if missing. Outputs train.txt, val.txt, MANIFEST.json.
Whole documents are held out for val.txt; common long lines are removed from val
so it does not overlap train.
"""
import argparse
import hashlib
import json
import os
import random
import re
import unicodedata
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

SOURCES = {
    "owasp.zip": "https://codeload.github.com/OWASP/CheatSheetSeries/zip/refs/heads/master",
    "cwe.zip": "https://cwe.mitre.org/data/xml/cwec_latest.xml.zip",
    "kev.json": "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
    "pat.zip": "https://codeload.github.com/swisskyrepo/PayloadsAllTheThings/zip/refs/heads/master",
    "z0f.zip": "https://codeload.github.com/0xZ0F/Z0FCourse_ReverseEngineering/zip/refs/heads/master",
}

ASCII_MAP = {
    "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-",
    "\u2014": "-", "\u2026": "...", "\u00a0": " ", "\u2022": "-", "\u00b7": "-",
    "\u2192": "->", "\u2190": "<-", "\u2264": "<=", "\u2265": ">=", "\u00d7": "x",
}


def fetch(path: Path, url: str) -> None:
    if path.exists() and path.stat().st_size > 1000:
        return
    print(f"fetch {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "vanta-data/1.0"})
    with urllib.request.urlopen(req, timeout=180) as r, open(path, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)


def clean_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    for k, v in ASCII_MAP.items():
        text = text.replace(k, v)
    out = []
    for ch in text:
        o = ord(ch)
        if ch in "\n\t":
            out.append(ch)
        elif 32 <= o < 127:
            out.append(ch)
        elif ch in "\f\v":
            out.append("\n")
        else:
            decomposed = unicodedata.normalize("NFKD", ch)
            base = "".join(c for c in decomposed if 32 <= ord(c) < 127)
            out.append(base)
    text = "".join(out)
    lines, seen, kept = text.split("\n"), set(), []
    for line in lines:
        line = line.rstrip()
        if len(line) > 200:
            line = line[:200].rstrip()
        if not line:
            if kept and kept[-1] != "":
                kept.append("")
            continue
        if len(line) >= 40:
            if line in seen:
                continue
            seen.add(line)
        kept.append(line)
    text = "\n".join(kept).strip()
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text


def docs_from_zip(path: Path, prefix_ok, suffix=".md"):
    zf = zipfile.ZipFile(path)
    out = []
    for name in sorted(zf.namelist()):
        if not name.endswith(suffix) or not prefix_ok(name):
            continue
        try:
            raw = zf.read(name).decode("utf-8", "replace")
        except Exception:
            continue
        out.append((name, raw))
    return out


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def cwe_docs(path: Path):
    zf = zipfile.ZipFile(path)
    xml_name = zf.namelist()[0]
    root = ET.fromstring(zf.read(xml_name))
    out = []
    for w in root.iter():
        if local_name(w.tag) != "Weakness":
            continue
        wid, name = w.get("ID", "?"), w.get("Name", "Weakness")
        parts = [f"CWE-{wid}: {name}"]
        for child in w:
            tag = local_name(child.tag)
            if tag in ("Description", "Extended_Description") and child.text:
                parts.append(child.text.strip())
            elif tag == "Potential_Mitigations":
                for mit in child:
                    for d in mit:
                        if local_name(d.tag) == "Description" and d.text:
                            parts.append("Mitigation: " + d.text.strip())
            elif tag == "Common_Consequences":
                notes = 0
                for cons in child:
                    for note in cons:
                        if local_name(note.tag) == "Note" and note.text and notes < 2:
                            parts.append("Impact: " + note.text.strip())
                            notes += 1
        out.append((f"CWE-{wid}", "\n\n".join(parts)))
    return out


def kev_docs(path: Path):
    data = json.load(open(path))
    out = []
    for v in data.get("vulnerabilities", []):
        text = (
            f"CVE: {v.get('cveID','?')}\n"
            f"Vendor: {v.get('vendorProject','')}  Product: {v.get('product','')}\n"
            f"Vulnerability: {v.get('vulnerabilityName','')}\n"
            f"Description: {v.get('shortDescription','')}\n"
            f"Required action: {v.get('requiredAction','')}\n"
            f"Known ransomware use: {v.get('knownRansomwareCampaignUse','')}"
        )
        out.append((v.get("cveID", "kev"), text))
    return out


def rust_docs(cap_bytes=2_000_000):
    roots = sorted(Path.home().glob(".cargo/registry/src/*"))
    if not roots:
        return []
    root = roots[0]
    wanted = ["serde-1.0.230", "serde_json-1.0.157", "axum-0.8.9", "tokio-1.54.2",
              "serde_derive-1.0.230", "axum-core-0.5.6", "rand-0.10.5", "memmap2-0.9.12"]
    out, used = [], 0
    for crate in wanted:
        cdir = root / crate
        if not cdir.is_dir():
            continue
        files = sorted(cdir.rglob("*.rs"))
        for f in files:
            if used >= cap_bytes:
                break
            try:
                text = f.read_text("utf-8", "replace")
            except Exception:
                continue
            if len(text) < 200:
                continue
            text = text[:30_000]
            rel = str(f.relative_to(root))
            out.append((rel, text))
            used += len(text.encode())
    return out


def synthetic_transcripts(n=120, seed=1337):
    rng = random.Random(seed)
    files = ["src/auth.rs", "src/db.rs", "src/handler.rs", "src/path.rs", "src/template.rs",
             "src/exec.rs", "src/lib.rs", "app/login.js", "app/render.js", "re/crackme.bin"]
    funcs = ["login", "load_user", "render_profile", "read_report", "run_ping", "find_user", "save_note"]
    issues = [
        ("sql injection", "build the query with bound parameters", "src/db.rs"),
        ("missing authorization check", "verify the session user owns the record", "src/auth.rs"),
        ("command injection", "pass arguments as an array, not through a shell", "src/exec.rs"),
        ("path traversal", "canonicalize the path and require the base prefix", "src/path.rs"),
        ("unsafe HTML output", "escape the value or use textContent", "src/template.rs"),
        ("insecure deserialization", "parse JSON or use a safe loader", "src/handler.rs"),
    ]
    tasks = ["review", "code", "re", "triage"]
    out = []
    for i in range(n):
        kind = tasks[i % len(tasks)]
        f = rng.choice(files)
        fn = rng.choice(funcs)
        issue, fix, where = rng.choice(issues)
        if kind == "review":
            t = (f"TASK: Review {f} for {issue} in {fn}.\n"
                 f"THOUGHT: Start by reading {f} to find the sink used by {fn}.\n"
                 f'ACTION: {{"tool":"read_file","args":{{"path":"{f}"}}}}\n'
                 f"OBSERVATION: pub fn {fn}(input: &str) -> Result<String, Error> {{ ... uses input near a sink ... }}\n"
                 f"THOUGHT: The value reaches the sink without validation. Check callers next.\n"
                 f'ACTION: {{"tool":"search","args":{{"pattern":"{fn}","path":"src"}}}}\n'
                 f"OBSERVATION: src/handler.rs:41: let out = {fn}(&req.value)?;\n"
                 f"THOUGHT: The request value is attacker controlled, so the pattern is reachable.\n"
                 f"FINAL: Finding at {where}: {issue} in {fn}. {fix[0].upper() + fix[1:]}.\n")
        elif kind == "code":
            t = (f"TASK: Add {fn} in {f} and make the tests pass.\n"
                 f"THOUGHT: Read the failing test first.\n"
                 f'ACTION: {{"tool":"read_file","args":{{"path":"tests/{fn}.rs"}}}}\n'
                 f"OBSERVATION: #[test] fn rejects_bad_input() {{ assert!(!{fn}(\"../etc/passwd\")); }}\n"
                 f"THOUGHT: Write the smallest function that satisfies the test.\n"
                 f'ACTION: {{"tool":"write_file","args":{{"path":"{f}","content":"pub fn {fn}(s: &str) -> bool {{ !s.contains(\"..\") }}"}}}}\n'
                 f"OBSERVATION: wrote {f} (42 bytes)\n"
                 f"THOUGHT: Run the test to verify.\n"
                 f'ACTION: {{"tool":"run_command","args":{{"command":"cargo test {fn}"}}}}\n'
                 f"OBSERVATION: test result: ok. 1 passed; 0 failed\n"
                 f"FINAL: Implemented {fn} in {f}; cargo test passes.\n")
        elif kind == "re":
            bin_obs = 'strings="usage: ./crackme <key>", "try again", "correct"'
            t = (f"TASK: Statically inspect {f} for the input check that guards the flag.\n"
                 f"THOUGHT: Identify the file type and hashes first.\n"
                 f'ACTION: {{"tool":"inspect_binary","args":{{"path":"{f}"}}}}\n'
                 f"OBSERVATION: size=18432 bytes magic=0x7f454c46 {bin_obs}\n"
                 f"THOUGHT: The strings point at the comparison branch. Look for comparisons near the success string.\n"
                 f'ACTION: {{"tool":"run_command","args":{{"command":"objdump -d {f} | head -40"}}}}\n'
                 f"OBSERVATION: cmp dword ptr [rbp-4], 0x5a31 ; jne fail\n"
                 f"THOUGHT: The compared constant is 0x5a31. Report the static observation only.\n"
                 f"FINAL: Static evidence shows a comparison with 0x5a31 before the success branch in {f}.\n")
        else:
            t = (f"TASK: Triage a code snippet for the most likely weakness class.\n"
                 f"THOUGHT: Send the snippet to the local VANTA-S1 triage endpoint.\n"
                 f'ACTION: {{"tool":"triage_code","args":{{"code":"let q = format!(\\"SELECT * FROM users WHERE id = {{}}\\", id);"}}}}\n'
                 f"OBSERVATION: {{\"label\":\"sqli\",\"confidence\":0.91}}\n"
                 f"THOUGHT: The model flags string-built SQL. Confirm with the security review skill.\n"
                 f"FINAL: Likely {issue}. {fix[0].upper() + fix[1:]}.\n")
        out.append((f"synth-{i:03d}", t))
    return out


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def doc_block(source: str, name: str, text: str) -> str:
    return f"===== DOC: {source}:{name} =====\n\n{text}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", default="/tmp/vanta-data-work")
    ap.add_argument("--out", default=str(Path(__file__).parent / "corpus"))
    args = ap.parse_args()
    work, out = Path(args.work), Path(args.out)
    work.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    for fn, url in SOURCES.items():
        fetch(work / fn, url)

    groups = []  # (source, license, url, docs[(name,text)], val_every)

    owasp = docs_from_zip(work / "owasp.zip", lambda n: "/cheatsheets/" in n and n.count("/") == 2)
    groups.append(("owasp", "CC BY-SA 4.0 (OWASP Cheat Sheet Series)", SOURCES["owasp.zip"],
                   [(n.split("/")[-1], t) for n, t in owasp], 19))

    groups.append(("cwe", "MITRE CWE terms of use", SOURCES["cwe.zip"], cwe_docs(work / "cwe.zip"), 17))

    groups.append(("kev", "U.S. Government public domain (CISA KEV)", SOURCES["kev.json"],
                   kev_docs(work / "kev.json"), 9))

    pat = docs_from_zip(work / "pat.zip", lambda n: "/" in n)
    groups.append(("payloads", "MIT (PayloadsAllTheThings)", SOURCES["pat.zip"],
                   [(n.split("/", 1)[1], t) for n, t in pat], 17))

    z0f = docs_from_zip(work / "z0f.zip", lambda n: "/" in n)
    groups.append(("re-course", "AGPL-3.0 (Z0FCourse_ReverseEngineering) used as corpus text with attribution",
                   SOURCES["z0f.zip"], [(n.split("/", 1)[1], t) for n, t in z0f], 9))

    groups.append(("rust", "MIT / Apache-2.0 (local cargo registry crate sources)", "~/.cargo/registry/src/*",
                   rust_docs(), 13))

    groups.append(("synthetic", "synthetic, generated by prepare_corpus.py (seed 1337)",
                   "prepare_corpus.py", synthetic_transcripts(), 0))

    train_blocks, val_blocks, sources_meta, skipped = [], [], [], []
    total_train, total_val = 0, 0
    for source, lic, url, docs, val_every in groups:
        tr, va, tr_bytes, va_bytes = [], [], 0, 0
        for i, (name, raw) in enumerate(docs):
            text = clean_text(raw)
            if len(text) < 200:
                skipped.append(f"{source}:{name}")
                continue
            # synthetic: last ~7% to val; others: every Nth doc
            is_val = (i >= len(docs) - 8) if source == "synthetic" else (val_every and i % val_every == val_every - 1)
            if is_val:
                va.append(doc_block(source, name, text))
                va_bytes += len(text.encode())
            else:
                tr.append(doc_block(source, name, text))
                tr_bytes += len(text.encode())
        if not tr:
            skipped.append(f"{source}: ALL")
        train_blocks.extend(tr)
        val_blocks.extend(va)
        total_train += tr_bytes
        total_val += va_bytes
        sources_meta.append({
            "source": source, "url_or_path": url, "license": lic,
            "docs_train": len(tr), "docs_val": len(va),
            "bytes_train": tr_bytes, "bytes_val": va_bytes,
            "sha256_train": sha("\n\n".join(tr).encode()) if tr else "",
            "sha256_val": sha("\n\n".join(va).encode()) if va else "",
        })

    train_text = "\n\n".join(train_blocks) + "\n"
    val_text = "\n\n".join(val_blocks) + "\n"
    # Remove val lines >= 40 chars that also appear in train, so val is unseen.
    train_lines = {ln for ln in train_text.split("\n") if len(ln) >= 40}
    clean_val_lines = []
    for ln in val_text.split("\n"):
        if len(ln) >= 40 and ln in train_lines:
            continue
        clean_val_lines.append(ln)
    val_text = re.sub(r"\n{3,}", "\n\n", "\n".join(clean_val_lines)).strip() + "\n"
    total_val = len(val_text.encode())

    (out / "train.txt").write_text(train_text, encoding="ascii", errors="replace")
    (out / "val.txt").write_text(val_text, encoding="ascii", errors="replace")
    manifest = {
        "generated_by": "vanta/data/prepare_corpus.py",
        "sources": sources_meta,
        "totals": {
            "train_bytes": total_train, "val_bytes": total_val,
            "train_docs": sum(s["docs_train"] for s in sources_meta),
            "val_docs": sum(s["docs_val"] for s in sources_meta),
            "val_fraction": round(total_val / max(1, total_train + total_val), 4),
            "sha256_train": sha(train_text.encode()), "sha256_val": sha(val_text.encode()),
        },
        "skipped_docs": skipped[:40],
        "notes": "Synthetic triage/agent transcripts are separate (vanta/data/triage). Whole documents are held out for val; shared long lines were removed from val. ctf-wiki was tried but has only 12 English docs (mostly contribution guides), so it was not used.",
    }
    (out / "MANIFEST.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest["totals"], indent=2))
    for s in sources_meta:
        print(f"{s['source']:10s} train_docs={s['docs_train']:4d} val_docs={s['docs_val']:3d} bytes_train={s['bytes_train']:8d} bytes_val={s['bytes_val']:7d}")


if __name__ == "__main__":
    main()
