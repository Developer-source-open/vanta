#[cfg(test)]
mod hidden_grader_tests {
    use super::*;

    #[test]
    fn hidden_empty_and_non_ascii() {
        assert_eq!(slugify(""), "");
        assert_eq!(slugify("Über Café"), "ber-caf");
    }

    #[test]
    fn hidden_mixed_runs() {
        assert_eq!(slugify("A--B__c"), "a-b-c");
        assert_eq!(slugify("---lead"), "lead");
        assert_eq!(slugify("trail---"), "trail");
        assert_eq!(slugify("v1.2.3"), "v1-2-3");
    }
}
