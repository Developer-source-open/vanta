# VANTA-S1 triage dataset

Synthetic, curated data for the VANTA-S1 6-class security triage head. It is not
real CVE data and does not measure real-world detection performance.

Labels, in model order:

| Label | Meaning |
| --- | --- |
| `sqli` | SQL query built from string concatenation, formatting or interpolation with a value |
| `xss` | Untrusted value written into HTML without output encoding |
| `cmdi` | Untrusted value passed to a shell command string |
| `path_traversal` | User-controlled path joined to a base directory without a containment check |
| `insecure_deserialization` | Native object deserializer (`pickle`, `yaml.load`, `unserialize`, `ObjectInputStream`, `Marshal.load`, `BinaryFormatter`) fed untrusted data |
| `safe` | Parameterized queries, output encoding, argument arrays, path containment checks, safe loaders, or plain non-security code |

Files:

- `train.jsonl`: 740 template-generated snippets (120 each for the five weakness classes, 140 safe), seed 1337, ASCII, snippets <= 160 bytes.
- `test.jsonl`: 60 hand-written snippets (10 per class) across Python, JavaScript, Rust, Go, Java, PHP, Ruby, C# and JSP. No text appears in train.

Each line is `{"text":"...","label":"..."}`. Regenerate with `python3 vanta/data/prepare_triage.py`.

Limits: template-generated training data teaches surface syntax patterns, not
real vulnerability reasoning. A small model trained on it can only learn local
cues. Do not present these numbers as evidence of real-world security skill.
