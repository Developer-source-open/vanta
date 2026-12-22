//! Implement `slugify` (see task.md). Keep the tests below.

pub fn slugify(input: &str) -> String {
    todo!("implement slugify")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basic_sentence() {
        assert_eq!(slugify("Hello, World!"), "hello-world");
    }

    #[test]
    fn trims_and_collapses() {
        assert_eq!(slugify("  Rust 2026!! "), "rust-2026");
    }

    #[test]
    fn separators_only() {
        assert_eq!(slugify("___---"), "");
    }
}
