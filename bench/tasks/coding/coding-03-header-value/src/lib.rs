//! Implement `header_value` (see task.md). Keep the tests below.

pub fn header_value(input: &str) -> Option<&str> {
    todo!("implement header_value")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_value() {
        assert_eq!(header_value("text/plain; charset=utf-8"), Some("text/plain; charset=utf-8"));
    }

    #[test]
    fn strips_spaces() {
        assert_eq!(header_value("  nosniff  "), Some("nosniff"));
    }

    #[test]
    fn rejects_crlf() {
        assert_eq!(header_value("ok\r\nSet-Cookie: x=1"), None);
    }

    #[test]
    fn rejects_empty_and_controls() {
        assert_eq!(header_value(""), None);
        assert_eq!(header_value("   "), None);
        assert_eq!(header_value("a\tb"), None);
    }
}
