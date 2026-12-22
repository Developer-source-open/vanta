//! Minimal JSON string handling for triage JSONL files (no serde dependency).

use crate::model::LABELS;

#[derive(Clone, Debug, PartialEq)]
pub struct TriageExample {
    pub text: String,
    pub label: String,
    pub label_idx: usize,
}

pub fn label_index(label: &str) -> Option<usize> {
    LABELS.iter().position(|&l| l == label)
}

/// Parse a JSON string literal starting at `start` (which must be the opening
/// quote). Returns the decoded string and the index after the closing quote.
fn parse_json_string(chars: &[char], start: usize) -> Result<(String, usize), String> {
    if chars.get(start) != Some(&'"') {
        return Err("expected opening quote".into());
    }
    let mut out = String::new();
    let mut i = start + 1;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '"' => return Ok((out, i + 1)),
            '\\' => {
                i += 1;
                let e = *chars.get(i).ok_or("unterminated escape")?;
                match e {
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    '/' => out.push('/'),
                    'b' => out.push('\u{0008}'),
                    'f' => out.push('\u{000C}'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    'u' => {
                        let hex: String = chars
                            .get(i + 1..i + 5)
                            .ok_or("short unicode escape")?
                            .iter()
                            .collect();
                        let code =
                            u32::from_str_radix(&hex, 16).map_err(|_| "bad unicode escape")?;
                        let ch = char::from_u32(code).ok_or("invalid unicode scalar")?;
                        out.push(ch);
                        i += 4;
                    }
                    other => return Err(format!("unsupported escape \\{other}")),
                }
                i += 1;
            }
            c if (c as u32) < 0x20 => return Err("control character in JSON string".into()),
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    Err("unterminated JSON string".into())
}

/// Find a top-level key's value and return the raw slice starting at the value.
fn find_key(chars: &[char], key: &str) -> Option<usize> {
    let needle: Vec<char> = format!("\"{key}\"").chars().collect();
    let mut i = 0;
    while i + needle.len() <= chars.len() {
        if chars[i..i + needle.len()] == needle[..] {
            let mut j = i + needle.len();
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if j < chars.len() && chars[j] == ':' {
                j += 1;
                while j < chars.len() && chars[j].is_whitespace() {
                    j += 1;
                }
                return Some(j);
            }
        }
        i += 1;
    }
    None
}

pub fn parse_triage_jsonl(content: &str) -> Result<Vec<TriageExample>, String> {
    let mut out = Vec::new();
    for (lineno, line) in content.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        let text_at = find_key(&chars, "text")
            .ok_or_else(|| format!("line {}: missing \"text\"", lineno + 1))?;
        let (text, _) = parse_json_string(&chars, text_at)
            .map_err(|e| format!("line {}: text: {e}", lineno + 1))?;
        let label_at = find_key(&chars, "label")
            .ok_or_else(|| format!("line {}: missing \"label\"", lineno + 1))?;
        let (label, _) = parse_json_string(&chars, label_at)
            .map_err(|e| format!("line {}: label: {e}", lineno + 1))?;
        let label_idx = label_index(&label)
            .ok_or_else(|| format!("line {}: unknown label \"{label}\"", lineno + 1))?;
        out.push(TriageExample {
            text,
            label,
            label_idx,
        });
    }
    if out.is_empty() {
        return Err("no examples found".into());
    }
    Ok(out)
}

pub fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_triage_jsonl_escapes_and_fields() {
        let raw = "{\"label\": \"sqli\", \"text\": \"db.query(\\\"SELECT * FROM t WHERE a = '\\\" + a)\"}\n\n{\"text\":\"ok\",\"label\":\"safe\"}\n";
        let rows = parse_triage_jsonl(raw).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].label, "sqli");
        assert_eq!(rows[0].label_idx, 0);
        assert_eq!(
            rows[0].text,
            "db.query(\"SELECT * FROM t WHERE a = '\" + a)"
        );
        assert_eq!(rows[1].label, "safe");
        assert_eq!(rows[1].label_idx, 5);
    }

    #[test]
    fn test_parse_triage_jsonl_invalid() {
        assert!(parse_triage_jsonl("{\"text\":\"x\",\"label\":\"nope\"}").is_err());
        assert!(parse_triage_jsonl("{\"text\":\"x\"}").is_err());
        assert!(parse_triage_jsonl("not json").is_err());
        assert!(parse_triage_jsonl("").is_err());
        assert!(parse_triage_jsonl("{\"text\":\"x\",\"label\":\"safe\"} trailing").is_ok());
        assert!(parse_triage_jsonl("{\"text\":\"bad\\q\",\"label\":\"safe\"}").is_err());
    }

    #[test]
    fn test_json_escape_roundtrip() {
        let s = "a\"b\\c\nd\te";
        let esc = json_escape(s);
        let chars: Vec<char> = format!("\"{esc}\"").chars().collect();
        let (back, _) = parse_json_string(&chars, 0).unwrap();
        assert_eq!(back, s);
    }
}
