//! Training loops: AdamW optimizer, LM trainer with held-out bpb, and the
//! classifier stage on top of an LM checkpoint.

use std::time::Instant;

use crate::jsonl::TriageExample;
use crate::model::{Config, Model, LABELS, N_CLASSES};
use crate::rng::Rng;

pub const LN_2: f64 = std::f64::consts::LN_2;

pub struct AdamW {
    m: Vec<f32>,
    v: Vec<f32>,
    t: u32,
}

impl AdamW {
    pub fn new(n: usize) -> Self {
        AdamW {
            m: vec![0.0; n],
            v: vec![0.0; n],
            t: 0,
        }
    }

    /// One decoupled AdamW step. Returns the pre-clip gradient L2 norm.
    pub fn step(
        &mut self,
        w: &mut [f32],
        grad: &[f32],
        lr: f32,
        wd: f32,
        mask: &[u8],
        beta1: f32,
        beta2: f32,
        eps: f32,
        clip: f32,
    ) -> f32 {
        let n = w.len();
        let mut sq = 0.0f64;
        for &g in grad.iter().take(n) {
            sq += (g as f64) * (g as f64);
        }
        let norm = sq.sqrt() as f32;
        let scale = if norm > clip && norm > 0.0 {
            clip / norm
        } else {
            1.0
        };
        self.t += 1;
        let t = self.t as i32;
        let bc1 = 1.0 - beta1.powi(t);
        let bc2 = 1.0 - beta2.powi(t);
        for i in 0..n {
            let g = grad[i] * scale;
            let mi = beta1 * self.m[i] + (1.0 - beta1) * g;
            let vi = beta2 * self.v[i] + (1.0 - beta2) * g * g;
            self.m[i] = mi;
            self.v[i] = vi;
            let mhat = mi / bc1;
            let vhat = vi / bc2;
            let decay = if mask[i] != 0 { wd } else { 0.0 };
            w[i] -= lr * (mhat / (vhat.sqrt() + eps) + decay * w[i]);
        }
        norm
    }
}

/// 1 for tensors that get weight decay (embeddings and matrices), 0 for norms
/// and biases.
fn decay_mask(cfg: &Config, has_cls: bool) -> Vec<u8> {
    let o = cfg.offsets();
    let d = cfg.d_model;
    let ff = cfg.d_ff;
    let total = if has_cls { o.total } else { o.total_no_cls };
    let mut mask = vec![0u8; total];
    for v in mask[o.tok_emb..o.tok_emb + cfg.vocab * d].iter_mut() {
        *v = 1;
    }
    for v in mask[o.pos_emb..o.pos_emb + cfg.max_ctx * d].iter_mut() {
        *v = 1;
    }
    for l in 0..cfg.layers {
        let lb = o.layer_base + l * o.layer_stride;
        for v in mask[lb + o.wq..lb + o.wq + d * d].iter_mut() {
            *v = 1;
        }
        for v in mask[lb + o.wk..lb + o.wk + d * d].iter_mut() {
            *v = 1;
        }
        for v in mask[lb + o.wv..lb + o.wv + d * d].iter_mut() {
            *v = 1;
        }
        for v in mask[lb + o.wo..lb + o.wo + d * d].iter_mut() {
            *v = 1;
        }
        for v in mask[lb + o.w1..lb + o.w1 + ff * d].iter_mut() {
            *v = 1;
        }
        for v in mask[lb + o.w2..lb + o.w2 + d * ff].iter_mut() {
            *v = 1;
        }
    }
    if has_cls {
        for v in mask[o.cls_w..o.cls_w + N_CLASSES * d].iter_mut() {
            *v = 1;
        }
    }
    mask
}

pub fn lr_at(step: usize, total: usize, base_lr: f32, warmup: usize) -> f32 {
    if warmup > 0 && step < warmup {
        return base_lr * (step + 1) as f32 / warmup as f32;
    }
    let denom = total.saturating_sub(warmup).max(1);
    let prog = ((step - warmup.min(step)) as f32 / denom as f32).clamp(0.0, 1.0);
    base_lr * (0.1 + 0.9 * 0.5 * (1.0 + (std::f32::consts::PI * prog).cos()))
}

fn resolve_threads(requested: usize, work: usize) -> usize {
    let base = if requested == 0 {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
    } else {
        requested
    };
    base.max(1).min(work.max(1)).min(32)
}

/// Runs `f(i, grad_buf)` for i in 0..batch across threads; each call adds its
/// gradients into the per-thread buffer. Returns (loss_sum, grad_sum).
fn accumulate_parallel<F>(batch: usize, threads: usize, n_params: usize, f: F) -> (f32, Vec<f32>)
where
    F: Fn(usize, &mut [f32]) -> f32 + Sync,
{
    let threads = resolve_threads(threads, batch);
    if threads <= 1 {
        let mut grad = vec![0.0f32; n_params];
        let mut loss = 0.0f32;
        for i in 0..batch {
            loss += f(i, &mut grad);
        }
        return (loss, grad);
    }
    let chunk = batch.div_ceil(threads);
    let partials: Vec<(f32, Vec<f32>)> = std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for t in 0..threads {
            let start = t * chunk;
            if start >= batch {
                break;
            }
            let end = ((t + 1) * chunk).min(batch);
            let fref = &f;
            handles.push(scope.spawn(move || {
                let mut grad = vec![0.0f32; n_params];
                let mut loss = 0.0f32;
                for i in start..end {
                    loss += fref(i, &mut grad);
                }
                (loss, grad)
            }));
        }
        handles
            .into_iter()
            .map(|h| h.join().expect("gradient worker panicked"))
            .collect()
    });
    let mut grad = vec![0.0f32; n_params];
    let mut loss = 0.0f32;
    for (l, g) in partials {
        loss += l;
        for i in 0..n_params {
            grad[i] += g[i];
        }
    }
    (loss, grad)
}

/// Negative log-likelihood and bits-per-byte over non-overlapping windows of
/// `seq + 1` bytes (the first `seq` bytes predict the next `seq`).
pub fn eval_bpb(
    model: &Model,
    data: &[u8],
    seq: usize,
    max_windows: Option<usize>,
) -> (f64, usize, f64) {
    eval_bpb_par(model, data, seq, max_windows, 1)
}

pub fn eval_bpb_par(
    model: &Model,
    data: &[u8],
    seq: usize,
    max_windows: Option<usize>,
    threads: usize,
) -> (f64, usize, f64) {
    if model.cfg.max_ctx < 2 {
        return (0.0, 0, 0.0);
    }
    // A window of seq + 1 bytes needs seq + 1 <= max_ctx.
    let seq = seq.clamp(1, model.cfg.max_ctx - 1);
    let win = seq + 1;
    let total = data.len() / win;
    if total == 0 {
        return (0.0, 0, 0.0);
    }
    let indices: Vec<usize> = match max_windows {
        Some(m) if m > 0 && m < total => (0..m).map(|k| k * total / m).collect(),
        _ => (0..total).collect(),
    };
    let threads = resolve_threads(threads, indices.len());
    let eval_slice = |slice: &[usize]| -> (f64, usize) {
        let mut nll = 0.0f64;
        let mut bytes = 0usize;
        for &idx in slice {
            let start = idx * win;
            let tokens: Vec<usize> = data[start..start + win]
                .iter()
                .map(|&b| b as usize)
                .collect();
            let loss = model.lm_loss(&tokens);
            nll += loss as f64 * seq as f64;
            bytes += seq;
        }
        (nll, bytes)
    };
    let (nll, bytes) = if threads <= 1 {
        eval_slice(&indices)
    } else {
        let chunk = indices.len().div_ceil(threads);
        std::thread::scope(|scope| {
            let mut handles = Vec::new();
            for chunk_idx in indices.chunks(chunk) {
                handles.push(scope.spawn(move || eval_slice(chunk_idx)));
            }
            let mut nll = 0.0f64;
            let mut bytes = 0usize;
            for h in handles {
                let (n, b) = h.join().expect("eval worker panicked");
                nll += n;
                bytes += b;
            }
            (nll, bytes)
        })
    };
    let bpb = if bytes == 0 {
        0.0
    } else {
        nll / (LN_2 * bytes as f64)
    };
    (nll, bytes, bpb)
}

#[derive(Clone, Debug)]
pub struct LmTrainCfg {
    pub steps: usize,
    pub batch: usize,
    pub seq: usize,
    pub lr: f32,
    pub seed: u64,
    pub threads: usize,
    pub log_every: usize,
    pub warmup: usize,
    pub weight_decay: f32,
    pub beta1: f32,
    pub beta2: f32,
    pub eps: f32,
    pub grad_clip: f32,
}

impl Default for LmTrainCfg {
    fn default() -> Self {
        LmTrainCfg {
            steps: 1500,
            batch: 16,
            seq: 128,
            lr: 3e-3,
            seed: 1337,
            threads: 0,
            log_every: 50,
            warmup: 100,
            weight_decay: 0.01,
            beta1: 0.9,
            beta2: 0.95,
            eps: 1e-8,
            grad_clip: 1.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct LmMetrics {
    pub steps: usize,
    pub batch: usize,
    pub seq: usize,
    pub tokens_seen: usize,
    pub train_loss: f32,
    pub final_loss: f32,
    pub val_nll: f64,
    pub val_bytes: usize,
    pub val_bpb: f64,
    pub elapsed_sec: f64,
    pub threads: usize,
    pub seed: u64,
    pub lr: f32,
    pub warmup: usize,
    pub weight_decay: f32,
    pub grad_clip: f32,
    pub params: usize,
    pub corpus_bytes: usize,
}

impl LmMetrics {
    pub fn to_json(&self, cfg: &Config) -> String {
        format!(
            "{{\n  \"model\": \"VANTA-S1\",\n  \"config\": {{\"vocab\":{},\"d_model\":{},\"layers\":{},\"heads\":{},\"d_ff\":{},\"max_ctx\":{}}},\n  \"params\": {},\n  \"lm\": {{\n    \"steps\": {},\n    \"batch_size\": {},\n    \"seq_len\": {},\n    \"tokens_seen\": {},\n    \"train_loss\": {:.6},\n    \"final_loss\": {:.6},\n    \"val_nll\": {:.6},\n    \"val_bytes\": {},\n    \"val_bpb\": {:.6},\n    \"elapsed_sec\": {:.3},\n    \"threads\": {},\n    \"seed\": {},\n    \"lr\": {},\n    \"warmup\": {},\n    \"weight_decay\": {},\n    \"grad_clip\": {},\n    \"corpus_bytes\": {}\n  }}\n}}\n",
            cfg.vocab,
            cfg.d_model,
            cfg.layers,
            cfg.heads,
            cfg.d_ff,
            cfg.max_ctx,
            self.params,
            self.steps,
            self.batch,
            self.seq,
            self.tokens_seen,
            self.train_loss,
            self.final_loss,
            self.val_nll,
            self.val_bytes,
            self.val_bpb,
            self.elapsed_sec,
            self.threads,
            self.seed,
            self.lr,
            self.warmup,
            self.weight_decay,
            self.grad_clip,
            self.corpus_bytes
        )
    }
}

pub fn train_lm(
    corpus: &[u8],
    val: &[u8],
    cfg: Config,
    tcfg: &LmTrainCfg,
    log: &mut dyn FnMut(String),
) -> Result<(Model, LmMetrics), String> {
    cfg.validate()?;
    if tcfg.steps == 0 || tcfg.batch == 0 {
        return Err("steps and batch must be positive".into());
    }
    if tcfg.seq < 2 || tcfg.seq + 1 > cfg.max_ctx {
        return Err(format!(
            "seq must be in 2..={} (seq + 1 <= max_ctx), got {}",
            cfg.max_ctx - 1,
            tcfg.seq
        ));
    }
    if corpus.len() < tcfg.seq + 2 {
        return Err("corpus is too small for the chosen seq length".into());
    }
    let mut model = Model::init(cfg, tcfg.seed)?;
    let mask = decay_mask(&cfg, false);
    let mut opt = AdamW::new(model.param_count());
    let threads = resolve_threads(tcfg.threads, tcfg.batch);
    let mut data_rng = Rng::new(tcfg.seed ^ 0xD47A_5EED_0BAD_F00D);
    let n = corpus.len();
    let start_time = Instant::now();
    let mut recent_losses: Vec<f32> = Vec::new();
    let mut last_loss = 0.0f32;

    log(format!(
        "train start: params={} steps={} batch={} seq={} threads={} corpus_bytes={}",
        model.param_count(),
        tcfg.steps,
        tcfg.batch,
        tcfg.seq,
        threads,
        n
    ));

    for step in 0..tcfg.steps {
        let starts: Vec<usize> = (0..tcfg.batch)
            .map(|_| data_rng.gen_range(n - tcfg.seq - 1))
            .collect();
        let seq = tcfg.seq;
        let model_ref = &model;
        let (loss_sum, mut grad) =
            accumulate_parallel(tcfg.batch, threads, model_ref.param_count(), |bi, g| {
                let s = starts[bi];
                let toks: Vec<usize> = corpus[s..s + seq + 1].iter().map(|&b| b as usize).collect();
                model_ref.lm_loss_and_grad(&toks, g)
            });
        let inv = 1.0 / tcfg.batch as f32;
        for v in grad.iter_mut() {
            *v *= inv;
        }
        let loss = loss_sum * inv;
        if !loss.is_finite() {
            return Err(format!("non-finite loss at step {}", step + 1));
        }
        let lr = lr_at(step, tcfg.steps, tcfg.lr, tcfg.warmup);
        opt.step(
            &mut model.w,
            &grad,
            lr,
            tcfg.weight_decay,
            &mask,
            tcfg.beta1,
            tcfg.beta2,
            tcfg.eps,
            tcfg.grad_clip,
        );
        last_loss = loss;
        recent_losses.push(loss);
        if recent_losses.len() > 50 {
            recent_losses.remove(0);
        }
        let s = step + 1;
        if tcfg.log_every > 0 && (s % tcfg.log_every == 0 || s == tcfg.steps) {
            let (_, _, vb) = eval_bpb(&model, val, tcfg.seq, Some(16));
            log(format!(
                "step {}/{} loss {:.4} val_bpb {:.4} lr {:.5} elapsed {:.1}s",
                s,
                tcfg.steps,
                loss,
                vb,
                lr,
                start_time.elapsed().as_secs_f64()
            ));
        }
    }

    let elapsed = start_time.elapsed().as_secs_f64();
    let (val_nll, val_bytes, val_bpb) = eval_bpb_par(&model, val, tcfg.seq, None, threads);
    let avg_last = if recent_losses.is_empty() {
        last_loss
    } else {
        recent_losses.iter().sum::<f32>() / recent_losses.len() as f32
    };
    let metrics = LmMetrics {
        steps: tcfg.steps,
        batch: tcfg.batch,
        seq: tcfg.seq,
        tokens_seen: tcfg.steps * tcfg.batch * tcfg.seq,
        train_loss: avg_last,
        final_loss: last_loss,
        val_nll,
        val_bytes,
        val_bpb,
        elapsed_sec: elapsed,
        threads,
        seed: tcfg.seed,
        lr: tcfg.lr,
        warmup: tcfg.warmup,
        weight_decay: tcfg.weight_decay,
        grad_clip: tcfg.grad_clip,
        params: model.param_count(),
        corpus_bytes: n,
    };
    log(format!(
        "train done: val_bpb {:.4} val_bytes {} elapsed {:.1}s",
        val_bpb, val_bytes, elapsed
    ));
    Ok((model, metrics))
}

#[derive(Clone, Debug)]
pub struct ClsTrainCfg {
    pub epochs: usize,
    pub batch: usize,
    pub lr: f32,
    pub seed: u64,
    pub threads: usize,
    pub weight_decay: f32,
    pub beta1: f32,
    pub beta2: f32,
    pub eps: f32,
    pub grad_clip: f32,
}

impl Default for ClsTrainCfg {
    fn default() -> Self {
        ClsTrainCfg {
            epochs: 30,
            batch: 16,
            lr: 1e-3,
            seed: 1337,
            threads: 0,
            weight_decay: 0.01,
            beta1: 0.9,
            beta2: 0.95,
            eps: 1e-8,
            grad_clip: 1.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct ClsEval {
    pub accuracy: f32,
    pub macro_f1: f32,
    pub confusion: [[usize; N_CLASSES]; N_CLASSES],
    pub per_class: [(f32, f32, f32, usize); N_CLASSES],
}

pub fn eval_cls(model: &Model, examples: &[TriageExample]) -> Result<ClsEval, String> {
    let mut confusion = [[0usize; N_CLASSES]; N_CLASSES];
    for ex in examples {
        let r = model.classify(ex.text.as_bytes())?;
        confusion[ex.label_idx][r.label_idx] += 1;
    }
    let mut correct = 0usize;
    let mut per_class = [(0.0f32, 0.0f32, 0.0f32, 0usize); N_CLASSES];
    let mut f1_sum = 0.0f32;
    let mut f1_classes = 0usize;
    for c in 0..N_CLASSES {
        let support: usize = confusion[c].iter().sum();
        let tp = confusion[c][c];
        let predicted: usize = (0..N_CLASSES).map(|actual| confusion[actual][c]).sum();
        let precision = if predicted == 0 {
            0.0
        } else {
            tp as f32 / predicted as f32
        };
        let recall = if support == 0 {
            0.0
        } else {
            tp as f32 / support as f32
        };
        let f1 = if precision + recall == 0.0 {
            0.0
        } else {
            2.0 * precision * recall / (precision + recall)
        };
        per_class[c] = (precision, recall, f1, support);
        correct += tp;
        if support > 0 {
            f1_sum += f1;
            f1_classes += 1;
        }
    }
    let n = examples.len();
    Ok(ClsEval {
        accuracy: if n == 0 {
            0.0
        } else {
            correct as f32 / n as f32
        },
        macro_f1: if f1_classes == 0 {
            0.0
        } else {
            f1_sum / f1_classes as f32
        },
        confusion,
        per_class,
    })
}

#[derive(Clone, Debug)]
pub struct ClsMetrics {
    pub epochs: usize,
    pub batch: usize,
    pub lr: f32,
    pub steps: usize,
    pub n_train: usize,
    pub n_test: usize,
    pub train_accuracy: f32,
    pub test_accuracy: f32,
    pub macro_f1: f32,
    pub confusion: [[usize; N_CLASSES]; N_CLASSES],
    pub per_class: [(f32, f32, f32, usize); N_CLASSES],
    pub elapsed_sec: f64,
    pub seed: u64,
    pub threads: usize,
    pub params: usize,
}

impl ClsMetrics {
    pub fn to_json(&self, cfg: &Config) -> String {
        let mut per_class = String::new();
        for c in 0..N_CLASSES {
            let (p, r, f, s) = self.per_class[c];
            if c > 0 {
                per_class.push(',');
            }
            per_class.push_str(&format!(
                "\"{}\":{{\"precision\":{:.4},\"recall\":{:.4},\"f1\":{:.4},\"support\":{}}}",
                LABELS[c], p, r, f, s
            ));
        }
        let mut conf_rows = Vec::new();
        for row in &self.confusion {
            conf_rows.push(format!(
                "[{}]",
                row.iter()
                    .map(|v| v.to_string())
                    .collect::<Vec<_>>()
                    .join(",")
            ));
        }
        format!(
            "{{\n  \"model\": \"VANTA-S1\",\n  \"config\": {{\"vocab\":{},\"d_model\":{},\"layers\":{},\"heads\":{},\"d_ff\":{},\"max_ctx\":{}}},\n  \"params\": {},\n  \"triage\": {{\n    \"epochs\": {},\n    \"batch_size\": {},\n    \"lr\": {},\n    \"steps\": {},\n    \"n_train\": {},\n    \"n_test\": {},\n    \"train_accuracy\": {:.4},\n    \"test_accuracy\": {:.4},\n    \"macro_f1\": {:.4},\n    \"labels\": [{}],\n    \"confusion\": [{}],\n    \"per_class\": {{{}}},\n    \"elapsed_sec\": {:.3},\n    \"seed\": {},\n    \"threads\": {}\n  }}\n}}\n",
            cfg.vocab,
            cfg.d_model,
            cfg.layers,
            cfg.heads,
            cfg.d_ff,
            cfg.max_ctx,
            self.params,
            self.epochs,
            self.batch,
            self.lr,
            self.steps,
            self.n_train,
            self.n_test,
            self.train_accuracy,
            self.test_accuracy,
            self.macro_f1,
            LABELS.iter().map(|l| format!("\"{l}\"")).collect::<Vec<_>>().join(","),
            conf_rows.join(","),
            per_class,
            self.elapsed_sec,
            self.seed,
            self.threads
        )
    }
}

pub fn train_classifier(
    lm: &Model,
    train: &[TriageExample],
    test: &[TriageExample],
    ccfg: &ClsTrainCfg,
    log: &mut dyn FnMut(String),
) -> Result<(Model, ClsMetrics), String> {
    if lm.has_cls {
        return Err(
            "train-cls expects a language-model checkpoint without a classifier head".into(),
        );
    }
    if train.is_empty() || test.is_empty() {
        return Err("triage train and test sets must be non-empty".into());
    }
    if ccfg.epochs == 0 || ccfg.batch == 0 {
        return Err("epochs and batch must be positive".into());
    }
    let cfg = lm.cfg;
    let mut model = Model::from_parts(cfg, false, lm.w.clone())?;
    model.add_cls_head(ccfg.seed)?;
    let mask = decay_mask(&cfg, true);
    let mut opt = AdamW::new(model.param_count());
    let n = train.len();
    let steps_per_epoch = n.div_ceil(ccfg.batch);
    let total_steps = steps_per_epoch * ccfg.epochs;
    let warmup = (total_steps / 10).clamp(1, 20);
    let threads = resolve_threads(ccfg.threads, ccfg.batch);
    let start_time = Instant::now();
    let mut order: Vec<usize> = (0..n).collect();
    let mut order_rng = Rng::new(ccfg.seed ^ 0x0DE5_0F7A_1B3E_5EED);
    let mut step = 0usize;

    log(format!(
        "cls train start: params={} train={} test={} epochs={} batch={} steps={} threads={}",
        model.param_count(),
        n,
        test.len(),
        ccfg.epochs,
        ccfg.batch,
        total_steps,
        threads
    ));

    for epoch in 0..ccfg.epochs {
        order_rng.shuffle(&mut order);
        for chunk in order.chunks(ccfg.batch) {
            let batch_len = chunk.len();
            let batch_indices = chunk.to_vec();
            let train_ref = &train;
            let model_ref = &model;
            let (loss_sum, mut grad) =
                accumulate_parallel(batch_len, threads, model_ref.param_count(), |bi, g| {
                    let ex = &train_ref[batch_indices[bi]];
                    model_ref
                        .cls_loss_and_grad(ex.text.as_bytes(), ex.label_idx, g)
                        .unwrap_or(f32::NAN)
                });
            if !loss_sum.is_finite() {
                return Err(format!("non-finite classifier loss in epoch {}", epoch + 1));
            }
            let inv = 1.0 / batch_len as f32;
            for v in grad.iter_mut() {
                *v *= inv;
            }
            let lr = lr_at(step, total_steps, ccfg.lr, warmup);
            opt.step(
                &mut model.w,
                &grad,
                lr,
                ccfg.weight_decay,
                &mask,
                ccfg.beta1,
                ccfg.beta2,
                ccfg.eps,
                ccfg.grad_clip,
            );
            step += 1;
        }
        let ev = eval_cls(&model, test)?;
        log(format!(
            "epoch {}/{} test_acc {:.4} macro_f1 {:.4} elapsed {:.1}s",
            epoch + 1,
            ccfg.epochs,
            ev.accuracy,
            ev.macro_f1,
            start_time.elapsed().as_secs_f64()
        ));
    }

    let train_ev = eval_cls(&model, train)?;
    let test_ev = eval_cls(&model, test)?;
    let metrics = ClsMetrics {
        epochs: ccfg.epochs,
        batch: ccfg.batch,
        lr: ccfg.lr,
        steps: total_steps,
        n_train: n,
        n_test: test.len(),
        train_accuracy: train_ev.accuracy,
        test_accuracy: test_ev.accuracy,
        macro_f1: test_ev.macro_f1,
        confusion: test_ev.confusion,
        per_class: test_ev.per_class,
        elapsed_sec: start_time.elapsed().as_secs_f64(),
        seed: ccfg.seed,
        threads,
        params: model.param_count(),
    };
    log(format!(
        "cls train done: train_acc {:.4} test_acc {:.4} macro_f1 {:.4} elapsed {:.1}s",
        metrics.train_accuracy, metrics.test_accuracy, metrics.macro_f1, metrics.elapsed_sec
    ));
    Ok((model, metrics))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiny_cfg() -> Config {
        Config {
            vocab: 256,
            d_model: 16,
            layers: 1,
            heads: 2,
            d_ff: 32,
            max_ctx: 16,
        }
    }

    #[test]
    fn test_adamw_clip_and_step() {
        let mut w = vec![1.0f32, -2.0];
        let g = vec![3.0f32, 4.0];
        let mut opt = AdamW::new(2);
        let norm = opt.step(&mut w, &g, 0.1, 0.0, &[1, 1], 0.9, 0.95, 1e-8, 1.0);
        assert!((norm - 5.0).abs() < 1e-5);
        // clipped to norm 1: Adam's first step moves each param by about lr
        // in the direction opposite to its clipped gradient.
        assert!(w[0] < 0.95 && w[0] > 0.85, "w0 = {}", w[0]);
        assert!(w[1] < -2.05 && w[1] > -2.15, "w1 = {}", w[1]);
    }

    #[test]
    fn test_lr_schedule_warmup_and_cosine() {
        assert!((lr_at(0, 100, 1.0, 10) - 0.1).abs() < 1e-6);
        assert!((lr_at(9, 100, 1.0, 10) - 1.0).abs() < 1e-6);
        assert!((lr_at(10, 100, 1.0, 10) - 1.0).abs() < 1e-5);
        let end = lr_at(99, 100, 1.0, 10);
        assert!((end - 0.1).abs() < 0.01);
        assert!(lr_at(50, 100, 1.0, 10) < 0.8);
    }

    #[test]
    fn test_eval_bpb_uniform_and_skewed() {
        let cfg = tiny_cfg();
        let model = Model::init(cfg, 5).unwrap();
        let data: Vec<u8> = (0..(16 * 20)).map(|i| (i % 251) as u8).collect();
        // seq 16 is clamped to max_ctx - 1 = 15 so windows hold 16 tokens.
        let (nll, bytes, bpb) = eval_bpb(&model, &data, 16, None);
        assert_eq!(bytes, 15 * 20);
        assert!(nll > 0.0);
        assert!(bpb > 0.0 && bpb.is_finite());
        let (_, _, bpb_sub) = eval_bpb(&model, &data, 16, Some(4));
        assert!(bpb_sub > 0.0);
        let (_, zero_bytes, _) = eval_bpb(&model, b"short", 16, None);
        assert_eq!(zero_bytes, 0);
    }

    #[test]
    fn test_train_lm_smoke_and_checkpoint_consistency() {
        let cfg = Config {
            vocab: 256,
            d_model: 8,
            layers: 1,
            heads: 2,
            d_ff: 16,
            max_ctx: 8,
        };
        // Deterministic pseudo-text corpus with repeated structure.
        let corpus: Vec<u8> = b"the quick brown fox jumps over the lazy dog 0123456789 "
            .iter()
            .cycle()
            .take(4000)
            .copied()
            .collect();
        let tcfg = LmTrainCfg {
            steps: 4,
            batch: 2,
            seq: 7,
            lr: 0.01,
            seed: 7,
            threads: 2,
            log_every: 2,
            warmup: 2,
            ..LmTrainCfg::default()
        };
        let mut lines = Vec::new();
        let (model, metrics) =
            train_lm(&corpus, &corpus[..800], cfg, &tcfg, &mut |l| lines.push(l)).unwrap();
        assert_eq!(metrics.steps, 4);
        assert_eq!(metrics.tokens_seen, 4 * 2 * 7);
        assert!(metrics.val_bpb.is_finite() && metrics.val_bpb > 0.0);
        assert!(lines.iter().any(|l| l.contains("train done")));
        let json = metrics.to_json(&cfg);
        assert!(json.contains("\"val_bpb\""));
        assert!(json.contains("\"params\""));
        assert_eq!(model.param_count(), metrics.params);

        // Classifier stage on a tiny separable set.
        let labels = [
            "sqli",
            "xss",
            "cmdi",
            "path_traversal",
            "insecure_deserialization",
            "safe",
        ];
        let snippets = [
            "query = \"SELECT * FROM u WHERE id=\" + id; db.execute(query)",
            "el.innerHTML = location.hash;",
            "os.system(\"ping \" + host);",
            "open(base + user_path).read();",
            "pickle.loads(request.data);",
            "rows = db.execute(\"SELECT * FROM u WHERE id = ?\", (uid,)).fetchall();",
        ];
        let mut train_ex = Vec::new();
        for (i, lab) in labels.iter().enumerate() {
            for pad in 0..6 {
                let text = format!("{}{}", snippets[i], " ".repeat(pad));
                train_ex.push(TriageExample {
                    text,
                    label: lab.to_string(),
                    label_idx: i,
                });
            }
        }
        let ccfg = ClsTrainCfg {
            epochs: 2,
            batch: 4,
            lr: 0.002,
            seed: 9,
            threads: 2,
            ..ClsTrainCfg::default()
        };
        let (cls_model, cmetrics) =
            train_classifier(&model, &train_ex, &train_ex, &ccfg, &mut |_| {}).unwrap();
        assert!(cls_model.has_cls);
        assert_eq!(cmetrics.n_train, train_ex.len());
        assert!(cmetrics.test_accuracy >= 0.0 && cmetrics.test_accuracy <= 1.0);
        assert_eq!(
            cmetrics
                .confusion
                .iter()
                .map(|r| r.iter().sum::<usize>())
                .sum::<usize>(),
            train_ex.len()
        );
        let cjson = cmetrics.to_json(&cfg);
        assert!(cjson.contains("\"macro_f1\""));
        assert!(cjson.contains("\"confusion\""));

        // Classifier on a model without a head is a clear error.
        let mut plain = model.clone();
        plain.has_cls = false;
        assert!(train_classifier(&cls_model, &train_ex, &train_ex, &ccfg, &mut |_| {}).is_err());
    }
}
