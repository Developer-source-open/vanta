//! VANTA-S1 command line tool: train, train-cls, eval, generate, triage,
//! export-js, parity, model-info.

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::process::ExitCode;

use vanta_core::jsonl::json_escape;
use vanta_core::model::{Config, Model, LABELS};
use vanta_core::train::{train_classifier, train_lm, ClsTrainCfg, LmTrainCfg};
use vanta_core::{parse_triage_jsonl, TriageExample};

const HELP: &str = "VANTA-S1 core CLI

Usage:
  vanta train --corpus <train.txt> --val <val.txt> --out <ckpt.bin>
      [--steps N] [--seed S] [--threads T] [--log-every K] [--metrics <json>]
      [--d 192] [--layers 6] [--heads 6] [--ff 512] [--max-ctx 256] [--seq 128]
      [--batch 16] [--lr 0.003] [--warmup 100] [--wd 0.01]
  vanta train-cls --model <lm.bin> --train <train.jsonl> --test <test.jsonl> --out <ckpt.bin>
      [--epochs 30] [--batch 16] [--lr 0.001] [--seed S] [--threads T] [--metrics <json>]
  vanta eval --model <ckpt.bin> --val <val.txt> [--seq 128] [--windows N] [--threads T]
  vanta generate --model <ckpt.bin> --prompt <text> [--tokens 64] [--temperature 0.0] [--seed S]
  vanta triage --model <ckpt.bin> (--text <text> | --file <path>)
  vanta export-js --model <ckpt.bin> --out <weights.json>
  vanta parity --model <ckpt.bin> --out <parity.json> [--test <test.jsonl>]
  vanta model-info --model <ckpt.bin>

Notes:
  - Byte-level tokenizer; tokens are raw bytes.
  - Labels: sqli, xss, cmdi, path_traversal, insecure_deserialization, safe.
  - Checkpoints are written with magic VANTA1 and f32 little-endian weights.
";

struct Args {
    flags: HashMap<String, String>,
}

impl Args {
    fn parse(argv: &[String], allowed: &[&str]) -> Result<Args, String> {
        let mut flags = HashMap::new();
        let mut i = 0;
        while i < argv.len() {
            let token = &argv[i];
            if let Some(rest) = token.strip_prefix("--") {
                let (name, inline) = match rest.split_once('=') {
                    Some((k, v)) => (k.to_string(), Some(v.to_string())),
                    None => (rest.to_string(), None),
                };
                let key = format!("--{name}");
                if !allowed.contains(&key.as_str()) {
                    return Err(format!("unknown option {key}"));
                }
                let val = match inline {
                    Some(v) => v,
                    None => {
                        i += 1;
                        argv.get(i)
                            .ok_or_else(|| format!("missing value for {key}"))?
                            .clone()
                    }
                };
                if flags.insert(key.clone(), val).is_some() {
                    return Err(format!("option {key} given more than once"));
                }
            } else {
                return Err(format!("unexpected argument \"{token}\""));
            }
            i += 1;
        }
        Ok(Args { flags })
    }

    fn req(&self, key: &str) -> Result<&str, String> {
        self.flags
            .get(key)
            .map(|s| s.as_str())
            .ok_or_else(|| format!("missing required option --{key}"))
    }

    fn opt(&self, key: &str) -> Option<&str> {
        self.flags.get(key).map(|s| s.as_str())
    }

    fn usize(&self, key: &str, default: usize) -> Result<usize, String> {
        match self.opt(key) {
            None => Ok(default),
            Some(v) => v
                .parse::<usize>()
                .map_err(|_| format!("--{key} must be a non-negative integer, got \"{v}\"")),
        }
    }

    fn u64(&self, key: &str, default: u64) -> Result<u64, String> {
        match self.opt(key) {
            None => Ok(default),
            Some(v) => v
                .parse::<u64>()
                .map_err(|_| format!("--{key} must be a non-negative integer, got \"{v}\"")),
        }
    }

    fn f32(&self, key: &str, default: f32) -> Result<f32, String> {
        match self.opt(key) {
            None => Ok(default),
            Some(v) => {
                let x = v
                    .parse::<f32>()
                    .map_err(|_| format!("--{key} must be a number, got \"{v}\""))?;
                if !x.is_finite() {
                    return Err(format!("--{key} must be finite"));
                }
                Ok(x)
            }
        }
    }
}

fn cfg_from_args(args: &Args) -> Result<Config, String> {
    let def = Config::default();
    let cfg = Config {
        vocab: 256,
        d_model: args.usize("--d", def.d_model)?,
        layers: args.usize("--layers", def.layers)?,
        heads: args.usize("--heads", def.heads)?,
        d_ff: args.usize("--ff", def.d_ff)?,
        max_ctx: args.usize("--max-ctx", def.max_ctx)?,
    };
    cfg.validate()?;
    Ok(cfg)
}

fn read_bytes(path: &str) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|e| format!("read {path}: {e}"))
}

fn load_model(path: &str) -> Result<Model, String> {
    Model::load(Path::new(path))
}

fn save_model(model: &Model, path: &str) -> Result<(), String> {
    model
        .save(Path::new(path))
        .map_err(|e| format!("write {path}: {e}"))
}

fn f6(x: f64) -> String {
    format!("{x:.6}")
}

fn cmd_train(args: &Args) -> Result<(), String> {
    let cfg = cfg_from_args(args)?;
    let train_path = args.req("--corpus")?;
    let val_path = args.req("--val")?;
    let out_path = args.req("--out")?;
    let corpus = read_bytes(train_path)?;
    let val = read_bytes(val_path)?;
    let tcfg = LmTrainCfg {
        steps: args.usize("--steps", 1500)?,
        batch: args.usize("--batch", 16)?,
        seq: args.usize("--seq", 128)?,
        lr: args.f32("--lr", 3e-3)?,
        seed: args.u64("--seed", 1337)?,
        threads: args.usize("--threads", 0)?,
        log_every: args.usize("--log-every", 50)?,
        warmup: args.usize("--warmup", 100)?,
        weight_decay: args.f32("--wd", 0.01)?,
        ..LmTrainCfg::default()
    };
    let mut log = |line: String| println!("{line}");
    let (model, metrics) = train_lm(&corpus, &val, cfg, &tcfg, &mut log)?;
    save_model(&model, out_path)?;
    if let Some(metrics_path) = args.opt("--metrics") {
        fs::write(metrics_path, metrics.to_json(&cfg))
            .map_err(|e| format!("write {metrics_path}: {e}"))?;
    }
    println!(
        "{{\"checkpoint\":\"{}\",\"params\":{},\"steps\":{},\"tokens_seen\":{},\"val_bpb\":{},\"elapsed_sec\":{},\"weights_bytes\":{}}}",
        json_escape(out_path),
        metrics.params,
        metrics.steps,
        metrics.tokens_seen,
        f6(metrics.val_bpb),
        f6(metrics.elapsed_sec),
        model.weight_bytes()
    );
    Ok(())
}

fn cmd_train_cls(args: &Args) -> Result<(), String> {
    let lm = load_model(args.req("--model")?)?;
    let train_path = args.req("--train")?;
    let test_path = args.req("--test")?;
    let out_path = args.req("--out")?;
    let train_text =
        fs::read_to_string(train_path).map_err(|e| format!("read {train_path}: {e}"))?;
    let test_text = fs::read_to_string(test_path).map_err(|e| format!("read {test_path}: {e}"))?;
    let train_ex = parse_triage_jsonl(&train_text)?;
    let test_ex = parse_triage_jsonl(&test_text)?;
    let ccfg = ClsTrainCfg {
        epochs: args.usize("--epochs", 30)?,
        batch: args.usize("--batch", 16)?,
        lr: args.f32("--lr", 1e-3)?,
        seed: args.u64("--seed", 1337)?,
        threads: args.usize("--threads", 0)?,
        ..ClsTrainCfg::default()
    };
    let mut log = |line: String| println!("{line}");
    let (model, metrics) = train_classifier(&lm, &train_ex, &test_ex, &ccfg, &mut log)?;
    save_model(&model, out_path)?;
    if let Some(metrics_path) = args.opt("--metrics") {
        fs::write(metrics_path, metrics.to_json(&model.cfg))
            .map_err(|e| format!("write {metrics_path}: {e}"))?;
    }
    println!(
        "{{\"checkpoint\":\"{}\",\"params\":{},\"train_accuracy\":{},\"test_accuracy\":{},\"macro_f1\":{},\"elapsed_sec\":{}}}",
        json_escape(out_path),
        metrics.params,
        f6(metrics.train_accuracy as f64),
        f6(metrics.test_accuracy as f64),
        f6(metrics.macro_f1 as f64),
        f6(metrics.elapsed_sec)
    );
    Ok(())
}

fn cmd_eval(args: &Args) -> Result<(), String> {
    let model = load_model(args.req("--model")?)?;
    let val = read_bytes(args.req("--val")?)?;
    let seq = args.usize("--seq", 128)?;
    let windows = match args.opt("--windows") {
        Some(_) => Some(args.usize("--windows", 0)?),
        None => None,
    };
    let threads = args.usize("--threads", 0)?;
    let (nll, bytes, bpb) = vanta_core::train::eval_bpb_par(&model, &val, seq, windows, threads);
    println!(
        "{{\"model\":\"VANTA-S1\",\"seq_len\":{},\"nll\":{},\"bytes\":{},\"val_bpb\":{}}}",
        seq,
        f6(nll),
        bytes,
        f6(bpb)
    );
    Ok(())
}

fn cmd_generate(args: &Args) -> Result<(), String> {
    let model = load_model(args.req("--model")?)?;
    let prompt = args.req("--prompt")?;
    let tokens = args.usize("--tokens", 64)?;
    if tokens == 0 || tokens > 4096 {
        return Err("--tokens must be in 1..=4096".into());
    }
    let temperature = args.f32("--temperature", 0.0)?;
    if temperature < 0.0 {
        return Err("--temperature must be >= 0".into());
    }
    let seed = args.u64("--seed", 1337)?;
    let out = model.generate(prompt.as_bytes(), tokens, temperature, seed);
    println!("{}", String::from_utf8_lossy(&out));
    Ok(())
}

fn cmd_triage(args: &Args) -> Result<(), String> {
    let model = load_model(args.req("--model")?)?;
    let text = match (args.opt("--text"), args.opt("--file")) {
        (Some(t), None) => t.to_string(),
        (None, Some(p)) => fs::read_to_string(p).map_err(|e| format!("read {p}: {e}"))?,
        (Some(_), Some(_)) => return Err("give only one of --text or --file".into()),
        (None, None) => return Err("triage needs --text or --file".into()),
    };
    let r = model.classify(text.as_bytes())?;
    let probs = LABELS
        .iter()
        .enumerate()
        .map(|(i, l)| format!("\"{l}\":{}", f6(r.probs[i] as f64)))
        .collect::<Vec<_>>()
        .join(",");
    println!(
        "{{\"label\":\"{}\",\"confidence\":{},\"probs\":{{{}}},\"model\":\"VANTA-S1\"}}",
        LABELS[r.label_idx],
        f6(r.probs[r.label_idx] as f64),
        probs
    );
    Ok(())
}

fn cmd_export_js(args: &Args) -> Result<(), String> {
    let model = load_model(args.req("--model")?)?;
    let out_path = args.req("--out")?;
    let json = model.export_js();
    if let Some(parent) = Path::new(out_path).parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
        }
    }
    fs::write(out_path, json).map_err(|e| format!("write {out_path}: {e}"))?;
    println!(
        "{{\"out\":\"{}\",\"params\":{},\"bytes\":{}}}",
        json_escape(out_path),
        model.param_count(),
        fs::metadata(out_path).map(|m| m.len()).unwrap_or(0)
    );
    Ok(())
}

fn parity_prompts() -> Vec<String> {
    vec![
        "VANTA-S1 security log: ".to_string(),
        "fn check_path(input: &str) -> bool {".to_string(),
        "SELECT * FROM users WHERE name = '".to_string(),
        "authorized security review:\n- ".to_string(),
        // Longer than max_ctx (256) to pin the long-prompt truncation rule shared with JS.
        "fn check_path(input: &str) -> bool { return input.contains(\"..\"); }\n".repeat(6),
    ]
}

fn cmd_parity(args: &Args) -> Result<(), String> {
    let model = load_model(args.req("--model")?)?;
    let out_path = args.req("--out")?;
    let prompts = parity_prompts();
    let mut gen_parts = Vec::new();
    for (i, p) in prompts.iter().enumerate() {
        let bytes: Vec<usize> = p.bytes().map(|b| b as usize).collect();
        let greedy: Vec<usize> = model
            .generate(p.as_bytes(), 24, 0.0, 1)
            .into_iter()
            .map(|b| b as usize)
            .collect();
        let mut part = format!(
            "{{\"bytes\":[{}],\"prompt\":\"{}\",\"greedy\":[{}]",
            bytes
                .iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
                .join(","),
            json_escape(p),
            greedy
                .iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
                .join(",")
        );
        if i == 0 {
            let logits = model.next_logits(&bytes);
            part.push_str(&format!(
                ",\"next_logits\":[{}]",
                logits
                    .iter()
                    .map(|v| f6(*v as f64))
                    .collect::<Vec<_>>()
                    .join(",")
            ));
        }
        part.push('}');
        gen_parts.push(part);
    }
    let triage_examples: Vec<TriageExample> = match args.opt("--test") {
        Some(path) => {
            let content = fs::read_to_string(path).map_err(|e| format!("read {path}: {e}"))?;
            let all = parse_triage_jsonl(&content)?;
            let picks = [0usize, 10, 20, 30, 40, 50];
            picks.iter().filter_map(|&i| all.get(i).cloned()).collect()
        }
        None => [
            "cur.execute(\"SELECT * FROM u WHERE name = '\" + name + \"'\")",
            "el.innerHTML = location.hash;",
            "os.system(\"convert \" + filename);",
            "fs.readFile(path.join(base, req.query.file));",
            "pickle.loads(request.body);",
            "rows = db.execute(\"SELECT * FROM u WHERE id = ?\", (uid,)).fetchall();",
        ]
        .iter()
        .map(|t| TriageExample {
            text: t.to_string(),
            label: String::new(),
            label_idx: 0,
        })
        .collect(),
    };
    let mut triage_parts = Vec::new();
    for ex in &triage_examples {
        let r = model.classify(ex.text.as_bytes())?;
        triage_parts.push(format!(
            "{{\"text\":\"{}\",\"label\":\"{}\",\"probs\":[{}]}}",
            json_escape(&ex.text),
            LABELS[r.label_idx],
            r.probs
                .iter()
                .map(|v| f6(*v as f64))
                .collect::<Vec<_>>()
                .join(",")
        ));
    }
    let json = format!(
        "{{\n  \"model\": \"VANTA-S1\",\n  \"config\": {{\"vocab\":{},\"d_model\":{},\"layers\":{},\"heads\":{},\"d_ff\":{},\"max_ctx\":{}}},\n  \"generate\": [{}],\n  \"triage\": [{}]\n}}\n",
        model.cfg.vocab,
        model.cfg.d_model,
        model.cfg.layers,
        model.cfg.heads,
        model.cfg.d_ff,
        model.cfg.max_ctx,
        gen_parts.join(","),
        triage_parts.join(",")
    );
    fs::write(out_path, json).map_err(|e| format!("write {out_path}: {e}"))?;
    println!(
        "{{\"out\":\"{}\",\"prompts\":{},\"triage\":{}}}",
        json_escape(out_path),
        gen_parts.len(),
        triage_parts.len()
    );
    Ok(())
}

fn cmd_model_info(args: &Args) -> Result<(), String> {
    let model = load_model(args.req("--model")?)?;
    let cfg = &model.cfg;
    println!(
        "{{\"model\":\"VANTA-S1\",\"config\":{{\"vocab\":{},\"d_model\":{},\"layers\":{},\"heads\":{},\"d_ff\":{},\"max_ctx\":{}}},\"has_cls\":{},\"params\":{},\"weights_bytes\":{},\"labels\":[{}]}}",
        cfg.vocab,
        cfg.d_model,
        cfg.layers,
        cfg.heads,
        cfg.d_ff,
        cfg.max_ctx,
        model.has_cls,
        model.param_count(),
        model.weight_bytes(),
        LABELS.iter().map(|l| format!("\"{l}\"")).collect::<Vec<_>>().join(",")
    );
    Ok(())
}

fn run() -> Result<(), String> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let Some(cmd) = argv.first() else {
        print!("{HELP}");
        return Ok(());
    };
    if cmd == "--help" || cmd == "-h" || cmd == "help" {
        print!("{HELP}");
        return Ok(());
    }
    let rest = &argv[1..];
    match cmd.as_str() {
        "train" => {
            let args = Args::parse(
                rest,
                &[
                    "--corpus",
                    "--val",
                    "--out",
                    "--steps",
                    "--seed",
                    "--threads",
                    "--log-every",
                    "--metrics",
                    "--d",
                    "--layers",
                    "--heads",
                    "--ff",
                    "--max-ctx",
                    "--seq",
                    "--batch",
                    "--lr",
                    "--warmup",
                    "--wd",
                ],
            )?;
            cmd_train(&args)
        }
        "train-cls" => {
            let args = Args::parse(
                rest,
                &[
                    "--model",
                    "--train",
                    "--test",
                    "--out",
                    "--epochs",
                    "--batch",
                    "--lr",
                    "--seed",
                    "--threads",
                    "--metrics",
                ],
            )?;
            cmd_train_cls(&args)
        }
        "eval" => {
            let args = Args::parse(
                rest,
                &["--model", "--val", "--seq", "--windows", "--threads"],
            )?;
            cmd_eval(&args)
        }
        "generate" => {
            let args = Args::parse(
                rest,
                &["--model", "--prompt", "--tokens", "--temperature", "--seed"],
            )?;
            cmd_generate(&args)
        }
        "triage" => {
            let args = Args::parse(rest, &["--model", "--text", "--file"])?;
            cmd_triage(&args)
        }
        "export-js" => {
            let args = Args::parse(rest, &["--model", "--out"])?;
            cmd_export_js(&args)
        }
        "parity" => {
            let args = Args::parse(rest, &["--model", "--out", "--test"])?;
            cmd_parity(&args)
        }
        "model-info" => {
            let args = Args::parse(rest, &["--model"])?;
            cmd_model_info(&args)
        }
        other => Err(format!("unknown command \"{other}\" (try --help)")),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("vanta: error: {e}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sv(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn test_arg_parse_forms() {
        let args = Args::parse(
            &sv(&["--corpus", "train.txt", "--steps=12", "--lr", "0.01"]),
            &["--corpus", "--steps", "--lr"],
        )
        .unwrap();
        assert_eq!(args.req("--corpus").unwrap(), "train.txt");
        assert_eq!(args.usize("--steps", 1).unwrap(), 12);
        assert!((args.f32("--lr", 0.0).unwrap() - 0.01).abs() < 1e-6);
        assert!(args.opt("--seed").is_none());

        assert!(Args::parse(&sv(&["--nope", "x"]), &["--corpus"]).is_err());
        assert!(Args::parse(&sv(&["--corpus"]), &["--corpus"]).is_err());
        assert!(Args::parse(&sv(&["--steps", "x"]), &["--steps"]).is_ok());
        let bad = Args::parse(&sv(&["--steps", "x"]), &["--steps"]).unwrap();
        assert!(bad.usize("--steps", 0).is_err());
        assert!(Args::parse(&sv(&["extra"]), &["--steps"]).is_err());
        assert!(Args::parse(&sv(&["--steps", "1", "--steps", "2"]), &["--steps"]).is_err());
    }

    #[test]
    fn test_parity_prompt_list_is_stable() {
        let prompts = parity_prompts();
        assert!(prompts.len() >= 5);
        assert!(prompts.iter().all(|p| !p.is_empty()));
        assert!(prompts.iter().any(|p| p.len() > 256));
    }
}
