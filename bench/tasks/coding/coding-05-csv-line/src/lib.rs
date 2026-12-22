//! Implement `parse_csv_line` (see task.md). Keep the tests below.

pub fn parse_csv_line(input: &str) -> Option<Vec<String>> {
    todo!("implement parse_csv_line")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(items: &[&str]) -> Option<Vec<String>> {
        Some(items.iter().map(|s| s.to_string()).collect())
    }

    #[test]
    fn empty_input_has_no_fields() {
        assert_eq!(parse_csv_line(""), Some(vec![]));
    }

    #[test]
    fn simple_and_empty_fields() {
        assert_eq!(parse_csv_line("a,b,c"), v(&["a", "b", "c"]));
        assert_eq!(parse_csv_line("a,"), v(&["a", ""]));
        assert_eq!(parse_csv_line(","), v(&["", ""]));
    }

    #[test]
    fn quoted_fields() {
        assert_eq!(parse_csv_line("\"a,b\",c"), v(&["a,b", "c"]));
        assert_eq!(parse_csv_line("\"a\"\"b\""), v(&["a\"b"]));
        assert_eq!(parse_csv_line("\"\",x"), v(&["", "x"]));
    }

    #[test]
    fn keeps_spaces_and_rejects_controls() {
        assert_eq!(parse_csv_line(" a , b "), v(&[" a ", " b "]));
        assert_eq!(parse_csv_line("a\tb"), v(&["a\tb"]));
        assert_eq!(parse_csv_line("a\nb"), None);
        assert_eq!(parse_csv_line("a\rb"), None);
        assert_eq!(parse_csv_line("a\0b"), None);
    }

    #[test]
    fn rejects_bad_quotes() {
        assert_eq!(parse_csv_line("a\"b,c"), None);
        assert_eq!(parse_csv_line("\"a\"b,c"), None);
        assert_eq!(parse_csv_line("\"a"), None);
    }
}
