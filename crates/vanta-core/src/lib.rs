//! VANTA-S1 core: a small from-scratch byte-level transformer with a tied
//! language-model head and a 6-class security triage head.
//!
//! Index loops in this crate mirror row-major matrix layouts; the math is
//! covered by finite-difference gradient tests.
#![allow(clippy::needless_range_loop, clippy::too_many_arguments)]

pub mod jsonl;
pub mod model;
pub mod rng;
pub mod train;

pub use jsonl::{parse_triage_jsonl, TriageExample};
pub use model::{Config, Model, LABELS};
pub use train::{
    eval_bpb, train_classifier, train_lm, ClsMetrics, ClsTrainCfg, LmMetrics, LmTrainCfg,
};
