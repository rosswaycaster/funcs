#![allow(dead_code)]

use crate::engine::MAX_SPAN_FLDS;
use crate::fnc2::{
    read_f32, read_u16, read_u32, TensorRef, DTYPE_F32, DTYPE_INT4_G64_F16, DTYPE_INT8_ROW_F32,
    FLAG_SPAN_HEAD,
};
use crate::math::crc32_ieee;

pub const PLTC_MAGIC: [u8; 4] = *b"PLTC";
pub const PLTC_V2_VERSION: u32 = 2;
pub const PLTC_V2_MAX_BYTES: usize = 256_000;
pub const MAX_PLTC_RANK: usize = 64;

pub const DTYPE_U8: u16 = 0;

pub const PLTC_FLAG_TOK_ADAPTER: u32 = 1 << 0;
pub const PLTC_FLAG_SPAN_ADAPTER: u32 = 1 << 1;
pub const PLTC_FLAG_FIELD_BANK: u32 = 1 << 2;
pub const PLTC_FLAG_SCOPE_DELTA: u32 = 1 << 3;
pub const PLTC_FLAG_PAIR_ADAPTER: u32 = 1 << 4;
pub const PLTC_FLAG_BOUNDARY_DELTA: u32 = 1 << 5;
pub const PLTC_FLAG_SPAN_HEAD: u32 = FLAG_SPAN_HEAD;
pub const PLTC_FLAG_PRESENCE_ADAPTER: u32 = 1 << 7;
pub const PLTC_FLAG_JS_VALIDATORS: u32 = 1 << 8;

pub const TAG_TOK_DOWN: u16 = 1;
pub const TAG_TOK_UP: u16 = 2;
pub const TAG_SPAN_A: u16 = 3;
pub const TAG_SPAN_B: u16 = 4;
pub const TAG_Q_F: u16 = 5;
pub const TAG_FIELD_THRESH: u16 = 6;
pub const TAG_FIELD_NONE_BIAS: u16 = 7;
pub const TAG_SCOPE_THRESH: u16 = 8;
pub const TAG_START_DELTA_W: u16 = 9;
pub const TAG_START_DELTA_B: u16 = 10;
pub const TAG_END_DELTA_W: u16 = 11;
pub const TAG_END_DELTA_B: u16 = 12;
pub const TAG_SCOPE_DELTA_W: u16 = 13;
pub const TAG_SCOPE_DELTA_B: u16 = 14;
pub const TAG_PAIR_A: u16 = 15;
pub const TAG_PAIR_B: u16 = 16;
pub const TAG_PAIR_DELTA_B: u16 = 17;
pub const TAG_PRES_A: u16 = 18;
pub const TAG_PRES_B: u16 = 19;
pub const TAG_PRES_FIELD_BIAS: u16 = 20;
pub const TAG_JS_VALIDATORS: u16 = 21;

#[derive(Clone, Copy)]
pub struct PltcV2Header {
    pub flags: u32,
    pub dim_s: usize,
    pub head_hidden: usize,
    pub rank_r: usize,
    pub num_fields: usize,
    pub num_tensors: usize,
    pub payload_crc32: u32,
    pub cal_temperature: f32,
    pub cal_none_bias: f32,
    pub scope_asserted_thresh: f32,
    pub max_width: usize,
    pub top_k: usize,
    pub max_cands: usize,
    pub pair_rank: usize,
    pub pres_rank: usize,
}

#[derive(Clone, Copy)]
pub struct ParsedPltcV2 {
    pub base_ptr: *const u8,
    pub byte_len: usize,
    pub header: PltcV2Header,
    pub tok_down: TensorRef,
    pub tok_up: TensorRef,
    pub span_a: TensorRef,
    pub span_b: TensorRef,
    pub q_f: TensorRef,
    pub field_thresh: TensorRef,
    pub field_none_bias: TensorRef,
    pub scope_thresh: TensorRef,
    pub start_delta_w: TensorRef,
    pub start_delta_b: TensorRef,
    pub end_delta_w: TensorRef,
    pub end_delta_b: TensorRef,
    pub scope_delta_w: TensorRef,
    pub scope_delta_b: TensorRef,
    pub pair_a: TensorRef,
    pub pair_b: TensorRef,
    pub pair_delta_b: TensorRef,
    pub pres_a: TensorRef,
    pub pres_b: TensorRef,
    pub pres_field_bias: TensorRef,
}

#[inline(always)]
fn align16(v: usize) -> usize {
    (v + 15) & !15
}

fn validate_pltc_tensor(t: TensorRef, total_len: usize) -> bool {
    if !t.present || t.rows == 0 || t.cols == 0 || (t.data_offset & 15) != 0 {
        return false;
    }
    if t.dtype == DTYPE_U8 {
        return matches!(t.data_offset.checked_add(t.data_len), Some(e) if e <= total_len);
    }
    match t.data_offset.checked_add(t.data_len) {
        Some(e) if e <= total_len => {}
        _ => return false,
    }
    match t.dtype {
        DTYPE_F32 => t.data_len == t.rows * t.cols * 4,
        DTYPE_INT8_ROW_F32 => {
            if (t.scales_offset & 15) != 0 {
                return false;
            }
            match t.scales_offset.checked_add(t.scales_len) {
                Some(e) if e <= total_len => t.data_len == t.rows * t.cols && t.scales_len == t.rows * 4,
                _ => false,
            }
        }
        DTYPE_INT4_G64_F16 => {
            if (t.cols & 63) != 0 || (t.scales_offset & 15) != 0 {
                return false;
            }
            match t.scales_offset.checked_add(t.scales_len) {
                Some(e) if e <= total_len => {
                    t.data_len == t.rows * (t.cols >> 1) && t.scales_len == t.rows * (t.cols >> 6) * 2
                }
                _ => false,
            }
        }
        _ => false,
    }
}

pub unsafe fn parse_and_validate_pltc_v2(
    src_ptr: *const u8,
    len: usize,
    slot_base_ptr: *const u8,
    model_hidden_dim: usize,
    model_head_hidden: usize,
) -> Result<ParsedPltcV2, i32> {
    if src_ptr.is_null() {
        return Err(-10);
    }
    if len < 64 {
        return Err(-40);
    }
    if len > PLTC_V2_MAX_BYTES {
        return Err(-41);
    }

    let buf = core::slice::from_raw_parts(src_ptr, len);
    if buf[0..4] != PLTC_MAGIC {
        return Err(-42);
    }
    if read_u32(buf, 4) != PLTC_V2_VERSION {
        return Err(-43);
    }

    let flags = read_u32(buf, 8);
    if (flags & PLTC_FLAG_SPAN_HEAD) == 0 {
        return Err(-44);
    }

    let dim_s = read_u32(buf, 12) as usize;
    let head_hidden = read_u32(buf, 16) as usize;
    let rank_r = read_u32(buf, 20) as usize;
    let num_fields = read_u32(buf, 24) as usize;
    let num_tensors = read_u32(buf, 28) as usize;
    let payload_crc32 = read_u32(buf, 32);
    let cal_temperature = read_f32(buf, 36);
    let cal_none_bias = read_f32(buf, 40);
    let scope_asserted_thresh = read_f32(buf, 44);
    let max_width = read_u32(buf, 48) as usize;
    let top_k = read_u32(buf, 52) as usize;
    let max_cands = read_u32(buf, 56) as usize;
    let pair_rank = read_u16(buf, 60) as usize;
    let pres_rank = read_u16(buf, 62) as usize;

    let actual_crc = crc32_ieee(&buf[64..]);
    if actual_crc != payload_crc32 {
        return Err(-45);
    }

    if dim_s != model_hidden_dim
        || head_hidden != model_head_hidden
        || rank_r > MAX_PLTC_RANK
        || pair_rank > MAX_PLTC_RANK
        || pres_rank > MAX_PLTC_RANK
        || num_fields == 0
        || num_fields > MAX_SPAN_FLDS
        || !cal_temperature.is_finite()
        || cal_temperature <= 1.0e-4
        || !cal_none_bias.is_finite()
        || !scope_asserted_thresh.is_finite()
    {
        return Err(-46);
    }

    match 64usize.checked_add(num_tensors.saturating_mul(32)) {
        Some(v) if v <= len => {}
        _ => return Err(-47),
    }

    let mut c = ParsedPltcV2 {
        base_ptr: slot_base_ptr,
        byte_len: len,
        header: PltcV2Header {
            flags,
            dim_s,
            head_hidden,
            rank_r,
            num_fields,
            num_tensors,
            payload_crc32,
            cal_temperature,
            cal_none_bias,
            scope_asserted_thresh,
            max_width,
            top_k,
            max_cands,
            pair_rank,
            pres_rank,
        },
        tok_down: TensorRef::default(),
        tok_up: TensorRef::default(),
        span_a: TensorRef::default(),
        span_b: TensorRef::default(),
        q_f: TensorRef::default(),
        field_thresh: TensorRef::default(),
        field_none_bias: TensorRef::default(),
        scope_thresh: TensorRef::default(),
        start_delta_w: TensorRef::default(),
        start_delta_b: TensorRef::default(),
        end_delta_w: TensorRef::default(),
        end_delta_b: TensorRef::default(),
        scope_delta_w: TensorRef::default(),
        scope_delta_b: TensorRef::default(),
        pair_a: TensorRef::default(),
        pair_b: TensorRef::default(),
        pair_delta_b: TensorRef::default(),
        pres_a: TensorRef::default(),
        pres_b: TensorRef::default(),
        pres_field_bias: TensorRef::default(),
    };

    for i in 0..num_tensors {
        let off = 64 + i * 32;
        let tag = read_u16(buf, off + 16);
        let dtype = read_u16(buf, off + 18);
        let rows = read_u32(buf, off + 20) as usize;
        let cols = read_u32(buf, off + 24) as usize;
        let data_offset = read_u32(buf, off + 28) as usize;

        let (data_len, scales_offset, scales_len) = match dtype {
            DTYPE_U8 => (rows.saturating_mul(cols), 0, 0),
            DTYPE_F32 => (rows.saturating_mul(cols).saturating_mul(4), 0, 0),
            DTYPE_INT8_ROW_F32 => {
                let dl = rows.saturating_mul(cols);
                let so = align16(data_offset.saturating_add(dl));
                (dl, so, rows.saturating_mul(4))
            }
            DTYPE_INT4_G64_F16 => {
                let dl = rows.saturating_mul(cols >> 1);
                let so = align16(data_offset.saturating_add(dl));
                (dl, so, rows.saturating_mul(cols >> 6).saturating_mul(2))
            }
            _ => return Err(-48),
        };

        let tref = TensorRef {
            present: true,
            dtype,
            rows,
            cols,
            data_offset,
            data_len,
            scales_offset,
            scales_len,
        };
        if !validate_pltc_tensor(tref, len) {
            return Err(-48);
        }

        match tag {
            TAG_TOK_DOWN => c.tok_down = tref,
            TAG_TOK_UP => c.tok_up = tref,
            TAG_SPAN_A => c.span_a = tref,
            TAG_SPAN_B => c.span_b = tref,
            TAG_Q_F => c.q_f = tref,
            TAG_FIELD_THRESH => c.field_thresh = tref,
            TAG_FIELD_NONE_BIAS => c.field_none_bias = tref,
            TAG_SCOPE_THRESH => c.scope_thresh = tref,
            TAG_START_DELTA_W => c.start_delta_w = tref,
            TAG_START_DELTA_B => c.start_delta_b = tref,
            TAG_END_DELTA_W => c.end_delta_w = tref,
            TAG_END_DELTA_B => c.end_delta_b = tref,
            TAG_SCOPE_DELTA_W => c.scope_delta_w = tref,
            TAG_SCOPE_DELTA_B => c.scope_delta_b = tref,
            TAG_PAIR_A => c.pair_a = tref,
            TAG_PAIR_B => c.pair_b = tref,
            TAG_PAIR_DELTA_B => c.pair_delta_b = tref,
            TAG_PRES_A => c.pres_a = tref,
            TAG_PRES_B => c.pres_b = tref,
            TAG_PRES_FIELD_BIAS => c.pres_field_bias = tref,
            TAG_JS_VALIDATORS => {}
            _ => {}
        }
    }

    let valid_mat = |dt: u16| dt == DTYPE_F32 || dt == DTYPE_INT8_ROW_F32 || dt == DTYPE_INT4_G64_F16;
    if (flags & PLTC_FLAG_TOK_ADAPTER) != 0 {
        if rank_r == 0
            || !c.tok_down.present
            || !valid_mat(c.tok_down.dtype)
            || c.tok_down.rows != rank_r
            || c.tok_down.cols != dim_s
            || !c.tok_up.present
            || !valid_mat(c.tok_up.dtype)
            || c.tok_up.rows != dim_s
            || c.tok_up.cols != rank_r
        {
            return Err(-49);
        }
    }
    if (flags & PLTC_FLAG_SPAN_ADAPTER) != 0 {
        if rank_r == 0
            || !c.span_a.present
            || !valid_mat(c.span_a.dtype)
            || c.span_a.rows != rank_r
            || c.span_a.cols != 3 * dim_s
            || !c.span_b.present
            || !valid_mat(c.span_b.dtype)
            || c.span_b.rows != head_hidden
            || c.span_b.cols != rank_r
        {
            return Err(-49);
        }
    }
    if (flags & PLTC_FLAG_FIELD_BANK) != 0 {
        if !c.q_f.present
            || !valid_mat(c.q_f.dtype)
            || c.q_f.rows != num_fields
            || c.q_f.cols != head_hidden
        {
            return Err(-49);
        }
    }
    if c.field_none_bias.present
        && (c.field_none_bias.dtype != DTYPE_F32
            || c.field_none_bias.rows * c.field_none_bias.cols != num_fields)
    {
        return Err(-49);
    }
    if (flags & PLTC_FLAG_BOUNDARY_DELTA) != 0 {
        if !c.start_delta_w.present
            || c.start_delta_w.dtype != DTYPE_F32
            || c.start_delta_w.rows * c.start_delta_w.cols != dim_s
            || !c.start_delta_b.present
            || c.start_delta_b.dtype != DTYPE_F32
            || c.start_delta_b.rows * c.start_delta_b.cols != 1
            || !c.end_delta_w.present
            || c.end_delta_w.dtype != DTYPE_F32
            || c.end_delta_w.rows * c.end_delta_w.cols != dim_s
            || !c.end_delta_b.present
            || c.end_delta_b.dtype != DTYPE_F32
            || c.end_delta_b.rows * c.end_delta_b.cols != 1
        {
            return Err(-49);
        }
    }
    if (flags & PLTC_FLAG_SCOPE_DELTA) != 0 {
        if !c.scope_delta_w.present
            || !valid_mat(c.scope_delta_w.dtype)
            || c.scope_delta_w.rows != 4
            || c.scope_delta_w.cols != head_hidden
            || !c.scope_delta_b.present
            || c.scope_delta_b.dtype != DTYPE_F32
            || c.scope_delta_b.rows * c.scope_delta_b.cols != 4
        {
            return Err(-49);
        }
    }
    if (flags & PLTC_FLAG_PAIR_ADAPTER) != 0 {
        if pair_rank == 0
            || !c.pair_a.present
            || !valid_mat(c.pair_a.dtype)
            || c.pair_a.rows != pair_rank
            || c.pair_a.cols != head_hidden
            || !c.pair_b.present
            || !valid_mat(c.pair_b.dtype)
            || c.pair_b.rows != pair_rank
            || c.pair_b.cols != head_hidden
        {
            return Err(-49);
        }
        if c.pair_delta_b.present
            && (c.pair_delta_b.dtype != DTYPE_F32 || c.pair_delta_b.rows * c.pair_delta_b.cols != 1)
        {
            return Err(-49);
        }
    }
    if (flags & PLTC_FLAG_PRESENCE_ADAPTER) != 0 {
        if pres_rank == 0
            || !c.pres_a.present
            || !valid_mat(c.pres_a.dtype)
            || c.pres_a.rows != pres_rank
            || c.pres_a.cols != 2 * dim_s
            || !c.pres_b.present
            || c.pres_b.dtype != DTYPE_F32
            || c.pres_b.rows * c.pres_b.cols != pres_rank
        {
            return Err(-49);
        }
    }
    if c.pres_field_bias.present
        && (c.pres_field_bias.dtype != DTYPE_F32
            || c.pres_field_bias.rows * c.pres_field_bias.cols != num_fields)
    {
        return Err(-49);
    }

    Ok(c)
}
