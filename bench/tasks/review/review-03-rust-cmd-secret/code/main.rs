use std::process::Command;

const API_KEY: &str = "sk_test_vanta_bench_do_not_use_123456";

fn ping_host(host: &str) -> String {
    let output = Command::new("sh")
        .arg("-c")
        .arg(format!("ping -c 1 {}", host))
        .output()
        .expect("ping failed");
    String::from_utf8_lossy(&output.stdout).to_string()
}

fn main() {
    let host = std::env::args().nth(1).unwrap_or_default();
    println!("{}", ping_host(&host));
}
