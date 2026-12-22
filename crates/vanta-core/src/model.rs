//! VANTA-S1 model: config, flat parameter layout, forward/backward, inference,
//! checkpoint binary IO, JS export and parity vectors.

use std::fs;
use std::io;
use std::path::Path;

use crate::rng::Rng;

pub const MAGIC: &[u8; 8] = b"VANTA1\0\0";
pub const LABELS: [&str; 6] = [
    "sqli",
    "xss",
    "cmdi",
    "path_traversal",
    "insecure_deserialization",
    "safe",
];
pub const N_CLASSES: usize = 6;
pub const RMS_EPS: f32 = 1e-5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Config {
    pub vocab: usize,
    pub d_model: usize,
    pub layers: usize,
    pub heads: usize,
    pub d_ff: usize,
    pub max_ctx: usize,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            vocab: 256,
            d_model: 192,
            layers: 6,
            heads: 6,
            d_ff: 512,
            max_ctx: 256,
        }
    }
}

/// Offsets into the flat parameter vector. Layout matches the checkpoint order.
#[derive(Clone, Copy, Debug)]
pub struct Offsets {
    pub tok_emb: usize,
    pub pos_emb: usize,
    pub layer_base: usize,
    pub layer_stride: usize,
    pub ln1_g: usize,
    pub wq: usize,
    pub wk: usize,
    pub wv: usize,
    pub wo: usize,
    pub ln2_g: usize,
    pub w1: usize,
    pub b1: usize,
    pub w2: usize,
    pub b2: usize,
    pub ln_f: usize,
    pub cls_w: usize,
    pub cls_b: usize,
    pub total_no_cls: usize,
    pub total: usize,
}

impl Config {
    pub fn validate(&self) -> Result<(), String> {
        if self.vocab != 256 {
            return Err(format!("vocab must be 256, got {}", self.vocab));
        }
        if self.d_model == 0 || self.layers == 0 || self.heads == 0 || self.d_ff == 0 {
            return Err("model dimensions must be non-zero".into());
        }
        if !self.d_model.is_multiple_of(self.heads) {
            return Err("d_model must be divisible by heads".into());
        }
        if self.max_ctx == 0 || self.max_ctx > 4096 {
            return Err("max_ctx out of range".into());
        }
        if self.d_model > 1024 || self.d_ff > 4096 || self.layers > 64 {
            return Err("model dimensions too large".into());
        }
        Ok(())
    }

    pub fn offsets(&self) -> Offsets {
        let d = self.d_model;
        let ff = self.d_ff;
        let tok_emb = 0;
        let pos_emb = self.vocab * d;
        let layer_base = pos_emb + self.max_ctx * d;
        let ln1_g = 0;
        let wq = d;
        let wk = wq + d * d;
        let wv = wk + d * d;
        let wo = wv + d * d;
        let ln2_g = wo + d * d;
        let w1 = ln2_g + d;
        let b1 = w1 + ff * d;
        let w2 = b1 + ff;
        let b2 = w2 + d * ff;
        let layer_stride = b2 + d;
        let ln_f = layer_base + self.layers * layer_stride;
        let cls_w = ln_f + d;
        let cls_b = cls_w + N_CLASSES * d;
        let total_no_cls = ln_f + d;
        let total = cls_b + N_CLASSES;
        Offsets {
            tok_emb,
            pos_emb,
            layer_base,
            layer_stride,
            ln1_g,
            wq,
            wk,
            wv,
            wo,
            ln2_g,
            w1,
            b1,
            w2,
            b2,
            ln_f,
            cls_w,
            cls_b,
            total_no_cls,
            total,
        }
    }
}

#[derive(Clone)]
pub struct Model {
    pub cfg: Config,
    pub has_cls: bool,
    pub w: Vec<f32>,
}

#[derive(Clone, Debug)]
pub struct ClsResult {
    pub label_idx: usize,
    pub probs: Vec<f32>,
}

struct LayerAct {
    l_in: Vec<f32>,
    h1: Vec<f32>,
    inv1: Vec<f32>,
    q: Vec<f32>,
    k: Vec<f32>,
    v: Vec<f32>,
    probs: Vec<f32>,
    attn: Vec<f32>,
    x1: Vec<f32>,
    h2: Vec<f32>,
    inv2: Vec<f32>,
    f1r: Vec<f32>,
    x2: Vec<f32>,
}

struct Act {
    t: usize,
    layers: Vec<LayerAct>,
    xn: Vec<f32>,
    invf: Vec<f32>,
}

// ---------- small numeric helpers ----------

#[inline]
pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    debug_assert_eq!(a.len(), b.len());
    let n = a.len().min(b.len());
    let mut s0 = 0.0f32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    let mut s3 = 0.0f32;
    let mut i = 0;
    while i + 4 <= n {
        s0 += a[i] * b[i];
        s1 += a[i + 1] * b[i + 1];
        s2 += a[i + 2] * b[i + 2];
        s3 += a[i + 3] * b[i + 3];
        i += 4;
    }
    while i < n {
        s0 += a[i] * b[i];
        i += 1;
    }
    (s0 + s1) + (s2 + s3)
}

/// out[o] = bias[o] + dot(w_row_o, x), with w row-major [n_out][x.len()].
fn matvec(x: &[f32], w: &[f32], bias: Option<&[f32]>, n_out: usize, out: &mut [f32]) {
    let inn = x.len();
    for o in 0..n_out {
        let row = &w[o * inn..(o + 1) * inn];
        out[o] = dot(row, x) + bias.map_or(0.0, |b| b[o]);
    }
}

fn rmsnorm_fwd(x: &[f32], g: &[f32], out: &mut [f32], inv_out: &mut f32) {
    let n = x.len();
    let mut ss = 0.0f32;
    for &v in x {
        ss += v * v;
    }
    let inv = 1.0 / (ss / n as f32 + RMS_EPS).sqrt();
    *inv_out = inv;
    for i in 0..n {
        out[i] = x[i] * inv * g[i];
    }
}

/// Adds into dx and dg.
fn rmsnorm_bwd(x: &[f32], g: &[f32], inv: f32, dy: &[f32], dx: &mut [f32], dg: &mut [f32]) {
    let n = x.len();
    let mut s = 0.0f32;
    for i in 0..n {
        s += dy[i] * g[i] * x[i];
    }
    let c = inv * inv * inv / n as f32;
    for i in 0..n {
        dx[i] += dy[i] * g[i] * inv - c * x[i] * s;
        dg[i] += dy[i] * x[i] * inv;
    }
}

fn softmax_inplace(s: &mut [f32]) {
    let mut m = f32::NEG_INFINITY;
    for &v in s.iter() {
        if v > m {
            m = v;
        }
    }
    let mut sum = 0.0f32;
    for v in s.iter_mut() {
        *v = (*v - m).exp();
        sum += *v;
    }
    let inv = 1.0 / sum;
    for v in s.iter_mut() {
        *v *= inv;
    }
}

fn argmax(xs: &[f32]) -> usize {
    let mut best = 0;
    let mut bv = f32::NEG_INFINITY;
    for (i, &v) in xs.iter().enumerate() {
        if v > bv {
            bv = v;
            best = i;
        }
    }
    best
}

impl Model {
    pub fn param_count(&self) -> usize {
        self.w.len()
    }

    pub fn weight_bytes(&self) -> usize {
        self.w.len() * 4
    }

    /// Create a fresh model from random initialization (no classifier head).
    pub fn init(cfg: Config, seed: u64) -> Result<Model, String> {
        cfg.validate()?;
        let o = cfg.offsets();
        let mut rng = Rng::new(seed);
        let mut w = vec![0.0f32; o.total_no_cls];
        let d = cfg.d_model;
        let ff = cfg.d_ff;
        let resid = 1.0 / ((2 * cfg.layers) as f32).sqrt();
        let fill = |w: &mut [f32], rng: &mut Rng, std: f32| {
            for v in w.iter_mut() {
                *v = rng.normal(0.0, std);
            }
        };
        fill(&mut w[o.tok_emb..o.tok_emb + cfg.vocab * d], &mut rng, 0.02);
        fill(
            &mut w[o.pos_emb..o.pos_emb + cfg.max_ctx * d],
            &mut rng,
            0.02,
        );
        for l in 0..cfg.layers {
            let lb = o.layer_base + l * o.layer_stride;
            for i in 0..d {
                w[lb + o.ln1_g + i] = 1.0;
                w[lb + o.ln2_g + i] = 1.0;
            }
            fill(&mut w[lb + o.wq..lb + o.wq + d * d], &mut rng, 0.02);
            fill(&mut w[lb + o.wk..lb + o.wk + d * d], &mut rng, 0.02);
            fill(&mut w[lb + o.wv..lb + o.wv + d * d], &mut rng, 0.02);
            let mut wo = vec![0.0f32; d * d];
            fill(&mut wo, &mut rng, 0.02 * resid);
            w[lb + o.wo..lb + o.wo + d * d].copy_from_slice(&wo);
            fill(&mut w[lb + o.w1..lb + o.w1 + ff * d], &mut rng, 0.02);
            fill(
                &mut w[lb + o.w2..lb + o.w2 + d * ff],
                &mut rng,
                0.02 * resid,
            );
        }
        for i in 0..d {
            w[o.ln_f + i] = 1.0;
        }
        Ok(Model {
            cfg,
            has_cls: false,
            w,
        })
    }

    /// Append a classifier head initialized with small random weights.
    pub fn add_cls_head(&mut self, seed: u64) -> Result<(), String> {
        if self.has_cls {
            return Err("model already has a classifier head".into());
        }
        let o = self.cfg.offsets();
        if self.w.len() != o.total_no_cls {
            return Err("weight vector length does not match config".into());
        }
        let mut rng = Rng::new(seed ^ 0xC1A5_5EED);
        let d = self.cfg.d_model;
        for _ in 0..N_CLASSES * d {
            self.w.push(rng.normal(0.0, 0.02));
        }
        for _ in 0..N_CLASSES {
            self.w.push(0.0);
        }
        self.has_cls = true;
        Ok(())
    }

    pub fn from_parts(cfg: Config, has_cls: bool, w: Vec<f32>) -> Result<Model, String> {
        cfg.validate()?;
        let o = cfg.offsets();
        let want = if has_cls { o.total } else { o.total_no_cls };
        if w.len() != want {
            return Err(format!(
                "weight count {} does not match expected {} (has_cls={})",
                w.len(),
                want,
                has_cls
            ));
        }
        Ok(Model { cfg, has_cls, w })
    }

    // ---------- forward ----------

    fn forward_acts(&self, tokens: &[usize]) -> Act {
        let cfg = &self.cfg;
        let o = cfg.offsets();
        let t = tokens.len();
        let d = cfg.d_model;
        let heads = cfg.heads;
        let hd = d / heads;
        let ff = cfg.d_ff;
        let maxc = cfg.max_ctx;
        debug_assert!(t > 0 && t <= maxc);

        let mut prev = vec![0.0f32; t * d];
        for pos in 0..t {
            let tok = tokens[pos];
            let te = &self.w[o.tok_emb + tok * d..o.tok_emb + tok * d + d];
            let pe = &self.w[o.pos_emb + pos * d..o.pos_emb + pos * d + d];
            for i in 0..d {
                prev[pos * d + i] = te[i] + pe[i];
            }
        }

        let scale = 1.0 / (hd as f32).sqrt();
        let mut layers = Vec::with_capacity(cfg.layers);
        let mut scores = vec![0.0f32; t];

        for l in 0..cfg.layers {
            let lb = o.layer_base + l * o.layer_stride;
            let g1 = &self.w[lb + o.ln1_g..lb + o.ln1_g + d];
            let wq = &self.w[lb + o.wq..lb + o.wq + d * d];
            let wk = &self.w[lb + o.wk..lb + o.wk + d * d];
            let wv = &self.w[lb + o.wv..lb + o.wv + d * d];
            let wo = &self.w[lb + o.wo..lb + o.wo + d * d];
            let g2 = &self.w[lb + o.ln2_g..lb + o.ln2_g + d];
            let w1 = &self.w[lb + o.w1..lb + o.w1 + ff * d];
            let b1 = &self.w[lb + o.b1..lb + o.b1 + ff];
            let w2 = &self.w[lb + o.w2..lb + o.w2 + d * ff];
            let b2 = &self.w[lb + o.b2..lb + o.b2 + d];

            let l_in = prev.clone();
            let mut h1 = vec![0.0f32; t * d];
            let mut inv1 = vec![0.0f32; t];
            for pos in 0..t {
                rmsnorm_fwd(
                    &l_in[pos * d..pos * d + d],
                    g1,
                    &mut h1[pos * d..pos * d + d],
                    &mut inv1[pos],
                );
            }
            let mut q = vec![0.0f32; t * d];
            let mut k = vec![0.0f32; t * d];
            let mut v = vec![0.0f32; t * d];
            for pos in 0..t {
                let h = &h1[pos * d..pos * d + d];
                matvec(h, wq, None, d, &mut q[pos * d..pos * d + d]);
                matvec(h, wk, None, d, &mut k[pos * d..pos * d + d]);
                matvec(h, wv, None, d, &mut v[pos * d..pos * d + d]);
            }

            let mut probs = vec![0.0f32; heads * t * t];
            let mut attn = vec![0.0f32; t * d];
            for h in 0..heads {
                let off = h * hd;
                for pos in 0..t {
                    let qv = &q[pos * d + off..pos * d + off + hd];
                    for j in 0..=pos {
                        let kv = &k[j * d + off..j * d + off + hd];
                        scores[j] = dot(qv, kv) * scale;
                    }
                    softmax_inplace(&mut scores[..=pos]);
                    let pbase = (h * t + pos) * t;
                    probs[pbase..pbase + pos + 1].copy_from_slice(&scores[..=pos]);
                    for i in 0..hd {
                        let mut s = 0.0f32;
                        for j in 0..=pos {
                            s += scores[j] * v[j * d + off + i];
                        }
                        attn[pos * d + off + i] = s;
                    }
                }
            }

            let mut x1 = vec![0.0f32; t * d];
            let mut o_t = vec![0.0f32; d];
            for pos in 0..t {
                matvec(&attn[pos * d..pos * d + d], wo, None, d, &mut o_t);
                for i in 0..d {
                    x1[pos * d + i] = l_in[pos * d + i] + o_t[i];
                }
            }

            let mut h2 = vec![0.0f32; t * d];
            let mut inv2 = vec![0.0f32; t];
            let mut f1r = vec![0.0f32; t * ff];
            let mut x2 = vec![0.0f32; t * d];
            let mut ffn_t = vec![0.0f32; d];
            for pos in 0..t {
                rmsnorm_fwd(
                    &x1[pos * d..pos * d + d],
                    g2,
                    &mut h2[pos * d..pos * d + d],
                    &mut inv2[pos],
                );
                let h = &h2[pos * d..pos * d + d];
                for j in 0..ff {
                    let pre = dot(&w1[j * d..j * d + d], h) + b1[j];
                    f1r[pos * ff + j] = if pre > 0.0 { pre } else { 0.0 };
                }
                matvec(&f1r[pos * ff..pos * ff + ff], w2, Some(b2), d, &mut ffn_t);
                for i in 0..d {
                    x2[pos * d + i] = x1[pos * d + i] + ffn_t[i];
                }
            }

            layers.push(LayerAct {
                l_in,
                h1,
                inv1,
                q,
                k,
                v,
                probs,
                attn,
                x1,
                h2,
                inv2,
                f1r,
                x2: x2.clone(),
            });
            prev = x2;
        }

        let ln_f = &self.w[o.ln_f..o.ln_f + d];
        let mut xn = vec![0.0f32; t * d];
        let mut invf = vec![0.0f32; t];
        for pos in 0..t {
            rmsnorm_fwd(
                &prev[pos * d..pos * d + d],
                ln_f,
                &mut xn[pos * d..pos * d + d],
                &mut invf[pos],
            );
        }
        Act {
            t,
            layers,
            xn,
            invf,
        }
    }

    // ---------- backward ----------

    fn backward_from_dxn(&self, act: &Act, tokens: &[usize], dxn: &[f32], grad: &mut [f32]) {
        let cfg = &self.cfg;
        let o = cfg.offsets();
        let d = cfg.d_model;
        let t = act.t;
        let last = cfg.layers - 1;
        let lnf = &self.w[o.ln_f..o.ln_f + d];
        let mut dx = vec![0.0f32; t * d];
        for pos in 0..t {
            rmsnorm_bwd(
                &act.layers[last].x2[pos * d..pos * d + d],
                lnf,
                act.invf[pos],
                &dxn[pos * d..pos * d + d],
                &mut dx[pos * d..pos * d + d],
                &mut grad[o.ln_f..o.ln_f + d],
            );
        }
        for l in (0..cfg.layers).rev() {
            dx = self.backward_layer(l, &act.layers[l], &dx, grad);
        }
        for pos in 0..t {
            let tok = tokens[pos];
            for i in 0..d {
                grad[o.tok_emb + tok * d + i] += dx[pos * d + i];
                grad[o.pos_emb + pos * d + i] += dx[pos * d + i];
            }
        }
    }

    fn backward_layer(
        &self,
        l: usize,
        la: &LayerAct,
        dx_out: &[f32],
        grad: &mut [f32],
    ) -> Vec<f32> {
        let cfg = &self.cfg;
        let o = cfg.offsets();
        let d = cfg.d_model;
        let ff = cfg.d_ff;
        let heads = cfg.heads;
        let hd = d / heads;
        let t = la.l_in.len() / d;
        let lb = o.layer_base + l * o.layer_stride;

        let w2 = &self.w[lb + o.w2..lb + o.w2 + d * ff];
        let w1 = &self.w[lb + o.w1..lb + o.w1 + ff * d];
        let wo = &self.w[lb + o.wo..lb + o.wo + d * d];
        let wq = &self.w[lb + o.wq..lb + o.wq + d * d];
        let wk = &self.w[lb + o.wk..lb + o.wk + d * d];
        let wv = &self.w[lb + o.wv..lb + o.wv + d * d];
        let g1 = &self.w[lb + o.ln1_g..lb + o.ln1_g + d];
        let g2 = &self.w[lb + o.ln2_g..lb + o.ln2_g + d];

        // dx w.r.t. x1 (the residual stream after attention): starts as dx_out.
        let mut dx1 = dx_out.to_vec();

        // ---- FFN backward ----
        // x2 = x1 + (w2 * relu(w1*h2 + b1) + b2)
        for pos in 0..t {
            let g = &dx_out[pos * d..pos * d + d];
            let f = &la.f1r[pos * ff..pos * ff + ff];
            for oi in 0..d {
                let gv = g[oi];
                if gv == 0.0 {
                    continue;
                }
                grad[lb + o.b2 + oi] += gv;
                let row = &mut grad[lb + o.w2 + oi * ff..lb + o.w2 + oi * ff + ff];
                for j in 0..ff {
                    row[j] += gv * f[j];
                }
            }
        }
        let mut dh2 = vec![0.0f32; t * d];
        let mut df1 = vec![0.0f32; ff];
        for pos in 0..t {
            let g = &dx_out[pos * d..pos * d + d];
            for j in 0..ff {
                df1[j] = 0.0;
            }
            for oi in 0..d {
                let gv = g[oi];
                if gv == 0.0 {
                    continue;
                }
                let row = &w2[oi * ff..oi * ff + ff];
                for j in 0..ff {
                    df1[j] += row[j] * gv;
                }
            }
            let f = &la.f1r[pos * ff..pos * ff + ff];
            let h2 = &la.h2[pos * d..pos * d + d];
            for j in 0..ff {
                let gv = if f[j] > 0.0 { df1[j] } else { 0.0 };
                if gv == 0.0 {
                    continue;
                }
                grad[lb + o.b1 + j] += gv;
                let drow = &mut grad[lb + o.w1 + j * d..lb + o.w1 + j * d + d];
                let wrow = &w1[j * d..j * d + d];
                let dh = &mut dh2[pos * d..pos * d + d];
                for i in 0..d {
                    drow[i] += gv * h2[i];
                    dh[i] += wrow[i] * gv;
                }
            }
        }
        for pos in 0..t {
            rmsnorm_bwd(
                &la.x1[pos * d..pos * d + d],
                g2,
                la.inv2[pos],
                &dh2[pos * d..pos * d + d],
                &mut dx1[pos * d..pos * d + d],
                &mut grad[lb + o.ln2_g..lb + o.ln2_g + d],
            );
        }

        // ---- attention output projection backward ----
        let mut dattn = vec![0.0f32; t * d];
        for pos in 0..t {
            let g = &dx_out[pos * d..pos * d + d];
            let a = &la.attn[pos * d..pos * d + d];
            let da = &mut dattn[pos * d..pos * d + d];
            for oi in 0..d {
                let gv = g[oi];
                if gv == 0.0 {
                    continue;
                }
                let drow = &mut grad[lb + o.wo + oi * d..lb + o.wo + oi * d + d];
                let wrow = &wo[oi * d..oi * d + d];
                for i in 0..d {
                    drow[i] += gv * a[i];
                    da[i] += wrow[i] * gv;
                }
            }
        }

        // ---- causal attention backward ----
        let mut dq = vec![0.0f32; t * d];
        let mut dk = vec![0.0f32; t * d];
        let mut dv = vec![0.0f32; t * d];
        let scale = 1.0 / (hd as f32).sqrt();
        let mut dp = vec![0.0f32; t];
        let mut ds = vec![0.0f32; t];
        for h in 0..heads {
            let off = h * hd;
            for pos in 0..t {
                let da = &dattn[pos * d + off..pos * d + off + hd];
                let mut p_dot_dp = 0.0f32;
                for j in 0..=pos {
                    let p = la.probs[(h * t + pos) * t + j];
                    let vj = &la.v[j * d + off..j * d + off + hd];
                    let mut acc = 0.0f32;
                    for i in 0..hd {
                        acc += da[i] * vj[i];
                    }
                    dp[j] = acc;
                    p_dot_dp += p * acc;
                }
                for j in 0..=pos {
                    let p = la.probs[(h * t + pos) * t + j];
                    ds[j] = p * (dp[j] - p_dot_dp);
                    let dvj = &mut dv[j * d + off..j * d + off + hd];
                    for i in 0..hd {
                        dvj[i] += p * da[i];
                    }
                }
                for i in 0..hd {
                    let mut acc = 0.0f32;
                    let q_i = la.q[pos * d + off + i];
                    for j in 0..=pos {
                        let s = ds[j] * scale;
                        acc += s * la.k[j * d + off + i];
                        dk[j * d + off + i] += s * q_i;
                    }
                    dq[pos * d + off + i] = acc;
                }
            }
        }

        // ---- QKV projections backward ----
        let mut dh1 = vec![0.0f32; t * d];
        for pos in 0..t {
            let h = &la.h1[pos * d..pos * d + d];
            let dh = &mut dh1[pos * d..pos * d + d];
            for oi in 0..d {
                let gq = dq[pos * d + oi];
                let gk = dk[pos * d + oi];
                let gv = dv[pos * d + oi];
                if gq != 0.0 {
                    let drow = &mut grad[lb + o.wq + oi * d..lb + o.wq + oi * d + d];
                    for i in 0..d {
                        drow[i] += gq * h[i];
                    }
                }
                if gk != 0.0 {
                    let drow = &mut grad[lb + o.wk + oi * d..lb + o.wk + oi * d + d];
                    for i in 0..d {
                        drow[i] += gk * h[i];
                    }
                }
                if gv != 0.0 {
                    let drow = &mut grad[lb + o.wv + oi * d..lb + o.wv + oi * d + d];
                    for i in 0..d {
                        drow[i] += gv * h[i];
                    }
                }
                let rq = &wq[oi * d..oi * d + d];
                let rk = &wk[oi * d..oi * d + d];
                let rv = &wv[oi * d..oi * d + d];
                for i in 0..d {
                    dh[i] += rq[i] * gq + rk[i] * gk + rv[i] * gv;
                }
            }
        }

        // ---- RMSNorm1 backward: layer input l_in ----
        for pos in 0..t {
            rmsnorm_bwd(
                &la.l_in[pos * d..pos * d + d],
                g1,
                la.inv1[pos],
                &dh1[pos * d..pos * d + d],
                &mut dx1[pos * d..pos * d + d],
                &mut grad[lb + o.ln1_g..lb + o.ln1_g + d],
            );
        }

        dx1
    }

    // ---------- losses ----------

    /// Mean next-byte cross entropy over a token sequence (tokens[t+1] is the
    /// target for position t). Returns 0 for a 1-token sequence.
    pub fn lm_loss(&self, tokens: &[usize]) -> f32 {
        if tokens.len() < 2 {
            return 0.0;
        }
        let act = self.forward_acts(tokens);
        let o = self.cfg.offsets();
        let d = self.cfg.d_model;
        let vocab = self.cfg.vocab;
        let t = act.t;
        let mut logits = vec![0.0f32; vocab];
        let mut loss = 0.0f64;
        for pos in 0..t - 1 {
            let x = &act.xn[pos * d..pos * d + d];
            for v in 0..vocab {
                logits[v] = dot(&self.w[o.tok_emb + v * d..o.tok_emb + v * d + d], x);
            }
            softmax_inplace(&mut logits);
            loss += -(logits[tokens[pos + 1]].max(1e-12) as f64).ln();
        }
        (loss / (t - 1) as f64) as f32
    }

    /// Adds LM gradients into `grad` and returns the mean loss.
    pub fn lm_loss_and_grad(&self, tokens: &[usize], grad: &mut [f32]) -> f32 {
        let t = tokens.len();
        if t < 2 {
            return 0.0;
        }
        let act = self.forward_acts(tokens);
        let cfg = &self.cfg;
        let o = cfg.offsets();
        let d = cfg.d_model;
        let vocab = cfg.vocab;
        let inv = 1.0 / ((t - 1) as f32);
        let mut dxn = vec![0.0f32; t * d];
        let mut logits = vec![0.0f32; vocab];
        let mut loss = 0.0f64;
        for pos in 0..t - 1 {
            let x = &act.xn[pos * d..pos * d + d];
            for v in 0..vocab {
                logits[v] = dot(&self.w[o.tok_emb + v * d..o.tok_emb + v * d + d], x);
            }
            softmax_inplace(&mut logits);
            let target = tokens[pos + 1];
            loss += -(logits[target].max(1e-12) as f64).ln();
            for v in 0..vocab {
                let dl = (logits[v] - if v == target { 1.0 } else { 0.0 }) * inv;
                if dl == 0.0 {
                    continue;
                }
                let drow = &mut grad[o.tok_emb + v * d..o.tok_emb + v * d + d];
                for i in 0..d {
                    drow[i] += dl * x[i];
                }
                let row = &self.w[o.tok_emb + v * d..o.tok_emb + v * d + d];
                let dx = &mut dxn[pos * d..pos * d + d];
                for i in 0..d {
                    dx[i] += dl * row[i];
                }
            }
        }
        self.backward_from_dxn(&act, tokens, &dxn, grad);
        (loss / (t - 1) as f64) as f32
    }

    /// Classifier cross entropy for one example.
    pub fn cls_loss(&self, input: &[u8], label_idx: usize) -> Result<f32, String> {
        if !self.has_cls {
            return Err("model has no classifier head".into());
        }
        if input.is_empty() {
            return Err("empty input".into());
        }
        let n = input.len().min(self.cfg.max_ctx);
        let tokens: Vec<usize> = input[..n].iter().map(|&b| b as usize).collect();
        let o = self.cfg.offsets();
        let d = self.cfg.d_model;
        let act = self.forward_acts(&tokens);
        let mut pooled = vec![0.0f32; d];
        for pos in 0..act.t {
            for i in 0..d {
                pooled[i] += act.xn[pos * d + i];
            }
        }
        for v in pooled.iter_mut() {
            *v /= act.t as f32;
        }
        let mut logits = [0.0f32; N_CLASSES];
        for c in 0..N_CLASSES {
            logits[c] =
                dot(&self.w[o.cls_w + c * d..o.cls_w + c * d + d], &pooled) + self.w[o.cls_b + c];
        }
        softmax_inplace(&mut logits);
        Ok(-(logits[label_idx].max(1e-12)).ln())
    }

    /// Adds classifier gradients into `grad` and returns the CE loss.
    pub fn cls_loss_and_grad(
        &self,
        input: &[u8],
        label_idx: usize,
        grad: &mut [f32],
    ) -> Result<f32, String> {
        if !self.has_cls {
            return Err("model has no classifier head".into());
        }
        if input.is_empty() {
            return Err("empty input".into());
        }
        let n = input.len().min(self.cfg.max_ctx);
        let tokens: Vec<usize> = input[..n].iter().map(|&b| b as usize).collect();
        let cfg = &self.cfg;
        let o = cfg.offsets();
        let d = cfg.d_model;
        let act = self.forward_acts(&tokens);
        let t = act.t;
        let mut pooled = vec![0.0f32; d];
        for pos in 0..t {
            for i in 0..d {
                pooled[i] += act.xn[pos * d + i];
            }
        }
        for v in pooled.iter_mut() {
            *v /= t as f32;
        }
        let mut logits = [0.0f32; N_CLASSES];
        for c in 0..N_CLASSES {
            logits[c] =
                dot(&self.w[o.cls_w + c * d..o.cls_w + c * d + d], &pooled) + self.w[o.cls_b + c];
        }
        softmax_inplace(&mut logits);
        let loss = -(logits[label_idx].max(1e-12)).ln();
        let mut dlogits = [0.0f32; N_CLASSES];
        for c in 0..N_CLASSES {
            dlogits[c] = logits[c] - if c == label_idx { 1.0 } else { 0.0 };
        }
        let mut dpooled = vec![0.0f32; d];
        for c in 0..N_CLASSES {
            let dl = dlogits[c];
            grad[o.cls_b + c] += dl;
            let drow = &mut grad[o.cls_w + c * d..o.cls_w + c * d + d];
            let row = &self.w[o.cls_w + c * d..o.cls_w + c * d + d];
            for i in 0..d {
                drow[i] += dl * pooled[i];
                dpooled[i] += dl * row[i];
            }
        }
        let mut dxn = vec![0.0f32; t * d];
        let inv_t = 1.0 / t as f32;
        for pos in 0..t {
            for i in 0..d {
                dxn[pos * d + i] = dpooled[i] * inv_t;
            }
        }
        self.backward_from_dxn(&act, &tokens, &dxn, grad);
        Ok(loss)
    }

    // ---------- inference ----------

    /// Next-token logits for the last position of `tokens`.
    pub fn next_logits(&self, tokens: &[usize]) -> Vec<f32> {
        let maxc = self.cfg.max_ctx;
        let toks: Vec<usize> = if tokens.is_empty() {
            vec![32]
        } else if tokens.len() > maxc {
            tokens[tokens.len() - maxc..].to_vec()
        } else {
            tokens.to_vec()
        };
        let act = self.forward_acts(&toks);
        let o = self.cfg.offsets();
        let d = self.cfg.d_model;
        let vocab = self.cfg.vocab;
        let last = (act.t - 1) * d;
        let x = &act.xn[last..last + d];
        let mut logits = vec![0.0f32; vocab];
        for v in 0..vocab {
            logits[v] = dot(&self.w[o.tok_emb + v * d..o.tok_emb + v * d + d], x);
        }
        logits
    }

    pub fn classify(&self, input: &[u8]) -> Result<ClsResult, String> {
        if !self.has_cls {
            return Err("model has no classifier head".into());
        }
        if input.is_empty() {
            return Err("empty input".into());
        }
        let n = input.len().min(self.cfg.max_ctx);
        let tokens: Vec<usize> = input[..n].iter().map(|&b| b as usize).collect();
        let o = self.cfg.offsets();
        let d = self.cfg.d_model;
        let act = self.forward_acts(&tokens);
        let mut pooled = vec![0.0f32; d];
        for pos in 0..act.t {
            for i in 0..d {
                pooled[i] += act.xn[pos * d + i];
            }
        }
        for v in pooled.iter_mut() {
            *v /= act.t as f32;
        }
        let mut logits = [0.0f32; N_CLASSES];
        for c in 0..N_CLASSES {
            logits[c] =
                dot(&self.w[o.cls_w + c * d..o.cls_w + c * d + d], &pooled) + self.w[o.cls_b + c];
        }
        softmax_inplace(&mut logits);
        let label_idx = argmax(&logits);
        Ok(ClsResult {
            label_idx,
            probs: logits.to_vec(),
        })
    }

    /// Greedy when temperature <= 0.0; otherwise samples with a seeded RNG.
    pub fn generate(&self, prompt: &[u8], tokens: usize, temperature: f32, seed: u64) -> Vec<u8> {
        let maxc = self.cfg.max_ctx;
        let mut ctx: Vec<u8> = if prompt.is_empty() {
            vec![b' ']
        } else {
            prompt.to_vec()
        };
        // Match the JS implementation: keep the most recent bytes while leaving room for the new tokens.
        let room = maxc.saturating_sub(tokens).max(1);
        if ctx.len() > room {
            let start = ctx.len() - room;
            ctx = ctx[start..].to_vec();
        }
        let mut rng = Rng::new(seed ^ 0x5EED_0FA1_1A57_1CE5);
        let mut out = Vec::with_capacity(tokens.min(maxc));
        for _ in 0..tokens {
            if ctx.len() >= maxc {
                break;
            }
            let toks: Vec<usize> = ctx.iter().map(|&b| b as usize).collect();
            let mut logits = self.next_logits(&toks);
            let next = if temperature <= 0.0 {
                argmax(&logits)
            } else {
                for v in logits.iter_mut() {
                    *v /= temperature;
                }
                softmax_inplace(&mut logits);
                let r = rng.next_f32();
                let mut acc = 0.0f32;
                let mut pick = logits.len() - 1;
                for (i, &p) in logits.iter().enumerate() {
                    acc += p;
                    if r < acc {
                        pick = i;
                        break;
                    }
                }
                pick
            };
            out.push(next as u8);
            ctx.push(next as u8);
        }
        out
    }

    // ---------- checkpoint IO ----------

    pub fn save(&self, path: &Path) -> io::Result<()> {
        let mut bytes = Vec::with_capacity(8 + 28 + self.w.len() * 4);
        bytes.extend_from_slice(MAGIC);
        for v in [
            self.cfg.vocab,
            self.cfg.d_model,
            self.cfg.layers,
            self.cfg.heads,
            self.cfg.d_ff,
            self.cfg.max_ctx,
        ] {
            bytes.extend_from_slice(&(v as u32).to_le_bytes());
        }
        bytes.extend_from_slice(&(if self.has_cls { 1u32 } else { 0u32 }).to_le_bytes());
        for v in &self.w {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        fs::write(path, bytes)
    }

    pub fn load(path: &Path) -> Result<Model, String> {
        let bytes = fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
        if bytes.len() < 8 + 28 || &bytes[0..8] != MAGIC {
            return Err("not a VANTA checkpoint (bad magic)".into());
        }
        let u32_at = |off: usize| -> u32 {
            u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
        };
        let cfg = Config {
            vocab: u32_at(8) as usize,
            d_model: u32_at(12) as usize,
            layers: u32_at(16) as usize,
            heads: u32_at(20) as usize,
            d_ff: u32_at(24) as usize,
            max_ctx: u32_at(28) as usize,
        };
        let flags = u32_at(32);
        let has_cls = flags & 1 != 0;
        cfg.validate()?;
        let o = cfg.offsets();
        let want = if has_cls { o.total } else { o.total_no_cls };
        let payload = &bytes[36..];
        if payload.len() != want * 4 {
            return Err(format!(
                "checkpoint payload is {} bytes, expected {} for {} params",
                payload.len(),
                want * 4,
                want
            ));
        }
        let mut w = Vec::with_capacity(want);
        for chunk in payload.as_chunks::<4>().0 {
            w.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        Model::from_parts(cfg, has_cls, w)
    }

    // ---------- export ----------

    pub fn export_js(&self) -> String {
        let cfg = &self.cfg;
        let o = cfg.offsets();
        let d = cfg.d_model;
        let ff = cfg.d_ff;
        let mut s = String::new();
        s.push_str("{\n  \"model\": \"VANTA-S1\",\n  \"config\": {");
        s.push_str(&format!(
            "\"vocab\":{},\"d_model\":{},\"layers\":{},\"heads\":{},\"d_ff\":{},\"max_ctx\":{}",
            cfg.vocab, cfg.d_model, cfg.layers, cfg.heads, cfg.d_ff, cfg.max_ctx
        ));
        s.push_str("},\n  \"labels\": [");
        for (i, l) in LABELS.iter().enumerate() {
            if i > 0 {
                s.push(',');
            }
            s.push('"');
            s.push_str(l);
            s.push('"');
        }
        s.push_str(&format!(
            "],\n  \"has_cls\": {},\n  \"dtype\": \"f32le\",\n  \"tensors\": {{\n",
            self.has_cls
        ));
        let mut first = true;
        let add = |name: &str, slice: &[f32], s: &mut String, first: &mut bool| {
            if !*first {
                s.push_str(",\n");
            }
            *first = false;
            s.push_str("    \"");
            s.push_str(name);
            s.push_str("\": \"");
            s.push_str(&b64_encode_f32(slice));
            s.push('"');
        };
        add(
            "tok_emb",
            &self.w[o.tok_emb..o.tok_emb + cfg.vocab * d],
            &mut s,
            &mut first,
        );
        add(
            "pos_emb",
            &self.w[o.pos_emb..o.pos_emb + cfg.max_ctx * d],
            &mut s,
            &mut first,
        );
        for l in 0..cfg.layers {
            let lb = o.layer_base + l * o.layer_stride;
            add(
                &format!("l{l}.ln1_g"),
                &self.w[lb + o.ln1_g..lb + o.ln1_g + d],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.wq"),
                &self.w[lb + o.wq..lb + o.wq + d * d],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.wk"),
                &self.w[lb + o.wk..lb + o.wk + d * d],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.wv"),
                &self.w[lb + o.wv..lb + o.wv + d * d],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.wo"),
                &self.w[lb + o.wo..lb + o.wo + d * d],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.ln2_g"),
                &self.w[lb + o.ln2_g..lb + o.ln2_g + d],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.w1"),
                &self.w[lb + o.w1..lb + o.w1 + ff * d],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.b1"),
                &self.w[lb + o.b1..lb + o.b1 + ff],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.w2"),
                &self.w[lb + o.w2..lb + o.w2 + d * ff],
                &mut s,
                &mut first,
            );
            add(
                &format!("l{l}.b2"),
                &self.w[lb + o.b2..lb + o.b2 + d],
                &mut s,
                &mut first,
            );
        }
        add("ln_f", &self.w[o.ln_f..o.ln_f + d], &mut s, &mut first);
        if self.has_cls {
            add(
                "cls_w",
                &self.w[o.cls_w..o.cls_w + N_CLASSES * d],
                &mut s,
                &mut first,
            );
            add(
                "cls_b",
                &self.w[o.cls_b..o.cls_b + N_CLASSES],
                &mut s,
                &mut first,
            );
        }
        s.push_str("\n  }\n}\n");
        s
    }
}

pub fn b64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    let mut i = 0;
    while i + 3 <= data.len() {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | data[i + 2] as u32;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(TABLE[((n >> 6) & 63) as usize] as char);
        out.push(TABLE[(n & 63) as usize] as char);
        i += 3;
    }
    let rem = data.len() - i;
    if rem == 1 {
        let n = (data[i] as u32) << 16;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8);
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(TABLE[((n >> 6) & 63) as usize] as char);
        out.push('=');
    }
    out
}

fn b64_encode_f32(xs: &[f32]) -> String {
    let mut bytes = Vec::with_capacity(xs.len() * 4);
    for v in xs {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    b64_encode(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiny_cfg() -> Config {
        Config {
            vocab: 256,
            d_model: 8,
            layers: 2,
            heads: 2,
            d_ff: 16,
            max_ctx: 8,
        }
    }

    fn grad_norm(g: &[f32]) -> f32 {
        g.iter().map(|v| v * v).sum::<f32>().sqrt()
    }

    #[test]
    fn test_rmsnorm_forward_backward() {
        let x = [0.5f32, -1.25, 2.0, 0.75];
        let g = [1.2f32, 0.8, 1.0, 0.5];
        let mut y = [0.0f32; 4];
        let mut inv = 0.0f32;
        rmsnorm_fwd(&x, &g, &mut y, &mut inv);
        let dy = [0.3f32, -0.4, 0.2, 0.9];
        let mut dx = [0.0f32; 4];
        let mut dg = [0.0f32; 4];
        rmsnorm_bwd(&x, &g, inv, &dy, &mut dx, &mut dg);
        // finite differences on x and g
        let eps = 1e-3f32;
        for i in 0..4 {
            let mut xp = x;
            let mut xm = x;
            xp[i] += eps;
            xm[i] -= eps;
            let mut yp = [0.0f32; 4];
            let mut ym = [0.0f32; 4];
            let mut ip = 0.0;
            let mut im = 0.0;
            rmsnorm_fwd(&xp, &g, &mut yp, &mut ip);
            rmsnorm_fwd(&xm, &g, &mut ym, &mut im);
            let np: f32 = (0..4).map(|k| yp[k] * dy[k]).sum();
            let nm: f32 = (0..4).map(|k| ym[k] * dy[k]).sum();
            let num = (np - nm) / (2.0 * eps);
            assert!(
                (num - dx[i]).abs() < 2e-2,
                "dx[{i}] num={num} ana={}",
                dx[i]
            );
            let mut gp = g;
            let mut gm = g;
            gp[i] += eps;
            gm[i] -= eps;
            let mut yp = [0.0f32; 4];
            let mut ym = [0.0f32; 4];
            rmsnorm_fwd(&x, &gp, &mut yp, &mut ip);
            rmsnorm_fwd(&x, &gm, &mut ym, &mut im);
            let np: f32 = (0..4).map(|k| yp[k] * dy[k]).sum();
            let nm: f32 = (0..4).map(|k| ym[k] * dy[k]).sum();
            let num = (np - nm) / (2.0 * eps);
            assert!(
                (num - dg[i]).abs() < 2e-2,
                "dg[{i}] num={num} ana={}",
                dg[i]
            );
        }
    }

    #[test]
    fn test_softmax_and_argmax() {
        let mut s = [1.0f32, 2.0, 3.0];
        softmax_inplace(&mut s);
        assert!((s.iter().sum::<f32>() - 1.0).abs() < 1e-6);
        assert!(s[2] > s[1] && s[1] > s[0]);
        assert_eq!(argmax(&[0.1, 0.9, 0.9, 0.2]), 1);
    }

    #[test]
    fn test_init_layout_param_count() {
        let cfg = tiny_cfg();
        let o = cfg.offsets();
        let m = Model::init(cfg, 1).unwrap();
        assert_eq!(m.param_count(), o.total_no_cls);
        assert!(!m.has_cls);
        let mut m = m;
        m.add_cls_head(2).unwrap();
        assert_eq!(m.param_count(), o.total);
        assert_eq!(
            m.param_count(),
            256 * 8 + 8 * 8 + 2 * (8 + 4 * 64 + 8 + 16 * 8 + 16 + 8 * 16 + 8) + 8 + 6 * 8 + 6
        );
        assert!(m.add_cls_head(3).is_err());
    }

    #[test]
    fn test_causal_mask() {
        let cfg = tiny_cfg();
        let m = Model::init(cfg, 3).unwrap();
        let a = [10usize, 20, 30, 40];
        let mut b = a;
        b[3] = 200;
        let la = m.next_logits(&a);
        let lb = m.next_logits(&b);
        // Last-position logits depend on all tokens, so they differ; compare an
        // earlier position by truncating.
        let la2 = m.next_logits(&a[..2]);
        let lb2 = m.next_logits(&b[..2]);
        for i in 0..256 {
            assert!((la2[i] - lb2[i]).abs() < 1e-6);
        }
        assert!(la.iter().zip(lb.iter()).any(|(x, y)| (x - y).abs() > 1e-6));
    }

    #[test]
    fn test_lm_gradient_matches_finite_difference() {
        let cfg = tiny_cfg();
        let model = Model::init(cfg, 11).unwrap();
        let tokens = [65usize, 66, 67, 68, 69];
        let mut grad = vec![0.0f32; model.param_count()];
        let loss = model.lm_loss_and_grad(&tokens, &mut grad);
        assert!((loss - model.lm_loss(&tokens)).abs() < 1e-5);
        assert!(grad_norm(&grad) > 0.0);
        let o = cfg.offsets();
        let eps = 2e-3f32;
        // Pick a spread of indices: embeddings, attention, FFN, norms.
        let d = cfg.d_model;
        let lb = o.layer_base + o.layer_stride; // layer 1
        let picks = [
            o.tok_emb + 65 * d + 3,
            o.tok_emb + 70 * d + 1,
            o.pos_emb + 2 * d + 5,
            lb + o.ln1_g + 2,
            lb + o.wq + 3 * d + 4,
            lb + o.wk + 5 * d + 1,
            lb + o.wv + 2 * d + 7,
            lb + o.wo + 6 * d + 3,
            lb + o.ln2_g + 4,
            lb + o.w1 + 7 * d + 2,
            lb + o.b1 + 5,
            lb + o.w2 + 4 * cfg.d_ff + 6,
            lb + o.b2 + 1,
            o.ln_f + 3,
        ];
        for &idx in &picks {
            let mut wp = model.w.clone();
            wp[idx] += eps;
            let mp = Model::from_parts(cfg, false, wp).unwrap();
            let mut wm = model.w.clone();
            wm[idx] -= eps;
            let mm = Model::from_parts(cfg, false, wm).unwrap();
            let num = (mp.lm_loss(&tokens) - mm.lm_loss(&tokens)) / (2.0 * eps);
            let ana = grad[idx];
            let tol = 3e-2 * num.abs().max(ana.abs()).max(1.0);
            assert!(
                (num - ana).abs() < tol,
                "lm grad mismatch at {idx}: num={num} ana={ana}"
            );
        }
    }

    #[test]
    fn test_cls_gradient_matches_finite_difference() {
        let cfg = tiny_cfg();
        let mut model = Model::init(cfg, 12).unwrap();
        let lm_len = model.param_count();
        model.add_cls_head(13).unwrap();
        let text = b"cur.execute(q + name)";
        let label = 0usize;
        let mut grad = vec![0.0f32; model.param_count()];
        let loss = model.cls_loss_and_grad(text, label, &mut grad).unwrap();
        assert!((loss - model.cls_loss(text, label).unwrap()).abs() < 1e-5);
        let o = cfg.offsets();
        let d = cfg.d_model;
        let eps = 2e-3f32;
        let picks = [
            lm_len - 10,
            o.tok_emb + 99 * d + 2,
            o.pos_emb + d + 4,
            o.layer_base + o.wv + d + 1,
            o.layer_base + o.w2 + 2 * cfg.d_ff + 1,
            o.ln_f + 5,
            o.cls_w + 2 * d + 3,
            o.cls_b,
            o.cls_b + 3,
            o.cls_b + 5,
        ];
        for &idx in &picks {
            let mut wp = model.w.clone();
            wp[idx] += eps;
            let mp = Model::from_parts(cfg, true, wp).unwrap();
            let mut wm = model.w.clone();
            wm[idx] -= eps;
            let mm = Model::from_parts(cfg, true, wm).unwrap();
            let num = (mp.cls_loss(text, label).unwrap() - mm.cls_loss(text, label).unwrap())
                / (2.0 * eps);
            let ana = grad[idx];
            let tol = 4e-2 * num.abs().max(ana.abs()).max(1.0);
            assert!(
                (num - ana).abs() < tol,
                "cls grad mismatch at {idx}: num={num} ana={ana}"
            );
        }
    }

    #[test]
    fn test_checkpoint_roundtrip_and_export() {
        let cfg = tiny_cfg();
        let mut m = Model::init(cfg, 21).unwrap();
        m.add_cls_head(22).unwrap();
        let path = std::env::temp_dir().join(format!("vanta-test-{}.bin", std::process::id()));
        m.save(&path).unwrap();
        let back = Model::load(&path).unwrap();
        let _ = fs::remove_file(&path);
        assert_eq!(back.cfg, m.cfg);
        assert!(back.has_cls);
        assert_eq!(back.w, m.w);
        let json = m.export_js();
        assert!(json.contains("\"model\": \"VANTA-S1\""));
        assert!(json.contains("\"l1.w2\""));
        assert!(json.contains("\"cls_w\""));
        assert!(json.contains("\"dtype\": \"f32le\""));
    }

    #[test]
    fn test_load_rejects_bad_checkpoint() {
        let path = std::env::temp_dir().join(format!("vanta-bad-{}.bin", std::process::id()));
        fs::write(&path, b"not a model").unwrap();
        assert!(Model::load(&path).is_err());
        fs::remove_file(&path).ok();
    }

    #[test]
    fn test_generate_greedy_and_sampling() {
        let cfg = tiny_cfg();
        let mut m = Model::init(cfg, 31).unwrap();
        m.add_cls_head(32).unwrap();
        let g1 = m.generate(b"hello", 3, 0.0, 1);
        let g2 = m.generate(b"hello", 3, 0.0, 2);
        assert_eq!(g1, g2);
        assert_eq!(g1.len(), 3);
        let s1 = m.generate(b"hello", 3, 1.0, 1);
        let s2 = m.generate(b"hello", 3, 1.0, 1);
        assert_eq!(s1, s2);
        // Long prompt is truncated to the recent bytes and still generates.
        let long = vec![b'a'; 40];
        assert_eq!(m.generate(&long, 4, 0.0, 1).len(), 4);
        // Like JS: reserve room for the new tokens; context never exceeds max_ctx.
        assert_eq!(m.generate(b"hello", 8, 0.0, 1).len(), 7);
    }

    #[test]
    fn test_classify_shape_and_empty_error() {
        let cfg = tiny_cfg();
        let mut m = Model::init(cfg, 41).unwrap();
        assert!(m.classify(b"x").is_err());
        m.add_cls_head(42).unwrap();
        assert!(m.classify(b"").is_err());
        let r = m.classify(b"SELECT * FROM t").unwrap();
        assert_eq!(r.probs.len(), 6);
        assert!((r.probs.iter().sum::<f32>() - 1.0).abs() < 1e-5);
        assert_eq!(r.label_idx, argmax(&r.probs));
    }

    #[test]
    fn test_b64_encode_padding() {
        assert_eq!(b64_encode(b""), "");
        assert_eq!(b64_encode(b"f"), "Zg==");
        assert_eq!(b64_encode(b"fo"), "Zm8=");
        assert_eq!(b64_encode(b"foo"), "Zm9v");
        assert_eq!(b64_encode(b"foobar"), "Zm9vYmFy");
    }
}
