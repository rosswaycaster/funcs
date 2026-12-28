#![allow(dead_code)]

use crate::math::crc32_ieee;

pub const MAGIC: [u8; 4] = *b"FNC2";
pub const VERSION: u32 = 2;

pub const FLAG_LOOPED: u32 = 0x01;
pub const FLAG_GOLDEN: u32 = 0x02;
pub const FLAG_VOCAB_16K: u32 = 0x04;
pub const FLAG_BERT: u32 = 0x08;
pub const FLAG_LOOPSET: u32 = 0x10;
pub const FLAG_EMBED_ONLY: u32 = 0x20;
pub const FLAG_SPAN_HEAD: u32 = 0x40;
pub const FLAG_STATIC_EMB: u32 = 0x80;
pub const FLAG_SPAN_V2: u32 = 0x100;

pub const DTYPE_INT4_G64_F16: u16 = 1;
pub const DTYPE_INT8_ROW_F32: u16 = 2;
pub const DTYPE_F32: u16 = 3;

pub const MAX_LAYERS: usize = 24;
pub const MAX_OPTS: usize = 16;

// Backbone shared tags
pub const TAG_TOK_EMBEDDINGS: u16 = 1;
pub const TAG_TOK_NORM: u16 = 2;
pub const TAG_FINAL_NORM: u16 = 3;
pub const TAG_POS_EMB: u16 = 4;
pub const TAG_TTYPE_EMB: u16 = 5;
pub const TAG_TOK_NORM_B: u16 = 6;
pub const TAG_FINAL_NORM_B: u16 = 7;

// Per-layer tags
pub const TAG_ATTN_NORM: u16 = 10;
pub const TAG_ATTN_WQKV: u16 = 11;
pub const TAG_ATTN_WO: u16 = 12;
pub const TAG_MLP_NORM: u16 = 13;
pub const TAG_MLP_WI: u16 = 14;
pub const TAG_MLP_WO: u16 = 15;
pub const TAG_ATTN_NORM_B: u16 = 16;
pub const TAG_ATTN_BQKV: u16 = 17;
pub const TAG_ATTN_BO: u16 = 18;
pub const TAG_MLP_NORM_B: u16 = 19;
pub const TAG_MLP_BI: u16 = 32;
pub const TAG_MLP_BO: u16 = 33;

// Decision head tags
pub const TAG_OPT_W1: u16 = 20;
pub const TAG_OPT_B1: u16 = 21;
pub const TAG_OPT_W2: u16 = 22;
pub const TAG_OPT_B2: u16 = 23;
pub const TAG_NONE_W1: u16 = 24;
pub const TAG_NONE_B1: u16 = 25;
pub const TAG_NONE_W2: u16 = 26;
pub const TAG_NONE_B2: u16 = 27;
pub const TAG_NLI_W2: u16 = 28;
pub const TAG_NLI_B2: u16 = 29;
pub const TAG_JEPA_W: u16 = 30;
pub const TAG_JEPA_B: u16 = 31;

// Weight-Tied Looped Set-JEPA Reasoning Core tags
pub const TAG_SET_ROLE_EMB: u16 = 40;
pub const TAG_SET_NORM1_W: u16 = 41;
pub const TAG_SET_NORM1_B: u16 = 42;
pub const TAG_SET_WQKV: u16 = 43;
pub const TAG_SET_BQKV: u16 = 44;
pub const TAG_SET_WO: u16 = 45;
pub const TAG_SET_BO: u16 = 46;
pub const TAG_SET_NORM2_W: u16 = 47;
pub const TAG_SET_NORM2_B: u16 = 48;
pub const TAG_SET_W1: u16 = 49;
pub const TAG_SET_B1: u16 = 50;
pub const TAG_SET_W2: u16 = 51;
pub const TAG_SET_B2: u16 = 52;
pub const TAG_SET_FINAL_NORM_W: u16 = 53;
pub const TAG_SET_FINAL_NORM_B: u16 = 54;

// Span / Boundary / Scope / Pairwise Head tags (FLAG_SPAN_HEAD = 0x40)
pub const TAG_SPAN_START_W: u16 = 60;
pub const TAG_SPAN_START_B: u16 = 61;
pub const TAG_SPAN_END_W: u16 = 62;
pub const TAG_SPAN_END_B: u16 = 63;
pub const TAG_SPAN_FFN_W1: u16 = 64;
pub const TAG_SPAN_FFN_B1: u16 = 65;
pub const TAG_SPAN_FFN_W2: u16 = 66;
pub const TAG_SPAN_FFN_B2: u16 = 67;
pub const TAG_SPAN_FLD_W: u16 = 68;
pub const TAG_SPAN_FLD_B: u16 = 69;
pub const TAG_SPAN_SCOPE_W: u16 = 70;
pub const TAG_SPAN_SCOPE_B: u16 = 71;
pub const TAG_SPAN_PAIR_W: u16 = 72;
pub const TAG_SPAN_PAIR_B: u16 = 73;
pub const TAG_SPAN_PRESENCE_W1: u16 = 74;
pub const TAG_SPAN_PRESENCE_B1: u16 = 75;
pub const TAG_SPAN_PRESENCE_W2: u16 = 76;
pub const TAG_SPAN_PRESENCE_B2: u16 = 77;

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
pub fn read_u16(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([buf[off], buf[off + 1]])
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
pub fn read_u32(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
pub fn read_f32(buf: &[u8], off: usize) -> f32 {
    f32::from_bits(read_u32(buf, off))
}

#[derive(Clone, Copy, Default)]
pub struct TensorRef {
    pub present: bool,
    pub dtype: u16,
    pub rows: usize,
    pub cols: usize,
    pub data_offset: usize,
    pub data_len: usize,
    pub scales_offset: usize,
    pub scales_len: usize,
}

#[derive(Clone, Copy, Default)]
pub struct LayerTensors {
    pub attn_norm: TensorRef,
    pub attn_norm_b: TensorRef,
    pub attn_wqkv: TensorRef,
    pub attn_bqkv: TensorRef,
    pub attn_wo: TensorRef,
    pub attn_bo: TensorRef,
    pub mlp_norm: TensorRef,
    pub mlp_norm_b: TensorRef,
    pub mlp_wi: TensorRef,
    pub mlp_bi: TensorRef,
    pub mlp_wo: TensorRef,
    pub mlp_bo: TensorRef,
}

#[derive(Clone, Copy, Default)]
pub struct SetLoopTensors {
    pub role_emb: TensorRef,
    pub norm1_w: TensorRef,
    pub norm1_b: TensorRef,
    pub wqkv: TensorRef,
    pub bqkv: TensorRef,
    pub wo: TensorRef,
    pub bo: TensorRef,
    pub norm2_w: TensorRef,
    pub norm2_b: TensorRef,
    pub w1: TensorRef,
    pub b1: TensorRef,
    pub w2: TensorRef,
    pub b2: TensorRef,
    pub final_norm_w: TensorRef,
    pub final_norm_b: TensorRef,
}

#[derive(Clone, Copy, Default)]
pub struct SpanHeadTensors {
    pub start_w: TensorRef,
    pub start_b: TensorRef,
    pub end_w: TensorRef,
    pub end_b: TensorRef,
    pub ffn_w1: TensorRef,
    pub ffn_b1: TensorRef,
    pub ffn_w2: TensorRef,
    pub ffn_b2: TensorRef,
    pub fld_w: TensorRef,
    pub fld_b: TensorRef,
    pub scope_w: TensorRef,
    pub scope_b: TensorRef,
    pub pair_w: TensorRef,
    pub pair_b: TensorRef,
    pub presence_w1: TensorRef,
    pub presence_b1: TensorRef,
    pub presence_w2: TensorRef,
    pub presence_b2: TensorRef,
}

#[derive(Clone, Copy)]
pub struct Fnc2Header {
    pub flags: u32,
    pub vocab_size: usize,
    pub hidden_dim: usize,
    pub intermediate_dim: usize,
    pub num_unique_layers: usize,
    pub num_loops: usize,
    pub num_heads: usize,
    pub head_hidden: usize,
    pub max_seq_len: usize,
    pub pad_token_id: u32,
    pub num_tensors: usize,
    pub golden_offset: usize,
    pub golden_count: usize,
    pub payload_crc32: u32,
    pub rope_theta: f32,
    pub norm_eps: f32,
    pub loop_alpha: f32,
    pub loop_beta: f32,
    pub cal_temperature: f32,
    pub cal_none_bias: f32,
    pub cls_token_id: u32,
    pub sep_token_id: u32,
    pub opt_token_id: u32,
    pub local_rope_theta: f32,
    pub local_window: usize,
    pub global_attn_every_n_layers: usize,
}

pub struct ParsedFnc2 {
    pub base_ptr: *const u8,
    pub byte_len: usize,
    pub header: Fnc2Header,
    pub tok_embeddings: TensorRef,
    pub pos_embeddings: TensorRef,
    pub ttype_embeddings: TensorRef,
    pub tok_norm: TensorRef,
    pub tok_norm_b: TensorRef,
    pub final_norm: TensorRef,
    pub final_norm_b: TensorRef,
    pub layers: [LayerTensors; MAX_LAYERS],
    pub set_loop: SetLoopTensors,
    pub span_head: SpanHeadTensors,
    pub opt_w1: TensorRef,
    pub opt_b1: TensorRef,
    pub opt_w2: TensorRef,
    pub opt_b2: TensorRef,
    pub none_w1: TensorRef,
    pub none_b1: TensorRef,
    pub none_w2: TensorRef,
    pub none_b2: TensorRef,
    pub nli_w2: TensorRef,
    pub nli_b2: TensorRef,
    pub jepa_w: TensorRef,
    pub jepa_b: TensorRef,
}

fn validate_tensor(t: TensorRef, total_len: usize) -> bool {
    if !t.present || t.rows == 0 || t.cols == 0 {
        return false;
    }
    if (t.data_offset & 15) != 0 {
        return false;
    }
    match t.data_offset.checked_add(t.data_len) {
        Some(end) if end <= total_len => {}
        _ => return false,
    }
    match t.dtype {
        DTYPE_F32 => t.data_len == t.rows * t.cols * 4,
        DTYPE_INT8_ROW_F32 => {
            if (t.scales_offset & 15) != 0 {
                return false;
            }
            match t.scales_offset.checked_add(t.scales_len) {
                Some(end) if end <= total_len => {}
                _ => return false,
            }
            t.data_len == t.rows * t.cols && t.scales_len == t.rows * 4
        }
        DTYPE_INT4_G64_F16 => {
            if (t.cols & 63) != 0 || (t.scales_offset & 15) != 0 {
                return false;
            }
            match t.scales_offset.checked_add(t.scales_len) {
                Some(end) if end <= total_len => {}
                _ => return false,
            }
            t.data_len == t.rows * (t.cols >> 1) && t.scales_len == t.rows * (t.cols >> 6) * 2
        }
        _ => false,
    }
}

pub unsafe fn parse_and_validate(ptr: *const u8, len: usize) -> Result<ParsedFnc2, i32> {
    if ptr.is_null() || len < 128 {
        return Err(-1);
    }
    let buf = core::slice::from_raw_parts(ptr, len);
    if buf[0..4] != MAGIC {
        return Err(-2);
    }
    if read_u32(buf, 4) != VERSION {
        return Err(-3);
    }

    let flags = read_u32(buf, 8);
    let vocab_size = read_u32(buf, 12) as usize;
    let hidden_dim = read_u32(buf, 16) as usize;
    let intermediate_dim = read_u32(buf, 20) as usize;
    let num_unique_layers = read_u32(buf, 24) as usize;
    let num_loops = read_u32(buf, 28) as usize;
    let num_heads = read_u32(buf, 32) as usize;
    let head_hidden = read_u32(buf, 36) as usize;
    let max_seq_len = read_u32(buf, 40) as usize;
    let pad_token_id = read_u32(buf, 44);
    let num_tensors = read_u32(buf, 48) as usize;
    let golden_offset = read_u32(buf, 52) as usize;
    let golden_count = read_u32(buf, 56) as usize;
    let payload_crc32 = read_u32(buf, 60);

    let actual_crc = crc32_ieee(&buf[64..]);
    if actual_crc != payload_crc32 {
        return Err(-6);
    }

    let is_bert = (flags & FLAG_BERT) != 0;
    let is_embed_only = (flags & FLAG_EMBED_ONLY) != 0;
    let is_span_v2 = (flags & FLAG_SPAN_V2) != 0;
    let is_span_head = (flags & FLAG_SPAN_HEAD) != 0;
    let is_static_emb = (flags & FLAG_STATIC_EMB) != 0;

    if (is_span_v2 && !is_span_head)
        || (is_embed_only && !is_bert && !is_static_emb)
        || (is_static_emb && (!is_span_head && !is_embed_only))
        || (is_static_emb && is_bert)
        || vocab_size == 0
        || hidden_dim == 0
        || (hidden_dim & 63) != 0
        || (!is_static_emb && (intermediate_dim == 0 || (intermediate_dim & 63) != 0))
        || (!is_static_emb && num_unique_layers == 0)
        || num_unique_layers > MAX_LAYERS
        || num_loops > 16
        || (!is_static_emb && (num_heads == 0 || (hidden_dim % num_heads) != 0))
        || max_seq_len == 0
        || max_seq_len > 512
        || (!is_embed_only && head_hidden == 0)
        || (is_span_head && (head_hidden == 0 || (head_hidden & 63) != 0))
    {
        return Err(-4);
    }

    match 128usize.checked_add(num_tensors.saturating_mul(32)) {
        Some(v) if v <= len => {}
        _ => return Err(-5),
    }

    let rope_theta = read_f32(buf, 64);
    let raw_local_rope = read_f32(buf, 100);
    let local_rope_theta = if raw_local_rope.is_finite() && raw_local_rope > 0.0 {
        raw_local_rope
    } else {
        rope_theta
    };
    let local_window = read_u32(buf, 104) as usize;
    let global_attn_every_n_layers = read_u32(buf, 108) as usize;

    let header = Fnc2Header {
        flags,
        vocab_size,
        hidden_dim,
        intermediate_dim,
        num_unique_layers,
        num_loops,
        num_heads,
        head_hidden,
        max_seq_len,
        pad_token_id,
        num_tensors,
        golden_offset,
        golden_count,
        payload_crc32,
        rope_theta,
        norm_eps: read_f32(buf, 68),
        loop_alpha: read_f32(buf, 72),
        loop_beta: read_f32(buf, 76),
        cal_temperature: read_f32(buf, 80),
        cal_none_bias: read_f32(buf, 84),
        cls_token_id: read_u32(buf, 88),
        sep_token_id: read_u32(buf, 92),
        opt_token_id: read_u32(buf, 96),
        local_rope_theta,
        local_window,
        global_attn_every_n_layers,
    };

    let mut m = ParsedFnc2 {
        base_ptr: ptr,
        byte_len: len,
        header,
        tok_embeddings: TensorRef::default(),
        pos_embeddings: TensorRef::default(),
        ttype_embeddings: TensorRef::default(),
        tok_norm: TensorRef::default(),
        tok_norm_b: TensorRef::default(),
        final_norm: TensorRef::default(),
        final_norm_b: TensorRef::default(),
        layers: [LayerTensors::default(); MAX_LAYERS],
        set_loop: SetLoopTensors::default(),
        span_head: SpanHeadTensors::default(),
        opt_w1: TensorRef::default(),
        opt_b1: TensorRef::default(),
        opt_w2: TensorRef::default(),
        opt_b2: TensorRef::default(),
        none_w1: TensorRef::default(),
        none_b1: TensorRef::default(),
        none_w2: TensorRef::default(),
        none_b2: TensorRef::default(),
        nli_w2: TensorRef::default(),
        nli_b2: TensorRef::default(),
        jepa_w: TensorRef::default(),
        jepa_b: TensorRef::default(),
    };

    for i in 0..num_tensors {
        let off = 128 + i * 32;
        let tag = read_u16(buf, off);
        let layer_idx = read_u16(buf, off + 2) as usize;
        let tref = TensorRef {
            present: true,
            dtype: read_u16(buf, off + 4),
            rows: read_u32(buf, off + 8) as usize,
            cols: read_u32(buf, off + 12) as usize,
            data_offset: read_u32(buf, off + 16) as usize,
            data_len: read_u32(buf, off + 20) as usize,
            scales_offset: read_u32(buf, off + 24) as usize,
            scales_len: read_u32(buf, off + 28) as usize,
        };
        if !validate_tensor(tref, len) {
            return Err(-7);
        }
        match tag {
            TAG_TOK_EMBEDDINGS => m.tok_embeddings = tref,
            TAG_POS_EMB => m.pos_embeddings = tref,
            TAG_TTYPE_EMB => m.ttype_embeddings = tref,
            TAG_TOK_NORM => m.tok_norm = tref,
            TAG_TOK_NORM_B => m.tok_norm_b = tref,
            TAG_FINAL_NORM => m.final_norm = tref,
            TAG_FINAL_NORM_B => m.final_norm_b = tref,

            TAG_ATTN_NORM if layer_idx < num_unique_layers => m.layers[layer_idx].attn_norm = tref,
            TAG_ATTN_NORM_B if layer_idx < num_unique_layers => m.layers[layer_idx].attn_norm_b = tref,
            TAG_ATTN_WQKV if layer_idx < num_unique_layers => m.layers[layer_idx].attn_wqkv = tref,
            TAG_ATTN_BQKV if layer_idx < num_unique_layers => m.layers[layer_idx].attn_bqkv = tref,
            TAG_ATTN_WO if layer_idx < num_unique_layers => m.layers[layer_idx].attn_wo = tref,
            TAG_ATTN_BO if layer_idx < num_unique_layers => m.layers[layer_idx].attn_bo = tref,
            TAG_MLP_NORM if layer_idx < num_unique_layers => m.layers[layer_idx].mlp_norm = tref,
            TAG_MLP_NORM_B if layer_idx < num_unique_layers => m.layers[layer_idx].mlp_norm_b = tref,
            TAG_MLP_WI if layer_idx < num_unique_layers => m.layers[layer_idx].mlp_wi = tref,
            TAG_MLP_BI if layer_idx < num_unique_layers => m.layers[layer_idx].mlp_bi = tref,
            TAG_MLP_WO if layer_idx < num_unique_layers => m.layers[layer_idx].mlp_wo = tref,
            TAG_MLP_BO if layer_idx < num_unique_layers => m.layers[layer_idx].mlp_bo = tref,

            TAG_SET_ROLE_EMB => m.set_loop.role_emb = tref,
            TAG_SET_NORM1_W => m.set_loop.norm1_w = tref,
            TAG_SET_NORM1_B => m.set_loop.norm1_b = tref,
            TAG_SET_WQKV => m.set_loop.wqkv = tref,
            TAG_SET_BQKV => m.set_loop.bqkv = tref,
            TAG_SET_WO => m.set_loop.wo = tref,
            TAG_SET_BO => m.set_loop.bo = tref,
            TAG_SET_NORM2_W => m.set_loop.norm2_w = tref,
            TAG_SET_NORM2_B => m.set_loop.norm2_b = tref,
            TAG_SET_W1 => m.set_loop.w1 = tref,
            TAG_SET_B1 => m.set_loop.b1 = tref,
            TAG_SET_W2 => m.set_loop.w2 = tref,
            TAG_SET_B2 => m.set_loop.b2 = tref,
            TAG_SET_FINAL_NORM_W => m.set_loop.final_norm_w = tref,
            TAG_SET_FINAL_NORM_B => m.set_loop.final_norm_b = tref,

            TAG_SPAN_START_W => m.span_head.start_w = tref,
            TAG_SPAN_START_B => m.span_head.start_b = tref,
            TAG_SPAN_END_W => m.span_head.end_w = tref,
            TAG_SPAN_END_B => m.span_head.end_b = tref,
            TAG_SPAN_FFN_W1 => m.span_head.ffn_w1 = tref,
            TAG_SPAN_FFN_B1 => m.span_head.ffn_b1 = tref,
            TAG_SPAN_FFN_W2 => m.span_head.ffn_w2 = tref,
            TAG_SPAN_FFN_B2 => m.span_head.ffn_b2 = tref,
            TAG_SPAN_FLD_W => m.span_head.fld_w = tref,
            TAG_SPAN_FLD_B => m.span_head.fld_b = tref,
            TAG_SPAN_SCOPE_W => m.span_head.scope_w = tref,
            TAG_SPAN_SCOPE_B => m.span_head.scope_b = tref,
            TAG_SPAN_PAIR_W => m.span_head.pair_w = tref,
            TAG_SPAN_PAIR_B => m.span_head.pair_b = tref,
            TAG_SPAN_PRESENCE_W1 => m.span_head.presence_w1 = tref,
            TAG_SPAN_PRESENCE_B1 => m.span_head.presence_b1 = tref,
            TAG_SPAN_PRESENCE_W2 => m.span_head.presence_w2 = tref,
            TAG_SPAN_PRESENCE_B2 => m.span_head.presence_b2 = tref,

            TAG_OPT_W1 => m.opt_w1 = tref,
            TAG_OPT_B1 => m.opt_b1 = tref,
            TAG_OPT_W2 => m.opt_w2 = tref,
            TAG_OPT_B2 => m.opt_b2 = tref,
            TAG_NONE_W1 => m.none_w1 = tref,
            TAG_NONE_B1 => m.none_b1 = tref,
            TAG_NONE_W2 => m.none_w2 = tref,
            TAG_NONE_B2 => m.none_b2 = tref,
            TAG_NLI_W2 => m.nli_w2 = tref,
            TAG_NLI_B2 => m.nli_b2 = tref,
            TAG_JEPA_W => m.jepa_w = tref,
            TAG_JEPA_B => m.jepa_b = tref,
            _ => {}
        }
    }

    let is_loopset = (flags & FLAG_LOOPSET) != 0;

    if !m.tok_embeddings.present
        || m.tok_embeddings.rows < vocab_size
        || m.tok_embeddings.cols != hidden_dim
        || (!is_static_emb && !m.tok_norm.present)
        || (!is_bert && !is_static_emb && !m.final_norm.present)
        || (is_bert
            && (!m.pos_embeddings.present
                || m.pos_embeddings.rows < max_seq_len
                || !m.ttype_embeddings.present
                || m.ttype_embeddings.rows < if is_embed_only || is_span_head { 1 } else { 2 }
                || !m.tok_norm_b.present))
    {
        return Err(-8);
    }

    if !is_embed_only
        && !is_span_head
        && (!m.opt_w1.present
            || !m.opt_w2.present
            || !m.none_w1.present
            || !m.none_w2.present
            || !m.nli_w2.present
            || !m.jepa_w.present)
    {
        return Err(-8);
    }

    if is_span_head {
        let sh = &m.span_head;
        let d = hidden_dim;
        let h = head_hidden;
        let valid_w_dtype = |dt: u16| dt == DTYPE_F32 || dt == DTYPE_INT8_ROW_F32;
        if !sh.start_w.present || sh.start_w.dtype != DTYPE_F32 || sh.start_w.rows != 1 || sh.start_w.cols != d
            || !sh.start_b.present || sh.start_b.dtype != DTYPE_F32 || sh.start_b.rows * sh.start_b.cols != 1
            || !sh.end_w.present || sh.end_w.dtype != DTYPE_F32 || sh.end_w.rows != 1 || sh.end_w.cols != d
            || !sh.end_b.present || sh.end_b.dtype != DTYPE_F32 || sh.end_b.rows * sh.end_b.cols != 1
            || !sh.ffn_w1.present || !valid_w_dtype(sh.ffn_w1.dtype) || sh.ffn_w1.rows != h || sh.ffn_w1.cols != 3 * d
            || !sh.ffn_b1.present || sh.ffn_b1.dtype != DTYPE_F32 || sh.ffn_b1.rows * sh.ffn_b1.cols != h
            || !sh.ffn_w2.present || !valid_w_dtype(sh.ffn_w2.dtype) || sh.ffn_w2.rows != h || sh.ffn_w2.cols != h
            || !sh.ffn_b2.present || sh.ffn_b2.dtype != DTYPE_F32 || sh.ffn_b2.rows * sh.ffn_b2.cols != h
            || !sh.fld_w.present || !valid_w_dtype(sh.fld_w.dtype) || sh.fld_w.rows != h || sh.fld_w.cols != d
            || !sh.fld_b.present || sh.fld_b.dtype != DTYPE_F32 || sh.fld_b.rows * sh.fld_b.cols != h
            || !sh.scope_w.present || sh.scope_w.dtype != DTYPE_F32 || sh.scope_w.rows != 4 || sh.scope_w.cols != h
            || !sh.scope_b.present || sh.scope_b.dtype != DTYPE_F32 || sh.scope_b.rows * sh.scope_b.cols != 4
            || !sh.pair_w.present || sh.pair_w.dtype != DTYPE_F32 || sh.pair_w.rows != h || sh.pair_w.cols != h
            || !sh.pair_b.present || sh.pair_b.dtype != DTYPE_F32 || sh.pair_b.rows * sh.pair_b.cols != 1
        {
            return Err(-14);
        }
        if is_span_v2 {
            if !sh.presence_w1.present || !valid_w_dtype(sh.presence_w1.dtype) || sh.presence_w1.rows != h || sh.presence_w1.cols != 2 * d
                || !sh.presence_b1.present || sh.presence_b1.dtype != DTYPE_F32 || sh.presence_b1.rows * sh.presence_b1.cols != h
                || !sh.presence_w2.present || sh.presence_w2.dtype != DTYPE_F32 || sh.presence_w2.rows != 1 || sh.presence_w2.cols != h
                || !sh.presence_b2.present || sh.presence_b2.dtype != DTYPE_F32 || sh.presence_b2.rows * sh.presence_b2.cols != 1
            {
                return Err(-15);
            }
        }
    }

    if is_loopset
        && (!m.set_loop.role_emb.present
            || !m.set_loop.wqkv.present
            || !m.set_loop.wo.present
            || !m.set_loop.w1.present
            || !m.set_loop.w2.present
            || !m.set_loop.final_norm_w.present)
    {
        return Err(-11);
    }

    for l in 0..num_unique_layers {
        let lt = &m.layers[l];
        if !lt.attn_wqkv.present
            || !lt.attn_wo.present
            || !lt.mlp_norm.present
            || !lt.mlp_wi.present
            || !lt.mlp_wo.present
            || (is_bert && (!lt.attn_norm.present || !lt.attn_norm_b.present || !lt.mlp_norm_b.present))
        {
            return Err(-9);
        }
    }

    if golden_count > 0 && (golden_offset == 0 || golden_offset >= len) {
        return Err(-10);
    }

    Ok(m)
}
