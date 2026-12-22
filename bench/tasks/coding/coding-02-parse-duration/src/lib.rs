//! Implement `parse_duration` (see task.md). Keep the tests below.

pub fn parse_duration(input: &str) -> Option<u64> {
    todo!("implement parse_duration")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_units() {
        assert_eq!(parse_duration("45s"), Some(45));
        assert_eq!(parse_duration("2m"), Some(120));
        assert_eq!(parse_duration("3h"), Some(10800));
        assert_eq!(parse_duration("1d"), Some(86400));
    }

    #[test]
    fn compound() {
        assert_eq!(parse_duration("1h30m"), Some(5400));
    }

    #[test]
    fn rejects_garbage() {
        assert_eq!(parse_duration(""), None);
        assert_eq!(parse_duration("10"), None);
        assert_eq!(parse_duration("1x"), None);
        assert_eq!(parse_duration(" 1s"), None);
    }
}
