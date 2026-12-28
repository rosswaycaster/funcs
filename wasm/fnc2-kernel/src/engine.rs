#![allow(dead_code)]

use crate::fnc2::{
    LayerTensors, ParsedFnc2, DTYPE_F32, DTYPE_INT8_ROW_F32, FLAG_BERT, FLAG_EMBED_ONLY, FLAG_LOOPED,
    FLAG_LOOPSET, FLAG_SPAN_HEAD, FLAG_SPAN_V2, FLAG_STATIC_EMB, MAX_OPTS,
};
use crate::math::{expf, gelu, lnf, sincosf, sqrtf};
use crate::pltc_v2::{
    ParsedPltcV2, MAX_PLTC_RANK, PLTC_FLAG_BOUNDARY_DELTA, PLTC_FLAG_FIELD_BANK,
    PLTC_FLAG_PAIR_ADAPTER, PLTC_FLAG_PRESENCE_ADAPTER, PLTC_FLAG_SCOPE_DELTA,
    PLTC_FLAG_SPAN_ADAPTER, PLTC_FLAG_TOK_ADAPTER,
};
use crate::simd::{
    add_bias_rows_f32, axpy_f32, dequant_int4_g64_row, dequant_int8_row, dequant_row_into,
    dot_f32, layernorm_bias_f32, layernorm_f32, matmul_weight, matvec_head, matvec_weight_accum,
};

const MAX_SLOTS: usize = MAX_OPTS + 1;
pub const MAX_SPAN_CANDS: usize = 256;
pub const MAX_SPAN_FLDS: usize = 64;

pub struct Scratch {
    pub raw_ptr: *mut f32,
    pub max_seq_len: usize,
    pub hidden_dim: usize,
    pub intermediate_dim: usize,
    pub head_dim: usize,
    pub head_hidden: usize,

    pub h0: *mut f32,         // [S, D]
    pub x: *mut f32,          // [S, D]
    pub x_in: *mut f32,       // [S, D]
    pub x_prop: *mut f32,     // [S, D]
    pub x_norm: *mut f32,     // [S, D]
    pub qkv: *mut f32,        // [S, 3D]
    pub attn_out: *mut f32,   // [S, D]
    pub proj_out: *mut f32,   // [S, D]
    pub mlp_in: *mut f32,     // [S, 2I] (or [S, I] for BERT)
    pub mlp_act: *mut f32,    // [S, I]
    pub scores: *mut f32,     // [S]
    pub w_tmp: *mut f32,      // [WEIGHT_ROWS * max(D, I)]
    pub rope_cos: *mut f32,   // [S, Dh/2]
    pub rope_sin: *mut f32,   // [S, Dh/2]
    pub local_rope_cos: *mut f32, // [S, Dh/2]
    pub local_rope_sin: *mut f32, // [S, Dh/2]
    pub set_s0: *mut f32,     // [MAX_SLOTS, D]
    pub set_s: *mut f32,      // [MAX_SLOTS, D]
    pub set_in: *mut f32,     // [MAX_SLOTS, D]
    pub set_prop: *mut f32,   // [MAX_SLOTS, D]
    pub set_norm: *mut f32,   // [MAX_SLOTS, D]
    pub pair_feat: *mut f32,  // [4D]
    pub none_feat: *mut f32,  // [3D]
    pub head_h: *mut f32,     // [head_hidden]
    pub z_jepa: *mut f32,     // [64]
    pub tok_tmp: *mut u32,    // [S]
    pub pos_tmp: *mut u32,    // [MAX_OPTS]

    // Span extractor scratch (reusable, 0 B linear memory growth per call)
    pub span_start_logits: *mut f32, // [S]
    pub span_end_logits: *mut f32,   // [S]
    pub span_feat: *mut f32,         // [3D]
    pub span_h1: *mut f32,           // [H]
    pub span_z: *mut f32,            // [MAX_SPAN_CANDS * H]
    pub span_q: *mut f32,            // [MAX_SPAN_FLDS * H]
    pub span_pair_tmp: *mut f32,     // [H]
    pub span_top_starts: *mut u16,   // [S]
    pub span_top_ends: *mut u16,     // [S]
    pub span_cand_i: *mut u16,       // [MAX_SPAN_CANDS]
    pub span_cand_j: *mut u16,       // [MAX_SPAN_CANDS]
    pub span_cand_score: *mut f32,   // [MAX_SPAN_CANDS]
    pub span_pres_feat: *mut f32,    // [2D]
    pub span_pres_h: *mut f32,       // [H]
    pub span_pair_a: *mut f32,       // [MAX_SPAN_CANDS * MAX_PLTC_RANK]
    pub span_pair_b: *mut f32,       // [MAX_SPAN_CANDS * MAX_PLTC_RANK]
}

unsafe fn fill_rope_table(cos_out: *mut f32, sin_out: *mut f32, max_seq_len: usize, head_dim: usize, theta: f32) {
    let half = head_dim / 2;
    let ln_theta = lnf(theta);
    for k in 0..half {
        let inv_freq = expf(-((2 * k) as f32 / (head_dim as f32)) * ln_theta);
        for pos in 0..max_seq_len {
            let angle = (pos as f32) * inv_freq;
            let (s, c) = sincosf(angle);
            *cos_out.add(pos * half + k) = c;
            *sin_out.add(pos * half + k) = s;
        }
    }
}

pub unsafe fn alloc_scratch(model: &ParsedFnc2, alloc_fn: impl FnOnce(usize) -> *mut u8) -> Result<Scratch, i32> {
    let s = model.header.max_seq_len;
    let d = model.header.hidden_dim;
    let inter = model.header.intermediate_dim;
    let is_static_emb = (model.header.flags & FLAG_STATIC_EMB) != 0;
    let is_bert = (model.header.flags & FLAG_BERT) != 0;
    let is_span_head = (model.header.flags & FLAG_SPAN_HEAD) != 0;
    let is_span_v2 = (model.header.flags & FLAG_SPAN_V2) != 0;
    let hd = if model.header.num_heads > 0 { d / model.header.num_heads } else { d };
    let half = hd / 2;
    let hh = model.header.head_hidden.max(1);

    let mlp_in_stride = if is_static_emb { 0 } else if is_bert { inter } else { 2 * inter };
    let align4 = |n: usize| (n + 3) & !3;

    let mut total_f32s = align4(s * d) * 7
        + align4(s * 3 * d)
        + align4(s * mlp_in_stride)
        + align4(s * inter)
        + align4(s)
        + align4(crate::simd::WEIGHT_ROWS * d.max(inter))
        + align4(s * half) * 4
        + align4(MAX_SLOTS * d) * 5
        + align4(4 * d)
        + align4(3 * d)
        + align4(hh)
        + align4(64)
        + align4(s)
        + align4(MAX_OPTS);

    if is_span_head {
        total_f32s += align4(s) * 2
            + align4(3 * d)
            + align4(hh) * 2
            + align4(MAX_SPAN_CANDS * hh)
            + align4(MAX_SPAN_FLDS * hh)
            + align4(s) * 2
            + align4(MAX_SPAN_CANDS) * 3
            + align4(MAX_SPAN_CANDS * MAX_PLTC_RANK) * 2;
        if is_span_v2 {
            total_f32s += align4(2 * d) + align4(hh);
        }
    }

    let raw_u8 = alloc_fn(total_f32s.checked_mul(4).ok_or(-13)?);
    if raw_u8.is_null() {
        return Err(-13);
    }
    let mut cur = raw_u8 as *mut f32;
    let mut take = |n: usize| -> *mut f32 {
        let p = cur;
        cur = cur.add(align4(n));
        p
    };

    let sc = Scratch {
        raw_ptr: raw_u8 as *mut f32,
        max_seq_len: s,
        hidden_dim: d,
        intermediate_dim: inter,
        head_dim: hd,
        head_hidden: hh,
        h0: take(s * d),
        x: take(s * d),
        x_in: take(s * d),
        x_prop: take(s * d),
        x_norm: take(s * d),
        qkv: take(s * 3 * d),
        attn_out: take(s * d),
        proj_out: take(s * d),
        mlp_in: take(s * mlp_in_stride),
        mlp_act: take(s * inter),
        scores: take(s),
        w_tmp: take(crate::simd::WEIGHT_ROWS * d.max(inter)),
        rope_cos: take(s * half),
        rope_sin: take(s * half),
        local_rope_cos: take(s * half),
        local_rope_sin: take(s * half),
        set_s0: take(MAX_SLOTS * d),
        set_s: take(MAX_SLOTS * d),
        set_in: take(MAX_SLOTS * d),
        set_prop: take(MAX_SLOTS * d),
        set_norm: take(MAX_SLOTS * d),
        pair_feat: take(4 * d),
        none_feat: take(3 * d),
        head_h: take(hh),
        z_jepa: take(64),
        tok_tmp: take(s) as *mut u32,
        pos_tmp: take(MAX_OPTS) as *mut u32,

        span_start_logits: if is_span_head { take(s) } else { core::ptr::null_mut() },
        span_end_logits: if is_span_head { take(s) } else { core::ptr::null_mut() },
        span_feat: if is_span_head { take(3 * d) } else { core::ptr::null_mut() },
        span_h1: if is_span_head { take(hh) } else { core::ptr::null_mut() },
        span_z: if is_span_head { take(MAX_SPAN_CANDS * hh) } else { core::ptr::null_mut() },
        span_q: if is_span_head { take(MAX_SPAN_FLDS * hh) } else { core::ptr::null_mut() },
        span_pair_tmp: if is_span_head { take(hh) } else { core::ptr::null_mut() },
        span_top_starts: if is_span_head { take(s) as *mut u16 } else { core::ptr::null_mut() },
        span_top_ends: if is_span_head { take(s) as *mut u16 } else { core::ptr::null_mut() },
        span_cand_i: if is_span_head { take(MAX_SPAN_CANDS) as *mut u16 } else { core::ptr::null_mut() },
        span_cand_j: if is_span_head { take(MAX_SPAN_CANDS) as *mut u16 } else { core::ptr::null_mut() },
        span_cand_score: if is_span_head { take(MAX_SPAN_CANDS) } else { core::ptr::null_mut() },
        span_pres_feat: if is_span_v2 { take(2 * d) } else { core::ptr::null_mut() },
        span_pres_h: if is_span_v2 { take(hh) } else { core::ptr::null_mut() },
        span_pair_a: if is_span_head { take(MAX_SPAN_CANDS * MAX_PLTC_RANK) } else { core::ptr::null_mut() },
        span_pair_b: if is_span_head { take(MAX_SPAN_CANDS * MAX_PLTC_RANK) } else { core::ptr::null_mut() },
    };

    if !is_bert && !is_static_emb && half > 0 {
        fill_rope_table(sc.rope_cos, sc.rope_sin, s, hd, model.header.rope_theta);
        fill_rope_table(sc.local_rope_cos, sc.local_rope_sin, s, hd, model.header.local_rope_theta);
    }
    Ok(sc)
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
unsafe fn load_tok_emb_row(model: &ParsedFnc2, tid: usize, dst: *mut f32, d: usize) {
    let base = model.base_ptr;
    let emb = model.tok_embeddings;
    match emb.dtype {
        DTYPE_F32 => core::ptr::copy_nonoverlapping((base.add(emb.data_offset) as *const f32).add(tid * d), dst, d),
        DTYPE_INT8_ROW_F32 => {
            let scales = core::slice::from_raw_parts(base.add(emb.scales_offset) as *const f32, emb.rows);
            dequant_int8_row((base.add(emb.data_offset) as *const i8).add(tid * d), scales[tid], d, dst);
        }
        _ => {
            let rb = d >> 1;
            let sb = (d >> 6) * 2;
            dequant_int4_g64_row(base.add(emb.data_offset + tid * rb), base.add(emb.scales_offset + tid * sb), d, dst);
        }
    }
}

unsafe fn run_modernbert_block(
    model: &ParsedFnc2,
    sc: &mut Scratch,
    lt: &LayerTensors,
    layer_idx: usize,
    x_buf: *mut f32,
    tokens: &[u32],
    seq_len: usize,
) {
    let d = model.header.hidden_dim;
    let inter = model.header.intermediate_dim;
    let num_heads = model.header.num_heads;
    let head_dim = sc.head_dim;
    let half = head_dim / 2;
    let eps = model.header.norm_eps;
    let pad_id = model.header.pad_token_id;
    let base = model.base_ptr;
    let attn_scale = 1.0 / sqrtf(head_dim as f32);

    let local_win = model.header.local_window;
    let global_every = model.header.global_attn_every_n_layers;
    let is_global = if local_win == 0 {
        true
    } else if global_every == 0 {
        false
    } else {
        (layer_idx % global_every) == 0
    };
    let half_win = local_win / 2;
    let (rope_c_base, rope_s_base) = if is_global {
        (sc.rope_cos, sc.rope_sin)
    } else {
        (sc.local_rope_cos, sc.local_rope_sin)
    };

    let attn_in = if lt.attn_norm.present {
        let gamma = core::slice::from_raw_parts(base.add(lt.attn_norm.data_offset) as *const f32, d);
        if lt.attn_norm_b.present {
            let beta = core::slice::from_raw_parts(base.add(lt.attn_norm_b.data_offset) as *const f32, d);
            for t in 0..seq_len {
                layernorm_bias_f32(
                    core::slice::from_raw_parts(x_buf.add(t * d), d),
                    gamma,
                    beta,
                    eps,
                    core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
                );
            }
        } else {
            for t in 0..seq_len {
                layernorm_f32(
                    core::slice::from_raw_parts(x_buf.add(t * d), d),
                    gamma,
                    eps,
                    core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
                );
            }
        }
        sc.x_norm as *const f32
    } else {
        x_buf as *const f32
    };

    matmul_weight(attn_in, seq_len, lt.attn_wqkv, base, sc.qkv, sc.w_tmp);
    if lt.attn_bqkv.present {
        add_bias_rows_f32(sc.qkv, base.add(lt.attn_bqkv.data_offset) as *const f32, seq_len, 3 * d);
    }

    for t in 0..seq_len {
        let cos_t = rope_c_base.add(t * half);
        let sin_t = rope_s_base.add(t * half);
        let q_base = sc.qkv.add(t * 3 * d);
        let k_base = q_base.add(d);
        for h in 0..num_heads {
            let qh = q_base.add(h * head_dim);
            let kh = k_base.add(h * head_dim);
            for j in 0..half {
                let c = *cos_t.add(j);
                let s = *sin_t.add(j);
                let q1 = *qh.add(j);
                let q2 = *qh.add(j + half);
                *qh.add(j) = q1 * c - q2 * s;
                *qh.add(j + half) = q2 * c + q1 * s;
                let k1 = *kh.add(j);
                let k2 = *kh.add(j + half);
                *kh.add(j) = k1 * c - k2 * s;
                *kh.add(j + half) = k2 * c + k1 * s;
            }
        }
    }

    for t in 0..seq_len {
        let q_t = sc.qkv.add(t * 3 * d);
        let out_t = sc.attn_out.add(t * d);
        for h in 0..num_heads {
            let qh = core::slice::from_raw_parts(q_t.add(h * head_dim), head_dim);
            let mut max_s = -1.0e30f32;
            for j in 0..seq_len {
                let s_val = if tokens[j] == pad_id || (!is_global && t.abs_diff(j) > half_win) {
                    -1.0e9f32
                } else {
                    let kh = core::slice::from_raw_parts(sc.qkv.add(j * 3 * d + d + h * head_dim), head_dim);
                    dot_f32(qh, kh) * attn_scale
                };
                *sc.scores.add(j) = s_val;
                if s_val > max_s { max_s = s_val; }
            }
            let mut sum_exp = 0.0f32;
            for j in 0..seq_len {
                let e = expf(*sc.scores.add(j) - max_s);
                *sc.scores.add(j) = e;
                sum_exp += e;
            }
            let inv_sum = if sum_exp > 0.0 { 1.0 / sum_exp } else { 0.0 };
            let oh = core::slice::from_raw_parts_mut(out_t.add(h * head_dim), head_dim);
            for idx in 0..head_dim { oh[idx] = 0.0; }
            for j in 0..seq_len {
                let p = *sc.scores.add(j) * inv_sum;
                if p > 0.0 {
                    let vh = core::slice::from_raw_parts(sc.qkv.add(j * 3 * d + 2 * d + h * head_dim), head_dim);
                    axpy_f32(oh, vh, p);
                }
            }
        }
    }

    matmul_weight(sc.attn_out, seq_len, lt.attn_wo, base, sc.proj_out, sc.w_tmp);
    if lt.attn_bo.present {
        add_bias_rows_f32(sc.proj_out, base.add(lt.attn_bo.data_offset) as *const f32, seq_len, d);
    }
    axpy_f32(core::slice::from_raw_parts_mut(x_buf, seq_len * d), core::slice::from_raw_parts(sc.proj_out, seq_len * d), 1.0);

    let m_gamma = core::slice::from_raw_parts(base.add(lt.mlp_norm.data_offset) as *const f32, d);
    if lt.mlp_norm_b.present {
        let m_beta = core::slice::from_raw_parts(base.add(lt.mlp_norm_b.data_offset) as *const f32, d);
        for t in 0..seq_len {
            layernorm_bias_f32(
                core::slice::from_raw_parts(x_buf.add(t * d), d),
                m_gamma,
                m_beta,
                eps,
                core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
            );
        }
    } else {
        for t in 0..seq_len {
            layernorm_f32(
                core::slice::from_raw_parts(x_buf.add(t * d), d),
                m_gamma,
                eps,
                core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
            );
        }
    }
    matmul_weight(sc.x_norm, seq_len, lt.mlp_wi, base, sc.mlp_in, sc.w_tmp);
    if lt.mlp_bi.present {
        add_bias_rows_f32(sc.mlp_in, base.add(lt.mlp_bi.data_offset) as *const f32, seq_len, 2 * inter);
    }
    for t in 0..seq_len {
        let inp = sc.mlp_in.add(t * 2 * inter);
        let gate = inp.add(inter);
        let act = sc.mlp_act.add(t * inter);
        for j in 0..inter {
            *act.add(j) = gelu(*inp.add(j)) * *gate.add(j);
        }
    }
    matmul_weight(sc.mlp_act, seq_len, lt.mlp_wo, base, sc.proj_out, sc.w_tmp);
    if lt.mlp_bo.present {
        add_bias_rows_f32(sc.proj_out, base.add(lt.mlp_bo.data_offset) as *const f32, seq_len, d);
    }
    axpy_f32(core::slice::from_raw_parts_mut(x_buf, seq_len * d), core::slice::from_raw_parts(sc.proj_out, seq_len * d), 1.0);
}

unsafe fn run_bert_block(
    model: &ParsedFnc2,
    sc: &mut Scratch,
    lt: &LayerTensors,
    x_buf: *mut f32,
    tokens: &[u32],
    seq_len: usize,
) {
    let d = model.header.hidden_dim;
    let inter = model.header.intermediate_dim;
    let num_heads = model.header.num_heads;
    let head_dim = sc.head_dim;
    let eps = model.header.norm_eps;
    let pad_id = model.header.pad_token_id;
    let base = model.base_ptr;
    let attn_scale = 1.0 / sqrtf(head_dim as f32);

    matmul_weight(x_buf as *const f32, seq_len, lt.attn_wqkv, base, sc.qkv, sc.w_tmp);
    if lt.attn_bqkv.present {
        add_bias_rows_f32(sc.qkv, base.add(lt.attn_bqkv.data_offset) as *const f32, seq_len, 3 * d);
    }

    for t in 0..seq_len {
        let q_t = sc.qkv.add(t * 3 * d);
        let out_t = sc.attn_out.add(t * d);
        for h in 0..num_heads {
            let qh = core::slice::from_raw_parts(q_t.add(h * head_dim), head_dim);
            let mut max_s = -1.0e30f32;
            for j in 0..seq_len {
                let s_val = if tokens[j] == pad_id {
                    -1.0e9f32
                } else {
                    let kh = core::slice::from_raw_parts(sc.qkv.add(j * 3 * d + d + h * head_dim), head_dim);
                    dot_f32(qh, kh) * attn_scale
                };
                *sc.scores.add(j) = s_val;
                if s_val > max_s { max_s = s_val; }
            }
            let mut sum_exp = 0.0f32;
            for j in 0..seq_len {
                let e = expf(*sc.scores.add(j) - max_s);
                *sc.scores.add(j) = e;
                sum_exp += e;
            }
            let inv_sum = if sum_exp > 0.0 { 1.0 / sum_exp } else { 0.0 };
            let oh = core::slice::from_raw_parts_mut(out_t.add(h * head_dim), head_dim);
            for idx in 0..head_dim { oh[idx] = 0.0; }
            for j in 0..seq_len {
                let p = *sc.scores.add(j) * inv_sum;
                if p > 0.0 {
                    let vh = core::slice::from_raw_parts(sc.qkv.add(j * 3 * d + 2 * d + h * head_dim), head_dim);
                    axpy_f32(oh, vh, p);
                }
            }
        }
    }

    matmul_weight(sc.attn_out, seq_len, lt.attn_wo, base, sc.proj_out, sc.w_tmp);
    if lt.attn_bo.present {
        add_bias_rows_f32(sc.proj_out, base.add(lt.attn_bo.data_offset) as *const f32, seq_len, d);
    }
    axpy_f32(core::slice::from_raw_parts_mut(x_buf, seq_len * d), core::slice::from_raw_parts(sc.proj_out, seq_len * d), 1.0);

    let a_gamma = core::slice::from_raw_parts(base.add(lt.attn_norm.data_offset) as *const f32, d);
    let a_beta = core::slice::from_raw_parts(base.add(lt.attn_norm_b.data_offset) as *const f32, d);
    for t in 0..seq_len {
        layernorm_bias_f32(
            core::slice::from_raw_parts(x_buf.add(t * d), d),
            a_gamma,
            a_beta,
            eps,
            core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
        );
    }
    core::ptr::copy_nonoverlapping(sc.x_norm, x_buf, seq_len * d);

    matmul_weight(x_buf as *const f32, seq_len, lt.mlp_wi, base, sc.mlp_in, sc.w_tmp);
    if lt.mlp_bi.present {
        add_bias_rows_f32(sc.mlp_in, base.add(lt.mlp_bi.data_offset) as *const f32, seq_len, inter);
    }
    let total_ffn = seq_len * inter;
    for idx in 0..total_ffn {
        *sc.mlp_act.add(idx) = gelu(*sc.mlp_in.add(idx));
    }
    matmul_weight(sc.mlp_act, seq_len, lt.mlp_wo, base, sc.proj_out, sc.w_tmp);
    if lt.mlp_bo.present {
        add_bias_rows_f32(sc.proj_out, base.add(lt.mlp_bo.data_offset) as *const f32, seq_len, d);
    }
    axpy_f32(core::slice::from_raw_parts_mut(x_buf, seq_len * d), core::slice::from_raw_parts(sc.proj_out, seq_len * d), 1.0);

    let m_gamma = core::slice::from_raw_parts(base.add(lt.mlp_norm.data_offset) as *const f32, d);
    let m_beta = core::slice::from_raw_parts(base.add(lt.mlp_norm_b.data_offset) as *const f32, d);
    for t in 0..seq_len {
        layernorm_bias_f32(
            core::slice::from_raw_parts(x_buf.add(t * d), d),
            m_gamma,
            m_beta,
            eps,
            core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
        );
    }
    core::ptr::copy_nonoverlapping(sc.x_norm, x_buf, seq_len * d);
}

unsafe fn run_set_block(model: &ParsedFnc2, sc: &mut Scratch, s_buf: *mut f32, n_slots: usize) {
    let sl = &model.set_loop;
    let d = model.header.hidden_dim;
    let ffn_dim = sl.w1.rows;
    let num_heads = model.header.num_heads;
    let head_dim = sc.head_dim;
    let eps = 1.0e-5f32;
    let base = model.base_ptr;
    let attn_scale = 1.0 / sqrtf(head_dim as f32);

    let g1 = core::slice::from_raw_parts(base.add(sl.norm1_w.data_offset) as *const f32, d);
    let b1 = core::slice::from_raw_parts(base.add(sl.norm1_b.data_offset) as *const f32, d);
    for t in 0..n_slots {
        layernorm_bias_f32(
            core::slice::from_raw_parts(s_buf.add(t * d), d),
            g1, b1, eps,
            core::slice::from_raw_parts_mut(sc.set_norm.add(t * d), d),
        );
    }

    matmul_weight(sc.set_norm as *const f32, n_slots, sl.wqkv, base, sc.qkv, sc.w_tmp);
    if sl.bqkv.present {
        add_bias_rows_f32(sc.qkv, base.add(sl.bqkv.data_offset) as *const f32, n_slots, 3 * d);
    }

    for t in 0..n_slots {
        let q_t = sc.qkv.add(t * 3 * d);
        let out_t = sc.attn_out.add(t * d);
        for h in 0..num_heads {
            let qh = core::slice::from_raw_parts(q_t.add(h * head_dim), head_dim);
            let mut max_s = -1.0e30f32;
            for j in 0..n_slots {
                let kh = core::slice::from_raw_parts(sc.qkv.add(j * 3 * d + d + h * head_dim), head_dim);
                let s_val = dot_f32(qh, kh) * attn_scale;
                *sc.scores.add(j) = s_val;
                if s_val > max_s { max_s = s_val; }
            }
            let mut sum_exp = 0.0f32;
            for j in 0..n_slots {
                let e = expf(*sc.scores.add(j) - max_s);
                *sc.scores.add(j) = e;
                sum_exp += e;
            }
            let inv_sum = if sum_exp > 0.0 { 1.0 / sum_exp } else { 0.0 };
            let oh = core::slice::from_raw_parts_mut(out_t.add(h * head_dim), head_dim);
            for idx in 0..head_dim { oh[idx] = 0.0; }
            for j in 0..n_slots {
                let p = *sc.scores.add(j) * inv_sum;
                let vh = core::slice::from_raw_parts(sc.qkv.add(j * 3 * d + 2 * d + h * head_dim), head_dim);
                axpy_f32(oh, vh, p);
            }
        }
    }

    matmul_weight(sc.attn_out, n_slots, sl.wo, base, sc.proj_out, sc.w_tmp);
    if sl.bo.present {
        add_bias_rows_f32(sc.proj_out, base.add(sl.bo.data_offset) as *const f32, n_slots, d);
    }
    axpy_f32(core::slice::from_raw_parts_mut(s_buf, n_slots * d), core::slice::from_raw_parts(sc.proj_out, n_slots * d), 1.0);

    let g2 = core::slice::from_raw_parts(base.add(sl.norm2_w.data_offset) as *const f32, d);
    let b2 = core::slice::from_raw_parts(base.add(sl.norm2_b.data_offset) as *const f32, d);
    for t in 0..n_slots {
        layernorm_bias_f32(
            core::slice::from_raw_parts(s_buf.add(t * d), d),
            g2, b2, eps,
            core::slice::from_raw_parts_mut(sc.set_norm.add(t * d), d),
        );
    }
    matmul_weight(sc.set_norm as *const f32, n_slots, sl.w1, base, sc.mlp_in, sc.w_tmp);
    if sl.b1.present {
        add_bias_rows_f32(sc.mlp_in, base.add(sl.b1.data_offset) as *const f32, n_slots, ffn_dim);
    }
    for idx in 0..(n_slots * ffn_dim) {
        *sc.mlp_act.add(idx) = gelu(*sc.mlp_in.add(idx));
    }
    matmul_weight(sc.mlp_act, n_slots, sl.w2, base, sc.proj_out, sc.w_tmp);
    if sl.b2.present {
        add_bias_rows_f32(sc.proj_out, base.add(sl.b2.data_offset) as *const f32, n_slots, d);
    }
    axpy_f32(core::slice::from_raw_parts_mut(s_buf, n_slots * d), core::slice::from_raw_parts(sc.proj_out, n_slots * d), 1.0);
}

unsafe fn run_decide_bert(
    model: &ParsedFnc2,
    sc: &mut Scratch,
    tokens: &[u32],
    opt_pos: &[u32],
    loops_override: usize,
    halt_eps: f32,
    out: &mut [f32],
) -> Result<(), i32> {
    let seq_len = tokens.len();
    let num_opts = opt_pos.len();
    let d = model.header.hidden_dim;
    let eps = model.header.norm_eps;
    let base = model.base_ptr;

    let pos_base = base.add(model.pos_embeddings.data_offset) as *const f32;
    let tt_base = base.add(model.ttype_embeddings.data_offset) as *const f32;
    let seg1_start = opt_pos[0] as usize;

    for t in 0..seq_len {
        let tid = tokens[t] as usize;
        if tid >= model.header.vocab_size {
            return Err(-22);
        }
        let dst = sc.x_norm.add(t * d);
        load_tok_emb_row(model, tid, dst, d);
        let pos_p = pos_base.add(t * d);
        let tt_p = tt_base.add(if t < seg1_start { 0 } else { d });
        for j in 0..d {
            *dst.add(j) += *pos_p.add(j) + *tt_p.add(j);
        }
    }

    let emb_g = core::slice::from_raw_parts(base.add(model.tok_norm.data_offset) as *const f32, d);
    let emb_b = core::slice::from_raw_parts(base.add(model.tok_norm_b.data_offset) as *const f32, d);
    for t in 0..seq_len {
        layernorm_bias_f32(
            core::slice::from_raw_parts(sc.x_norm.add(t * d), d),
            emb_g, emb_b, eps,
            core::slice::from_raw_parts_mut(sc.x.add(t * d), d),
        );
    }

    for l in 0..model.header.num_unique_layers {
        run_bert_block(model, sc, &model.layers[l], sc.x, tokens, seq_len);
    }

    let n_slots = num_opts + 1;
    core::ptr::copy_nonoverlapping(sc.x, sc.set_s0, d);
    for m_idx in 0..num_opts {
        let st = opt_pos[m_idx] as usize;
        let en = if m_idx + 1 < num_opts {
            (opt_pos[m_idx + 1] as usize).max(st + 1).min(seq_len)
        } else {
            (seq_len.saturating_sub(1)).max(st + 1).min(seq_len)
        };
        let span_len = (en - st).max(1) as f32;
        let inv_span = 0.5 / span_len;
        let dst = sc.set_s0.add((m_idx + 1) * d);
        let marker = sc.x.add(st * d);
        for j in 0..d {
            *dst.add(j) = 0.5 * *marker.add(j);
        }
        for t in st..en {
            let ht = sc.x.add(t * d);
            for j in 0..d {
                *dst.add(j) += inv_span * *ht.add(j);
            }
        }
    }

    let mut fp_hist = [0.0f32; 8];
    let mut loops_run: usize = 0;
    let mut fp_last: f32 = 0.0;

    if (model.header.flags & FLAG_LOOPSET) != 0 {
        let role_p = base.add(model.set_loop.role_emb.data_offset) as *const f32;
        for j in 0..d {
            *sc.set_s0.add(j) += *role_p.add(j);
        }
        let opt_role = role_p.add(d);
        for m_idx in 0..num_opts {
            let slot_p = sc.set_s0.add((m_idx + 1) * d);
            for j in 0..d {
                *slot_p.add(j) += *opt_role.add(j);
            }
        }
        core::ptr::copy_nonoverlapping(sc.set_s0, sc.set_s, n_slots * d);

        let k_max = if loops_override > 0 { loops_override.min(16) } else { model.header.num_loops };
        let alpha = model.header.loop_alpha;
        let beta = model.header.loop_beta;

        for step in 0..k_max {
            let n_el = n_slots * d;
            for i in 0..n_el {
                let v = *sc.set_s.add(i) + beta * *sc.set_s0.add(i);
                *sc.set_in.add(i) = v;
                *sc.set_prop.add(i) = v;
            }
            run_set_block(model, sc, sc.set_prop, n_slots);

            let mut diff_sq = 0.0f32;
            let mut cur_sq = 0.0f32;
            for i in 0..n_el {
                let sd = alpha * (*sc.set_prop.add(i) - *sc.set_in.add(i));
                let nx = *sc.set_s.add(i) + sd;
                *sc.set_s.add(i) = nx;
                diff_sq += sd * sd;
                cur_sq += nx * nx;
            }
            let r_k = sqrtf(diff_sq + 1e-12) / (sqrtf(cur_sq + 1e-12) + 1e-6);
            if step < 8 { fp_hist[step] = r_k; }
            fp_last = r_k;
            loops_run = step + 1;
            if halt_eps > 0.0 && loops_run >= 2 && r_k < halt_eps {
                break;
            }
        }

        let fg = core::slice::from_raw_parts(base.add(model.set_loop.final_norm_w.data_offset) as *const f32, d);
        let fb = core::slice::from_raw_parts(base.add(model.set_loop.final_norm_b.data_offset) as *const f32, d);
        for t in 0..n_slots {
            layernorm_bias_f32(
                core::slice::from_raw_parts(sc.set_s.add(t * d), d),
                fg, fb, 1.0e-5f32,
                core::slice::from_raw_parts_mut(sc.set_norm.add(t * d), d),
            );
        }
    } else {
        core::ptr::copy_nonoverlapping(sc.set_s0, sc.set_norm, n_slots * d);
    }

    for i in 0..128 { out[i] = 0.0; }
    let s_cls = core::slice::from_raw_parts(sc.set_norm, d);
    let hh = sc.head_hidden;
    let head_h_slice = core::slice::from_raw_parts_mut(sc.head_h, hh);

    let nf = core::slice::from_raw_parts_mut(sc.none_feat, 3 * d);
    for j in 0..d {
        nf[j] = s_cls[j];
        nf[d + j] = 0.0;
        nf[2 * d + j] = -1.0e4f32;
    }
    let inv_m = 1.0 / (num_opts as f32);
    for m_idx in 0..num_opts {
        let so = core::slice::from_raw_parts(sc.set_norm.add((m_idx + 1) * d), d);
        for j in 0..d {
            nf[d + j] += so[j] * inv_m;
            if so[j] > nf[2 * d + j] { nf[2 * d + j] = so[j]; }
        }
    }
    matvec_head(nf, model.none_w1, model.none_b1, base, head_h_slice);
    for j in 0..hh { head_h_slice[j] = gelu(head_h_slice[j]); }
    let mut none_arr = [0.0f32; 1];
    matvec_head(head_h_slice, model.none_w2, model.none_b2, base, &mut none_arr);
    let raw_none_logit = none_arr[0];

    let mut raw_opt_logits = [-1.0e9f32; MAX_OPTS];
    for m_idx in 0..num_opts {
        let so = core::slice::from_raw_parts(sc.set_norm.add((m_idx + 1) * d), d);
        let pf = core::slice::from_raw_parts_mut(sc.pair_feat, 4 * d);
        for j in 0..d {
            pf[j] = so[j];
            pf[d + j] = s_cls[j];
            pf[2 * d + j] = so[j] * s_cls[j];
            pf[3 * d + j] = so[j] - s_cls[j];
        }
        matvec_head(pf, model.opt_w1, model.opt_b1, base, head_h_slice);
        for j in 0..hh { head_h_slice[j] = gelu(head_h_slice[j]); }
        let mut s_arr = [0.0f32; 1];
        matvec_head(head_h_slice, model.opt_w2, model.opt_b2, base, &mut s_arr);
        raw_opt_logits[m_idx] = s_arr[0];

        let mut nli_arr = [0.0f32; 3];
        matvec_head(head_h_slice, model.nli_w2, model.nli_b2, base, &mut nli_arr);
        out[28 + m_idx * 3] = nli_arr[0];
        out[28 + m_idx * 3 + 1] = nli_arr[1];
        out[28 + m_idx * 3 + 2] = nli_arr[2];
    }

    let inv_t = 1.0 / if model.header.cal_temperature > 1e-3 { model.header.cal_temperature } else { 1.0 };
    let adj_none = (raw_none_logit + model.header.cal_none_bias) * inv_t;
    let mut max_l = adj_none;
    for m_idx in 0..num_opts {
        let v = raw_opt_logits[m_idx] * inv_t;
        if v > max_l { max_l = v; }
    }
    let e_none = expf(adj_none - max_l);
    let mut sum_e = e_none;
    let mut e_opts = [0.0f32; MAX_OPTS];
    for m_idx in 0..num_opts {
        let e = expf(raw_opt_logits[m_idx] * inv_t - max_l);
        e_opts[m_idx] = e;
        sum_e += e;
    }
    let inv_sum = 1.0 / sum_e;

    let z_slice = core::slice::from_raw_parts_mut(sc.z_jepa, 64);
    matvec_head(s_cls, model.jepa_w, model.jepa_b, base, z_slice);

    out[0] = num_opts as f32;
    out[1] = loops_run as f32;
    out[2] = fp_last;
    out[3] = e_none * inv_sum;
    for m_idx in 0..num_opts {
        out[4 + m_idx] = e_opts[m_idx] * inv_sum;
        out[92 + m_idx] = raw_opt_logits[m_idx];
    }
    out[108] = raw_none_logit;
    for k in 0..8 { out[20 + k] = fp_hist[k]; }
    for j in 0..16 { out[76 + j] = z_slice[j]; }
    Ok(())
}

/// Runs the encoder backbone (BERT, ModernBERT/RoPE, or StaticEmb) and stores `[seq_len, D]` in `sc.x`.
pub unsafe fn run_backbone(
    model: &ParsedFnc2,
    sc: &mut Scratch,
    tokens: &[u32],
    ttype_opt: Option<&[u32]>,
) -> Result<(), i32> {
    let seq_len = tokens.len();
    if seq_len == 0 || seq_len > model.header.max_seq_len {
        return Err(-20);
    }
    if let Some(tt) = ttype_opt {
        if tt.len() != seq_len {
            return Err(-20);
        }
    }

    let d = model.header.hidden_dim;
    let eps = model.header.norm_eps;
    let base = model.base_ptr;
    let flags = model.header.flags;
    let is_static_emb = (flags & FLAG_STATIC_EMB) != 0;
    let is_bert = (flags & FLAG_BERT) != 0;

    if is_static_emb {
        for t in 0..seq_len {
            let tid = tokens[t] as usize;
            if tid >= model.header.vocab_size {
                return Err(-22);
            }
            load_tok_emb_row(model, tid, sc.x.add(t * d), d);
        }
        if model.tok_norm.present {
            let g = core::slice::from_raw_parts(base.add(model.tok_norm.data_offset) as *const f32, d);
            if model.tok_norm_b.present {
                let b = core::slice::from_raw_parts(base.add(model.tok_norm_b.data_offset) as *const f32, d);
                for t in 0..seq_len {
                    layernorm_bias_f32(
                        core::slice::from_raw_parts(sc.x.add(t * d), d),
                        g, b, eps,
                        core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
                    );
                }
            } else {
                for t in 0..seq_len {
                    layernorm_f32(
                        core::slice::from_raw_parts(sc.x.add(t * d), d),
                        g, eps,
                        core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
                    );
                }
            }
            core::ptr::copy_nonoverlapping(sc.x_norm, sc.x, seq_len * d);
        }
        if model.final_norm.present {
            let g = core::slice::from_raw_parts(base.add(model.final_norm.data_offset) as *const f32, d);
            if model.final_norm_b.present {
                let b = core::slice::from_raw_parts(base.add(model.final_norm_b.data_offset) as *const f32, d);
                for t in 0..seq_len {
                    layernorm_bias_f32(
                        core::slice::from_raw_parts(sc.x.add(t * d), d),
                        g, b, eps,
                        core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
                    );
                }
            } else {
                for t in 0..seq_len {
                    layernorm_f32(
                        core::slice::from_raw_parts(sc.x.add(t * d), d),
                        g, eps,
                        core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
                    );
                }
            }
            core::ptr::copy_nonoverlapping(sc.x_norm, sc.x, seq_len * d);
        }
        return Ok(());
    }

    if is_bert {
        let pos_base = base.add(model.pos_embeddings.data_offset) as *const f32;
        let tt_base = base.add(model.ttype_embeddings.data_offset) as *const f32;
        let tt_rows = model.ttype_embeddings.rows;

        for t in 0..seq_len {
            let tid = tokens[t] as usize;
            if tid >= model.header.vocab_size {
                return Err(-22);
            }
            let dst = sc.x_norm.add(t * d);
            load_tok_emb_row(model, tid, dst, d);
            let pos_p = pos_base.add(t * d);
            let tt_idx = match ttype_opt {
                Some(arr) => (arr[t] as usize).min(tt_rows - 1),
                None => 0,
            };
            let tt_p = tt_base.add(tt_idx * d);
            for j in 0..d {
                *dst.add(j) += *pos_p.add(j) + *tt_p.add(j);
            }
        }

        let emb_g = core::slice::from_raw_parts(base.add(model.tok_norm.data_offset) as *const f32, d);
        let emb_b = core::slice::from_raw_parts(base.add(model.tok_norm_b.data_offset) as *const f32, d);
        for t in 0..seq_len {
            layernorm_bias_f32(
                core::slice::from_raw_parts(sc.x_norm.add(t * d), d),
                emb_g, emb_b, eps,
                core::slice::from_raw_parts_mut(sc.x.add(t * d), d),
            );
        }

        for l in 0..model.header.num_unique_layers {
            run_bert_block(model, sc, &model.layers[l], sc.x, tokens, seq_len);
        }
        return Ok(());
    }

    // ModernBERT / RoPE backbone
    for t in 0..seq_len {
        let tid = tokens[t] as usize;
        if tid >= model.header.vocab_size {
            return Err(-22);
        }
        load_tok_emb_row(model, tid, sc.x_norm.add(t * d), d);
    }

    let tok_gamma = core::slice::from_raw_parts(base.add(model.tok_norm.data_offset) as *const f32, d);
    if model.tok_norm_b.present {
        let tok_beta = core::slice::from_raw_parts(base.add(model.tok_norm_b.data_offset) as *const f32, d);
        for t in 0..seq_len {
            layernorm_bias_f32(
                core::slice::from_raw_parts(sc.x_norm.add(t * d), d),
                tok_gamma, tok_beta, eps,
                core::slice::from_raw_parts_mut(sc.h0.add(t * d), d),
            );
        }
    } else {
        for t in 0..seq_len {
            layernorm_f32(
                core::slice::from_raw_parts(sc.x_norm.add(t * d), d),
                tok_gamma, eps,
                core::slice::from_raw_parts_mut(sc.h0.add(t * d), d),
            );
        }
    }
    core::ptr::copy_nonoverlapping(sc.h0, sc.x, seq_len * d);

    if (flags & FLAG_LOOPED) == 0 {
        for l in 0..model.header.num_unique_layers {
            run_modernbert_block(model, sc, &model.layers[l], l, sc.x, tokens, seq_len);
        }
    } else {
        let k_max = model.header.num_loops;
        let alpha = model.header.loop_alpha;
        let beta = model.header.loop_beta;
        let n_el = seq_len * d;
        for _step in 0..k_max {
            for i in 0..n_el {
                let v = *sc.x.add(i) + beta * *sc.h0.add(i);
                *sc.x_in.add(i) = v;
                *sc.x_prop.add(i) = v;
            }
            for l in 0..model.header.num_unique_layers {
                run_modernbert_block(model, sc, &model.layers[l], l, sc.x_prop, tokens, seq_len);
            }
            for i in 0..n_el {
                let sd = alpha * (*sc.x_prop.add(i) - *sc.x_in.add(i));
                *sc.x.add(i) += sd;
            }
        }
    }

    let fin_gamma = core::slice::from_raw_parts(base.add(model.final_norm.data_offset) as *const f32, d);
    if model.final_norm_b.present {
        let fin_beta = core::slice::from_raw_parts(base.add(model.final_norm_b.data_offset) as *const f32, d);
        for t in 0..seq_len {
            layernorm_bias_f32(
                core::slice::from_raw_parts(sc.x.add(t * d), d),
                fin_gamma, fin_beta, eps,
                core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
            );
        }
    } else {
        for t in 0..seq_len {
            layernorm_f32(
                core::slice::from_raw_parts(sc.x.add(t * d), d),
                fin_gamma, eps,
                core::slice::from_raw_parts_mut(sc.x_norm.add(t * d), d),
            );
        }
    }
    core::ptr::copy_nonoverlapping(sc.x_norm, sc.x, seq_len * d);
    Ok(())
}

pub unsafe fn run_forward_tokens(
    model: &ParsedFnc2,
    sc: &mut Scratch,
    tokens: &[u32],
    ttype_opt: Option<&[u32]>,
    out_h: &mut [f32],
) -> Result<usize, i32> {
    let seq_len = tokens.len();
    let d = model.header.hidden_dim;
    if out_h.len() < seq_len * d {
        return Err(-25);
    }
    run_backbone(model, sc, tokens, ttype_opt)?;
    core::ptr::copy_nonoverlapping(sc.x, out_h.as_mut_ptr(), seq_len * d);
    Ok(seq_len)
}

pub unsafe fn run_embed(
    model: &ParsedFnc2,
    sc: &mut Scratch,
    tokens: &[u32],
    pooling_mode: u32,
    out: &mut [f32],
) -> Result<(), i32> {
    if pooling_mode > 1 {
        return Err(-24);
    }
    run_backbone(model, sc, tokens, None)?;
    let seq_len = tokens.len();
    let d = model.header.hidden_dim;

    if pooling_mode == 1 {
        core::ptr::copy_nonoverlapping(sc.x, out.as_mut_ptr(), d);
    } else {
        for j in 0..d {
            out[j] = 0.0;
        }
        let pad_id = model.header.pad_token_id;
        let mut valid_count = 0usize;
        for t in 0..seq_len {
            if tokens[t] != pad_id {
                let ht = sc.x.add(t * d);
                for j in 0..d {
                    out[j] += *ht.add(j);
                }
                valid_count += 1;
            }
        }
        if valid_count > 0 {
            let inv_cnt = 1.0 / (valid_count as f32);
            for j in 0..d {
                out[j] *= inv_cnt;
            }
        }
    }

    let mut sum_sq = 0.0f32;
    for j in 0..d {
        sum_sq += out[j] * out[j];
    }
    let norm = sqrtf(if sum_sq > 1.0e-24 { sum_sq } else { 1.0e-24 });
    let inv = 1.0 / norm;
    for j in 0..d {
        out[j] *= inv;
    }
    Ok(())
}

pub unsafe fn run_extract_spans(
    model: &ParsedFnc2,
    sc: &mut Scratch,
    tokens: &[u32],
    ttype_opt: Option<&[u32]>,
    fld_pos: &[u32],
    text_start: usize,
    text_end: usize,
    max_width: usize,
    top_k: usize,
    max_cands: usize,
    out: &mut [f32],
    cartridge: Option<&ParsedPltcV2>,
) -> Result<usize, i32> {
    if (model.header.flags & FLAG_SPAN_HEAD) == 0 {
        return Err(-12);
    }
    let seq_len = tokens.len();
    let num_flds = fld_pos.len();
    if seq_len == 0 || seq_len > model.header.max_seq_len {
        return Err(-20);
    }
    if num_flds == 0 || num_flds > MAX_SPAN_FLDS {
        return Err(-21);
    }
    for &p in fld_pos {
        if (p as usize) >= seq_len {
            return Err(-23);
        }
    }
    if text_start > text_end || text_end > seq_len || max_width == 0 || top_k == 0 || max_cands == 0 {
        return Err(-24);
    }

    run_backbone(model, sc, tokens, ttype_opt)?;

    let d = model.header.hidden_dim;
    let h = model.header.head_hidden;
    let base = model.base_ptr;
    let sh = &model.span_head;

    if text_start == text_end {
        if out.len() < 2 {
            return Err(-25);
        }
        out[0] = 0.0;
        out[1] = num_flds as f32;
        return Ok(2);
    }

    // 0. Optional v2 cartridge low-rank token residual adapter: sc.x[t] += tok_up @ (tok_down @ sc.x[t])
    if let Some(cart) = cartridge {
        if (cart.header.flags & PLTC_FLAG_TOK_ADAPTER) != 0 && cart.header.rank_r > 0 {
            let r = cart.header.rank_r;
            let mut z_tok = [0.0f32; MAX_PLTC_RANK];
            for t in 0..seq_len {
                for k in 0..r {
                    z_tok[k] = 0.0;
                }
                let x_in = core::slice::from_raw_parts(sc.x.add(t * d), d);
                matvec_weight_accum(x_in, cart.tok_down, cart.base_ptr, &mut z_tok[..r]);
                let x_out = core::slice::from_raw_parts_mut(sc.x.add(t * d), d);
                matvec_weight_accum(&z_tok[..r], cart.tok_up, cart.base_ptr, x_out);
            }
        }
    }

    // 1. Compute start_logit[t] and end_logit[t] for t in text_start..text_end
    let w_start = core::slice::from_raw_parts(base.add(sh.start_w.data_offset) as *const f32, d);
    let b_start = *(base.add(sh.start_b.data_offset) as *const f32);
    let w_end = core::slice::from_raw_parts(base.add(sh.end_w.data_offset) as *const f32, d);
    let b_end = *(base.add(sh.end_b.data_offset) as *const f32);

    let has_bnd_delta = cartridge
        .map(|c| (c.header.flags & PLTC_FLAG_BOUNDARY_DELTA) != 0)
        .unwrap_or(false);

    if let (Some(cart), true) = (cartridge, has_bnd_delta) {
        let dw_s = core::slice::from_raw_parts(cart.base_ptr.add(cart.start_delta_w.data_offset) as *const f32, d);
        let db_s = *(cart.base_ptr.add(cart.start_delta_b.data_offset) as *const f32);
        let dw_e = core::slice::from_raw_parts(cart.base_ptr.add(cart.end_delta_w.data_offset) as *const f32, d);
        let db_e = *(cart.base_ptr.add(cart.end_delta_b.data_offset) as *const f32);
        for t in text_start..text_end {
            let ht = core::slice::from_raw_parts(sc.x.add(t * d), d);
            *sc.span_start_logits.add(t) = dot_f32(w_start, ht) + b_start + dot_f32(dw_s, ht) + db_s;
            *sc.span_end_logits.add(t) = dot_f32(w_end, ht) + b_end + dot_f32(dw_e, ht) + db_e;
        }
    } else {
        for t in text_start..text_end {
            let ht = core::slice::from_raw_parts(sc.x.add(t * d), d);
            *sc.span_start_logits.add(t) = dot_f32(w_start, ht) + b_start;
            *sc.span_end_logits.add(t) = dot_f32(w_end, ht) + b_end;
        }
    }

    // 2. Select top_k start indices and top_k end indices (tie-broken by smaller index)
    let n_text = text_end - text_start;
    let k_s = top_k.min(n_text);
    let k_e = top_k.min(n_text);

    for idx in 0..n_text {
        *sc.span_top_starts.add(idx) = (text_start + idx) as u16;
        *sc.span_top_ends.add(idx) = (text_start + idx) as u16;
    }
    // Partial selection sort for top k_s starts
    for pos in 0..k_s {
        let mut best_pos = pos;
        let mut best_idx = *sc.span_top_starts.add(pos) as usize;
        let mut best_val = *sc.span_start_logits.add(best_idx);
        for scan in (pos + 1)..n_text {
            let cur_idx = *sc.span_top_starts.add(scan) as usize;
            let cur_val = *sc.span_start_logits.add(cur_idx);
            if cur_val > best_val || (cur_val == best_val && cur_idx < best_idx) {
                best_pos = scan;
                best_idx = cur_idx;
                best_val = cur_val;
            }
        }
        if best_pos != pos {
            let tmp = *sc.span_top_starts.add(pos);
            *sc.span_top_starts.add(pos) = *sc.span_top_starts.add(best_pos);
            *sc.span_top_starts.add(best_pos) = tmp;
        }
    }
    // Partial selection sort for top k_e ends
    for pos in 0..k_e {
        let mut best_pos = pos;
        let mut best_idx = *sc.span_top_ends.add(pos) as usize;
        let mut best_val = *sc.span_end_logits.add(best_idx);
        for scan in (pos + 1)..n_text {
            let cur_idx = *sc.span_top_ends.add(scan) as usize;
            let cur_val = *sc.span_end_logits.add(cur_idx);
            if cur_val > best_val || (cur_val == best_val && cur_idx < best_idx) {
                best_pos = scan;
                best_idx = cur_idx;
                best_val = cur_val;
            }
        }
        if best_pos != pos {
            let tmp = *sc.span_top_ends.add(pos);
            *sc.span_top_ends.add(pos) = *sc.span_top_ends.add(best_pos);
            *sc.span_top_ends.add(best_pos) = tmp;
        }
    }

    // 3. Enumerate valid pairs (i, j) and keep top eff_max_cands sorted by (score desc, i asc, j asc)
    let eff_max = max_cands.min(MAX_SPAN_CANDS);
    let mut num_cands = 0usize;

    for si in 0..k_s {
        let i = *sc.span_top_starts.add(si);
        let sl = *sc.span_start_logits.add(i as usize);
        for ei in 0..k_e {
            let j = *sc.span_top_ends.add(ei);
            if i > j || (j as usize - i as usize) >= max_width {
                continue;
            }
            let score = sl + *sc.span_end_logits.add(j as usize);

            // Find insertion index in sorted array [0..num_cands]
            let mut ins = num_cands;
            while ins > 0 {
                let prev_s = *sc.span_cand_score.add(ins - 1);
                let prev_i = *sc.span_cand_i.add(ins - 1);
                let prev_j = *sc.span_cand_j.add(ins - 1);
                let better = score > prev_s
                    || (score == prev_s && (i < prev_i || (i == prev_i && j < prev_j)));
                if !better {
                    break;
                }
                ins -= 1;
            }
            if ins < eff_max {
                let end_shift = if num_cands < eff_max { num_cands } else { eff_max - 1 };
                let mut m = end_shift;
                while m > ins {
                    *sc.span_cand_score.add(m) = *sc.span_cand_score.add(m - 1);
                    *sc.span_cand_i.add(m) = *sc.span_cand_i.add(m - 1);
                    *sc.span_cand_j.add(m) = *sc.span_cand_j.add(m - 1);
                    m -= 1;
                }
                *sc.span_cand_score.add(ins) = score;
                *sc.span_cand_i.add(ins) = i;
                *sc.span_cand_j.add(ins) = j;
                if num_cands < eff_max {
                    num_cands += 1;
                }
            }
        }
    }

    let is_span_v2 = (model.header.flags & FLAG_SPAN_V2) != 0;
    let stride = 8 + num_flds;
    let needed_f32 = 2 + num_cands * stride + num_cands * num_cands + if is_span_v2 { num_flds } else { 0 };
    if out.len() < needed_f32 {
        return Err(-25);
    }

    out[0] = num_cands as f32;
    out[1] = num_flds as f32;
    if num_cands > 0 {
        // 4. Project schema field representations (or load specialized Q_f bank from v2 cartridge)
        let use_q_bank = cartridge
            .map(|c| (c.header.flags & PLTC_FLAG_FIELD_BANK) != 0 && c.header.num_fields == num_flds)
            .unwrap_or(false);
        if let (Some(cart), true) = (cartridge, use_q_bank) {
            for f in 0..num_flds {
                let qf_ptr = sc.span_q.add(f * h);
                dequant_row_into(cart.q_f, cart.base_ptr, f, qf_ptr);
            }
        } else {
            for f in 0..num_flds {
                let fp = fld_pos[f] as usize;
                let hf = core::slice::from_raw_parts(sc.x.add(fp * d), d);
                let qf = core::slice::from_raw_parts_mut(sc.span_q.add(f * h), h);
                matvec_head(hf, sh.fld_w, sh.fld_b, base, qf);
            }
        }

        let inv_sqrt_h = 1.0 / sqrtf(h as f32);
        let cal_none_bias = match cartridge {
            Some(cart) => cart.header.cal_none_bias,
            None => model.header.cal_none_bias,
        };
        let fld_bias_ptr: Option<*const f32> = cartridge.and_then(|cart| {
            if cart.field_none_bias.present && cart.header.num_fields == num_flds {
                Some(unsafe { cart.base_ptr.add(cart.field_none_bias.data_offset) as *const f32 })
            } else {
                None
            }
        });
        let feat_slice = core::slice::from_raw_parts_mut(sc.span_feat, 3 * d);
        let h1_slice = core::slice::from_raw_parts_mut(sc.span_h1, h);
        let has_span_adapter = cartridge
            .map(|c| (c.header.flags & PLTC_FLAG_SPAN_ADAPTER) != 0 && c.header.rank_r > 0)
            .unwrap_or(false);
        let has_scope_delta = cartridge
            .map(|c| (c.header.flags & PLTC_FLAG_SCOPE_DELTA) != 0)
            .unwrap_or(false);

        // 5. Score each kept candidate (i, j)
        for c in 0..num_cands {
            let i = *sc.span_cand_i.add(c) as usize;
            let j = *sc.span_cand_j.add(c) as usize;
            let hi = sc.x.add(i * d);
            let hj = sc.x.add(j * d);
            for k in 0..d {
                feat_slice[k] = *hi.add(k);
                feat_slice[d + k] = *hj.add(k);
                feat_slice[2 * d + k] = 0.0;
            }
            let inv_len = 1.0 / ((j - i + 1) as f32);
            for t in i..=j {
                let ht = sc.x.add(t * d);
                for k in 0..d {
                    feat_slice[2 * d + k] += *ht.add(k) * inv_len;
                }
            }

            matvec_head(feat_slice, sh.ffn_w1, sh.ffn_b1, base, h1_slice);
            for k in 0..h {
                h1_slice[k] = gelu(h1_slice[k]);
            }

            let z_c = core::slice::from_raw_parts_mut(sc.span_z.add(c * h), h);
            matvec_head(h1_slice, sh.ffn_w2, sh.ffn_b2, base, z_c);

            if let (Some(cart), true) = (cartridge, has_span_adapter) {
                let r = cart.header.rank_r;
                let mut z_sp = [0.0f32; MAX_PLTC_RANK];
                matvec_weight_accum(feat_slice, cart.span_a, cart.base_ptr, &mut z_sp[..r]);
                matvec_weight_accum(&z_sp[..r], cart.span_b, cart.base_ptr, z_c);
            }

            let mut scope_logits = [0.0f32; 4];
            matvec_head(z_c, sh.scope_w, sh.scope_b, base, &mut scope_logits);
            if let (Some(cart), true) = (cartridge, has_scope_delta) {
                matvec_weight_accum(z_c, cart.scope_delta_w, cart.base_ptr, &mut scope_logits);
                let sb = core::slice::from_raw_parts(
                    cart.base_ptr.add(cart.scope_delta_b.data_offset) as *const f32,
                    4,
                );
                for k in 0..4 {
                    scope_logits[k] += sb[k];
                }
            }

            let row_base = 2 + c * stride;
            out[row_base] = i as f32;
            out[row_base + 1] = j as f32;
            out[row_base + 2] = *sc.span_start_logits.add(i);
            out[row_base + 3] = *sc.span_end_logits.add(j);
            out[row_base + 4] = scope_logits[0];
            out[row_base + 5] = scope_logits[1];
            out[row_base + 6] = scope_logits[2];
            out[row_base + 7] = scope_logits[3];

            for f in 0..num_flds {
                let qf = core::slice::from_raw_parts(sc.span_q.add(f * h), h);
                let f_bias = match fld_bias_ptr {
                    Some(p) => *p.add(f),
                    None => 0.0,
                };
                out[row_base + 8 + f] = dot_f32(z_c, qf) * inv_sqrt_h + cal_none_bias + f_bias;
            }
        }

        // 6. Pairwise array-record grouping affinity: pair_logit[a, b] = z_a^T W_pair z_b + b_pair (+ low-rank adapter)
        let pair_base = 2 + num_cands * stride;
        let w_pair_ptr = base.add(sh.pair_w.data_offset) as *const f32;
        let b_pair = *(base.add(sh.pair_b.data_offset) as *const f32);
        let tmp = core::slice::from_raw_parts_mut(sc.span_pair_tmp, h);

        let has_pair_adapter = cartridge
            .map(|c| (c.header.flags & PLTC_FLAG_PAIR_ADAPTER) != 0 && c.header.pair_rank > 0)
            .unwrap_or(false);

        if let (Some(cart), true) = (cartridge, has_pair_adapter) {
            let pr = cart.header.pair_rank;
            for c in 0..num_cands {
                let zc = core::slice::from_raw_parts(sc.span_z.add(c * h), h);
                let pa = core::slice::from_raw_parts_mut(sc.span_pair_a.add(c * pr), pr);
                let pb = core::slice::from_raw_parts_mut(sc.span_pair_b.add(c * pr), pr);
                for k in 0..pr {
                    pa[k] = 0.0;
                    pb[k] = 0.0;
                }
                matvec_weight_accum(zc, cart.pair_a, cart.base_ptr, pa);
                matvec_weight_accum(zc, cart.pair_b, cart.base_ptr, pb);
            }
            let db_pair = if cart.pair_delta_b.present {
                *(cart.base_ptr.add(cart.pair_delta_b.data_offset) as *const f32)
            } else {
                0.0
            };
            for b in 0..num_cands {
                let zb = core::slice::from_raw_parts(sc.span_z.add(b * h), h);
                for r in 0..h {
                    let wr = core::slice::from_raw_parts(w_pair_ptr.add(r * h), h);
                    tmp[r] = dot_f32(wr, zb);
                }
                let pb = core::slice::from_raw_parts(sc.span_pair_b.add(b * pr), pr);
                for a in 0..num_cands {
                    let za = core::slice::from_raw_parts(sc.span_z.add(a * h), h);
                    let pa = core::slice::from_raw_parts(sc.span_pair_a.add(a * pr), pr);
                    out[pair_base + a * num_cands + b] =
                        dot_f32(za, tmp) + b_pair + dot_f32(pa, pb) + db_pair;
                }
            }
        } else {
            for b in 0..num_cands {
                let zb = core::slice::from_raw_parts(sc.span_z.add(b * h), h);
                for r in 0..h {
                    let wr = core::slice::from_raw_parts(w_pair_ptr.add(r * h), h);
                    tmp[r] = dot_f32(wr, zb);
                }
                for a in 0..num_cands {
                    let za = core::slice::from_raw_parts(sc.span_z.add(a * h), h);
                    out[pair_base + a * num_cands + b] = dot_f32(za, tmp) + b_pair;
                }
            }
        }
    }

    if is_span_v2 {
        let pres_base = 2 + num_cands * stride + num_cands * num_cands;
        let p_feat = core::slice::from_raw_parts_mut(sc.span_pres_feat, 2 * d);
        let p_h = core::slice::from_raw_parts_mut(sc.span_pres_h, h);
        let h_cls = sc.x;
        let has_pres_adapter = cartridge
            .map(|c| (c.header.flags & PLTC_FLAG_PRESENCE_ADAPTER) != 0 && c.header.pres_rank > 0)
            .unwrap_or(false);
        let pres_fb_ptr: Option<*const f32> = cartridge.and_then(|cart| {
            if cart.pres_field_bias.present && cart.header.num_fields == num_flds {
                Some(unsafe { cart.base_ptr.add(cart.pres_field_bias.data_offset) as *const f32 })
            } else {
                None
            }
        });

        for f in 0..num_flds {
            let fp = fld_pos[f] as usize;
            let hf = sc.x.add(fp * d);
            for k in 0..d {
                p_feat[k] = *hf.add(k);
                p_feat[d + k] = *h_cls.add(k);
            }
            matvec_head(p_feat, sh.presence_w1, sh.presence_b1, base, p_h);
            for k in 0..h {
                p_h[k] = gelu(p_h[k]);
            }
            let mut p_out = [0.0f32; 1];
            matvec_head(p_h, sh.presence_w2, sh.presence_b2, base, &mut p_out);
            if let (Some(cart), true) = (cartridge, has_pres_adapter) {
                let pr = cart.header.pres_rank;
                let mut z_pr = [0.0f32; MAX_PLTC_RANK];
                matvec_weight_accum(p_feat, cart.pres_a, cart.base_ptr, &mut z_pr[..pr]);
                let pb = core::slice::from_raw_parts(
                    cart.base_ptr.add(cart.pres_b.data_offset) as *const f32,
                    pr,
                );
                p_out[0] += dot_f32(&z_pr[..pr], pb);
            }
            if let Some(pfb) = pres_fb_ptr {
                p_out[0] += *pfb.add(f);
            }
            out[pres_base + f] = p_out[0];
        }
    }

    Ok(needed_f32)
}

pub unsafe fn run_decide(
    model: &ParsedFnc2,
    sc: &mut Scratch,
    tokens: &[u32],
    opt_pos: &[u32],
    loops_override: usize,
    halt_eps: f32,
    out: &mut [f32],
) -> Result<(), i32> {
    if (model.header.flags & (FLAG_EMBED_ONLY | FLAG_SPAN_HEAD | FLAG_STATIC_EMB)) != 0 {
        return Err(-12);
    }
    let seq_len = tokens.len();
    let num_opts = opt_pos.len();
    if seq_len == 0 || seq_len > model.header.max_seq_len {
        return Err(-20);
    }
    if num_opts == 0 || num_opts > MAX_OPTS {
        return Err(-21);
    }
    for &p in opt_pos {
        if (p as usize) >= seq_len {
            return Err(-23);
        }
    }

    if (model.header.flags & FLAG_BERT) != 0 {
        return run_decide_bert(model, sc, tokens, opt_pos, loops_override, halt_eps, out);
    }

    let d = model.header.hidden_dim;
    let eps = model.header.norm_eps;
    let base = model.base_ptr;

    for t in 0..seq_len {
        let tid = tokens[t] as usize;
        if tid >= model.header.vocab_size { return Err(-22); }
        load_tok_emb_row(model, tid, sc.x_norm.add(t * d), d);
    }
    let tok_gamma = core::slice::from_raw_parts(base.add(model.tok_norm.data_offset) as *const f32, d);
    for t in 0..seq_len {
        layernorm_f32(
            core::slice::from_raw_parts(sc.x_norm.add(t * d), d),
            tok_gamma,
            eps,
            core::slice::from_raw_parts_mut(sc.h0.add(t * d), d),
        );
    }
    core::ptr::copy_nonoverlapping(sc.h0, sc.x, seq_len * d);

    let mut fp_hist = [0.0f32; 8];
    let mut loops_run: usize = 1;
    let mut fp_last: f32 = 0.0;

    if (model.header.flags & FLAG_LOOPED) == 0 {
        let nl = model.header.num_unique_layers;
        for l in 0..nl {
            if l == nl - 1 { core::ptr::copy_nonoverlapping(sc.x, sc.x_in, seq_len * d); }
            run_modernbert_block(model, sc, &model.layers[l], l, sc.x, tokens, seq_len);
        }
        let mut diff_sq = 0.0f32;
        let mut cur_sq = 0.0f32;
        for j in 0..d {
            let df = *sc.x.add(j) - *sc.x_in.add(j);
            let cv = *sc.x.add(j);
            diff_sq += df * df;
            cur_sq += cv * cv;
        }
        fp_last = sqrtf(diff_sq + 1e-12) / (sqrtf(cur_sq + 1e-12) + 1e-6);
        fp_hist[0] = fp_last;
    } else {
        let k_max = if loops_override > 0 { loops_override.min(16) } else { model.header.num_loops };
        let alpha = model.header.loop_alpha;
        let beta = model.header.loop_beta;
        let pad_id = model.header.pad_token_id;
        loops_run = 0;

        for step in 0..k_max {
            let n_el = seq_len * d;
            for i in 0..n_el {
                let v = *sc.x.add(i) + beta * *sc.h0.add(i);
                *sc.x_in.add(i) = v;
                *sc.x_prop.add(i) = v;
            }
            for l in 0..model.header.num_unique_layers {
                run_modernbert_block(model, sc, &model.layers[l], l, sc.x_prop, tokens, seq_len);
            }
            let mut diff_sq = 0.0f32;
            let mut cur_sq = 0.0f32;
            for t in 0..seq_len {
                let valid = tokens[t] != pad_id;
                let off = t * d;
                for j in 0..d {
                    let sd = alpha * (*sc.x_prop.add(off + j) - *sc.x_in.add(off + j));
                    let nx = *sc.x.add(off + j) + sd;
                    *sc.x.add(off + j) = nx;
                    if valid { diff_sq += sd * sd; cur_sq += nx * nx; }
                }
            }
            let r_k = sqrtf(diff_sq + 1e-12) / (sqrtf(cur_sq + 1e-12) + 1e-6);
            if step < 8 { fp_hist[step] = r_k; }
            fp_last = r_k;
            loops_run = step + 1;
            if halt_eps > 0.0 && loops_run >= 2 && r_k < halt_eps { break; }
        }
    }

    let fin_gamma = core::slice::from_raw_parts(base.add(model.final_norm.data_offset) as *const f32, d);
    layernorm_f32(core::slice::from_raw_parts(sc.x, d), fin_gamma, eps, core::slice::from_raw_parts_mut(sc.x_norm, d));
    let h_cls = core::slice::from_raw_parts(sc.x_norm, d);
    for i in 0..128 { out[i] = 0.0; }
    let hh = sc.head_hidden;
    let head_h_slice = core::slice::from_raw_parts_mut(sc.head_h, hh);

    matvec_head(h_cls, model.none_w1, model.none_b1, base, head_h_slice);
    for j in 0..hh { head_h_slice[j] = gelu(head_h_slice[j]); }
    let mut none_arr = [0.0f32; 1];
    matvec_head(head_h_slice, model.none_w2, model.none_b2, base, &mut none_arr);
    let raw_none_logit = none_arr[0];

    let mut raw_opt_logits = [-1.0e9f32; MAX_OPTS];
    for m_idx in 0..num_opts {
        let p = opt_pos[m_idx] as usize;
        let h_opt_ptr = if p == 0 {
            sc.x_norm as *const f32
        } else {
            let dst = sc.x_norm.add(p * d);
            layernorm_f32(core::slice::from_raw_parts(sc.x.add(p * d), d), fin_gamma, eps, core::slice::from_raw_parts_mut(dst, d));
            dst as *const f32
        };
        let h_opt = core::slice::from_raw_parts(h_opt_ptr, d);
        let pf = core::slice::from_raw_parts_mut(sc.pair_feat, 4 * d);
        for j in 0..d {
            pf[j] = h_opt[j];
            pf[d + j] = h_cls[j];
            pf[2 * d + j] = h_opt[j] * h_cls[j];
            pf[3 * d + j] = h_opt[j] - h_cls[j];
        }
        matvec_head(pf, model.opt_w1, model.opt_b1, base, head_h_slice);
        for j in 0..hh { head_h_slice[j] = gelu(head_h_slice[j]); }
        let mut s_arr = [0.0f32; 1];
        matvec_head(head_h_slice, model.opt_w2, model.opt_b2, base, &mut s_arr);
        raw_opt_logits[m_idx] = s_arr[0];

        let mut nli_arr = [0.0f32; 3];
        matvec_head(head_h_slice, model.nli_w2, model.nli_b2, base, &mut nli_arr);
        out[28 + m_idx * 3] = nli_arr[0];
        out[28 + m_idx * 3 + 1] = nli_arr[1];
        out[28 + m_idx * 3 + 2] = nli_arr[2];
    }

    let inv_t = 1.0 / if model.header.cal_temperature > 1e-3 { model.header.cal_temperature } else { 1.0 };
    let adj_none = (raw_none_logit + model.header.cal_none_bias) * inv_t;
    let mut max_l = adj_none;
    for m_idx in 0..num_opts {
        let v = raw_opt_logits[m_idx] * inv_t;
        if v > max_l { max_l = v; }
    }
    let e_none = expf(adj_none - max_l);
    let mut sum_e = e_none;
    let mut e_opts = [0.0f32; MAX_OPTS];
    for m_idx in 0..num_opts {
        let e = expf(raw_opt_logits[m_idx] * inv_t - max_l);
        e_opts[m_idx] = e;
        sum_e += e;
    }
    let inv_sum = 1.0 / sum_e;

    let z_slice = core::slice::from_raw_parts_mut(sc.z_jepa, 64);
    matvec_head(h_cls, model.jepa_w, model.jepa_b, base, z_slice);

    out[0] = num_opts as f32;
    out[1] = loops_run as f32;
    out[2] = fp_last;
    out[3] = e_none * inv_sum;
    for m_idx in 0..num_opts {
        out[4 + m_idx] = e_opts[m_idx] * inv_sum;
        out[92 + m_idx] = raw_opt_logits[m_idx];
    }
    out[108] = raw_none_logit;
    for k in 0..8 { out[20 + k] = fp_hist[k]; }
    for j in 0..16 { out[76 + j] = z_slice[j]; }
    Ok(())
}
