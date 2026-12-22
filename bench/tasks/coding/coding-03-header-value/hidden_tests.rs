#[cfg(test)]
mod hidden_grader_tests {
    use super::*;

    #[test]
    fn hidden_non_ascii_and_nul() {
        assert_eq!(header_value("café"), None);
        assert_eq!(header_value("a\0b"), None);
        assert_eq!(header_value("a\u{7f}b"), None);
    }

    #[test]
    fn hidden_space_boundaries() {
        assert_eq!(header_value(" a b "), Some("a b"));
        assert_eq!(header_value("   x"), Some("x"));
        assert_eq!(header_value("x   "), Some("x"));
        assert_eq!(header_value("~"), Some("~"));
    }
}
