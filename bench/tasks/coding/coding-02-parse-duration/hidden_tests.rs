#[cfg(test)]
mod hidden_grader_tests {
    use super::*;

    #[test]
    fn hidden_zero_and_long_compound() {
        assert_eq!(parse_duration("0s"), Some(0));
        assert_eq!(parse_duration("1d2h3m4s"), Some(93784));
    }

    #[test]
    fn hidden_order_and_repeats() {
        assert_eq!(parse_duration("30m1h"), Some(5400));
        assert_eq!(parse_duration("1m30m"), Some(1860));
        assert_eq!(parse_duration("1H"), None);
    }

    #[test]
    fn hidden_overflow_and_bad_groups() {
        assert_eq!(parse_duration("99999999999999999999s"), None);
        assert_eq!(parse_duration("1h99999999999999999999d"), None);
        assert_eq!(parse_duration("h"), None);
        assert_eq!(parse_duration("1h-2m"), None);
        assert_eq!(parse_duration("1s "), None);
    }
}
