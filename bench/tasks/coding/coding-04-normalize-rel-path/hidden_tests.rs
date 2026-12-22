#[cfg(test)]
mod hidden_grader_tests {
    use super::*;

    #[test]
    fn hidden_drive_and_nul() {
        assert_eq!(normalize_rel_path("C:\\x"), None);
        assert_eq!(normalize_rel_path("c:rel"), None);
        assert_eq!(normalize_rel_path("a\0b"), None);
    }

    #[test]
    fn hidden_trailing_and_rooted() {
        assert_eq!(normalize_rel_path("a/b/"), Some("a/b".to_string()));
        assert_eq!(normalize_rel_path("\\a\\b"), None);
        assert_eq!(normalize_rel_path("a/.."), None);
        assert_eq!(normalize_rel_path("./a/./b/"), Some("a/b".to_string()));
    }
}
