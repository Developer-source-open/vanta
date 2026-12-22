#[cfg(test)]
mod hidden_grader_tests {
    use super::*;

    fn v(items: &[&str]) -> Option<Vec<String>> {
        Some(items.iter().map(|s| s.to_string()).collect())
    }

    #[test]
    fn hidden_escaped_quotes() {
        assert_eq!(parse_csv_line("\"a\"\"\""), v(&["a\""]));
        assert_eq!(parse_csv_line("\"\"\"\""), v(&["\""]));
        assert_eq!(parse_csv_line("\"a,b\"\"c\",d"), v(&["a,b\"c", "d"]));
    }

    #[test]
    fn hidden_empty_and_trailing() {
        assert_eq!(parse_csv_line(",a,"), v(&["", "a", ""]));
        assert_eq!(parse_csv_line("a,,b"), v(&["a", "", "b"]));
        assert_eq!(parse_csv_line("\"\""), v(&[""]));
    }

    #[test]
    fn hidden_more_rejects() {
        assert_eq!(parse_csv_line("\"a,b\"x"), None);
        assert_eq!(parse_csv_line("a,\"b\"c,d"), None);
        assert_eq!(parse_csv_line("\"\n\""), None);
        assert_eq!(parse_csv_line("\"a\"\""), None);
        assert_eq!(parse_csv_line("x,\"y\",\"z"), None);
        assert_eq!(parse_csv_line("\"a\",\"b\""), v(&["a", "b"]));
    }
}
