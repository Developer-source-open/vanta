//! Implement `normalize_rel_path` (see task.md). Keep the tests below.

pub fn normalize_rel_path(input: &str) -> Option<String> {
    todo!("implement normalize_rel_path")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_segments() {
        assert_eq!(normalize_rel_path("a//b/./c"), Some("a/b/c".to_string()));
        assert_eq!(normalize_rel_path("a\\b\\c"), Some("a/b/c".to_string()));
    }

    #[test]
    fn rejects_traversal_and_absolute() {
        assert_eq!(normalize_rel_path("../etc/passwd"), None);
        assert_eq!(normalize_rel_path("a/b/../c"), None);
        assert_eq!(normalize_rel_path("/etc/passwd"), None);
    }

    #[test]
    fn rejects_empty_and_dot() {
        assert_eq!(normalize_rel_path(""), None);
        assert_eq!(normalize_rel_path("."), None);
        assert_eq!(normalize_rel_path("./"), None);
    }
}
