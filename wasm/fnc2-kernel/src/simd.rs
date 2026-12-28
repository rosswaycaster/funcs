use crate::fnc2::{read_u16, TensorRef, DTYPE_F32, DTYPE_INT4_G64_F16, DTYPE_INT8_ROW_F32};
use crate::math::{f16_to_f32, sqrtf};

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::*;

#[cfg(target_arch = "wasm32")]
#[inline(always)]
unsafe fn vload(p: *const u8) -> v128 {
    core::ptr::read_unaligned(p as *const v128)
}

#[cfg(target_arch = "wasm32")]
#[inline(always)]
unsafe fn vstore(p: *mut u8, v: v128) {
    core::ptr::write_unaligned(p as *mut v128, v);
}

#[cfg(target_arch = "wasm32")]
#[inline(always)]
unsafe fn hsum_f32x4(v: v128) -> f32 {
    let shuf = f32x4_add(v, i32x4_shuffle::<2, 3, 0, 1>(v, v));
    let shuf2 = f32x4_add(shuf, i32x4_shuffle::<1, 0, 3, 2>(shuf, shuf));
    f32x4_extract_lane::<0>(shuf2)
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn dequant_int4_g64_row(
    row_data: *const u8,
    row_scales: *const u8,
    cols: usize,
    dst: *mut f32,
) {
    let groups = cols >> 6;
    let mask_0f = u8x16_splat(0x0F);
    let bias_8 = i8x16_splat(8);

    for g in 0..groups {
        let s_u16 = u16::from_le_bytes([*row_scales.add(g * 2), *row_scales.add(g * 2 + 1)]);
        let s_vec = f32x4_splat(f16_to_f32(s_u16));
        let g_src = row_data.add(g * 32);
        let g_dst = dst.add(g * 64);

        for chunk in 0..2 {
            let b = vload(g_src.add(chunk * 16));
            let lo = i8x16_sub(v128_and(b, mask_0f), bias_8);
            let hi = i8x16_sub(u8x16_shr(b, 4), bias_8);

            let p0 = i8x16_shuffle::<0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23>(lo, hi);
            let p1 = i8x16_shuffle::<8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31>(lo, hi);

            let d_base = g_dst.add(chunk * 32);
            let i16_0 = i16x8_extend_low_i8x16(p0);
            let i16_1 = i16x8_extend_high_i8x16(p0);
            vstore(d_base as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_low_i16x8(i16_0)), s_vec));
            vstore(d_base.add(4) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_high_i16x8(i16_0)), s_vec));
            vstore(d_base.add(8) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_low_i16x8(i16_1)), s_vec));
            vstore(d_base.add(12) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_high_i16x8(i16_1)), s_vec));

            let i16_2 = i16x8_extend_low_i8x16(p1);
            let i16_3 = i16x8_extend_high_i8x16(p1);
            vstore(d_base.add(16) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_low_i16x8(i16_2)), s_vec));
            vstore(d_base.add(20) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_high_i16x8(i16_2)), s_vec));
            vstore(d_base.add(24) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_low_i16x8(i16_3)), s_vec));
            vstore(d_base.add(28) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_high_i16x8(i16_3)), s_vec));
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub unsafe fn dequant_int4_g64_row(
    row_data: *const u8,
    row_scales: *const u8,
    cols: usize,
    dst: *mut f32,
) {
    let groups = cols >> 6;
    for g in 0..groups {
        let s_u16 = u16::from_le_bytes([*row_scales.add(g * 2), *row_scales.add(g * 2 + 1)]);
        let s = f16_to_f32(s_u16);
        let g_src = row_data.add(g * 32);
        let g_dst = dst.add(g * 64);
        #[cfg(target_arch = "aarch64")]
        {
            use core::arch::aarch64::*;
            for j in [0, 16] {
                let packed = vld1q_u8(g_src.add(j));
                let lo = vandq_u8(packed, vdupq_n_u8(15));
                let hi = vshrq_n_u8::<4>(packed);
                let pairs = [vzip1q_u8(lo, hi), vzip2q_u8(lo, hi)];
                for (k, pair) in pairs.into_iter().enumerate() {
                    let q = vreinterpretq_s8_u8(vsubq_u8(pair, vdupq_n_u8(8)));
                    let a = vmovl_s8(vget_low_s8(q));
                    let b = vmovl_high_s8(q);
                    let words = [vmovl_s16(vget_low_s16(a)), vmovl_high_s16(a),
                                 vmovl_s16(vget_low_s16(b)), vmovl_high_s16(b)];
                    for (i, word) in words.into_iter().enumerate() {
                        vst1q_f32(g_dst.add(j * 2 + k * 16 + i * 4), vmulq_n_f32(vcvtq_f32_s32(word), s));
                    }
                }
            }
        }
        #[cfg(not(target_arch = "aarch64"))]
        for j in 0..32 {
            let b = *g_src.add(j);
            let q0 = ((b & 0x0F) as i32) - 8;
            let q1 = (((b >> 4) & 0x0F) as i32) - 8;
            *g_dst.add(j * 2) = (q0 as f32) * s;
            *g_dst.add(j * 2 + 1) = (q1 as f32) * s;
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn dequant_int8_row(row_data: *const i8, scale: f32, cols: usize, dst: *mut f32) {
    let s_vec = f32x4_splat(scale);
    let mut c = 0usize;
    while c + 16 <= cols {
        let qv = vload(row_data.add(c) as *const u8);
        let lo = i16x8_extend_low_i8x16(qv);
        let hi = i16x8_extend_high_i8x16(qv);
        vstore(dst.add(c) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_low_i16x8(lo)), s_vec));
        vstore(dst.add(c + 4) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_high_i16x8(lo)), s_vec));
        vstore(dst.add(c + 8) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_low_i16x8(hi)), s_vec));
        vstore(dst.add(c + 12) as *mut u8, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_high_i16x8(hi)), s_vec));
        c += 16;
    }
    while c < cols {
        *dst.add(c) = (*row_data.add(c) as f32) * scale;
        c += 1;
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub unsafe fn dequant_int8_row(row_data: *const i8, scale: f32, cols: usize, dst: *mut f32) {
    for c in 0..cols {
        *dst.add(c) = (*row_data.add(c) as f32) * scale;
    }
}

unsafe fn dequant_row_any(w: TensorRef, base: *const u8, r: usize, dst: *mut f32) {
    let cols = w.cols;
    match w.dtype {
        DTYPE_INT4_G64_F16 => {
            let row_data_bytes = cols >> 1;
            let row_scale_bytes = (cols >> 6) * 2;
            dequant_int4_g64_row(
                base.add(w.data_offset + r * row_data_bytes),
                base.add(w.scales_offset + r * row_scale_bytes),
                cols,
                dst,
            );
        }
        DTYPE_INT8_ROW_F32 => {
            let scales = core::slice::from_raw_parts(base.add(w.scales_offset) as *const f32, w.rows);
            let w_data = (base.add(w.data_offset) as *const i8).add(r * cols);
            dequant_int8_row(w_data, scales[r], cols, dst);
        }
        DTYPE_F32 => {
            let src = (base.add(w.data_offset) as *const f32).add(r * cols);
            core::ptr::copy_nonoverlapping(src, dst, cols);
        }
        _ => {}
    }
}

/// 4x4 outer-product SIMD128 matmul supporting int4_g64_f16, int8_row_f32, and f32 weights!
#[cfg(target_arch = "wasm32")]
pub unsafe fn matmul_weight(
    x: *const f32,
    seq_len: usize,
    w: TensorRef,
    base: *const u8,
    y: *mut f32,
    w_tmp: *mut f32,
) {
    let rows = w.rows;
    let cols = w.cols;
    let w0_buf = w_tmp;
    let w1_buf = w_tmp.add(cols);
    let w2_buf = w_tmp.add(cols * 2);
    let w3_buf = w_tmp.add(cols * 3);

    let mut r = 0usize;
    while r + 4 <= rows {
        dequant_row_any(w, base, r, w0_buf);
        dequant_row_any(w, base, r + 1, w1_buf);
        dequant_row_any(w, base, r + 2, w2_buf);
        dequant_row_any(w, base, r + 3, w3_buf);

        let mut t = 0usize;
        while t + 4 <= seq_len {
            let x0 = x.add(t * cols);
            let x1 = x.add((t + 1) * cols);
            let x2 = x.add((t + 2) * cols);
            let x3 = x.add((t + 3) * cols);

            let (mut a00, mut a01, mut a02, mut a03) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
            let (mut a10, mut a11, mut a12, mut a13) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
            let (mut a20, mut a21, mut a22, mut a23) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
            let (mut a30, mut a31, mut a32, mut a33) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));

            let mut c = 0usize;
            while c < cols {
                let xv0 = vload(x0.add(c) as *const u8);
                let xv1 = vload(x1.add(c) as *const u8);
                let xv2 = vload(x2.add(c) as *const u8);
                let xv3 = vload(x3.add(c) as *const u8);
                let wv0 = vload(w0_buf.add(c) as *const u8);
                let wv1 = vload(w1_buf.add(c) as *const u8);
                let wv2 = vload(w2_buf.add(c) as *const u8);
                let wv3 = vload(w3_buf.add(c) as *const u8);

                a00 = f32x4_add(a00, f32x4_mul(xv0, wv0));
                a01 = f32x4_add(a01, f32x4_mul(xv0, wv1));
                a02 = f32x4_add(a02, f32x4_mul(xv0, wv2));
                a03 = f32x4_add(a03, f32x4_mul(xv0, wv3));
                a10 = f32x4_add(a10, f32x4_mul(xv1, wv0));
                a11 = f32x4_add(a11, f32x4_mul(xv1, wv1));
                a12 = f32x4_add(a12, f32x4_mul(xv1, wv2));
                a13 = f32x4_add(a13, f32x4_mul(xv1, wv3));
                a20 = f32x4_add(a20, f32x4_mul(xv2, wv0));
                a21 = f32x4_add(a21, f32x4_mul(xv2, wv1));
                a22 = f32x4_add(a22, f32x4_mul(xv2, wv2));
                a23 = f32x4_add(a23, f32x4_mul(xv2, wv3));
                a30 = f32x4_add(a30, f32x4_mul(xv3, wv0));
                a31 = f32x4_add(a31, f32x4_mul(xv3, wv1));
                a32 = f32x4_add(a32, f32x4_mul(xv3, wv2));
                a33 = f32x4_add(a33, f32x4_mul(xv3, wv3));
                c += 4;
            }

            let y0 = y.add(t * rows + r);
            *y0 = hsum_f32x4(a00); *y0.add(1) = hsum_f32x4(a01); *y0.add(2) = hsum_f32x4(a02); *y0.add(3) = hsum_f32x4(a03);
            let y1 = y.add((t + 1) * rows + r);
            *y1 = hsum_f32x4(a10); *y1.add(1) = hsum_f32x4(a11); *y1.add(2) = hsum_f32x4(a12); *y1.add(3) = hsum_f32x4(a13);
            let y2 = y.add((t + 2) * rows + r);
            *y2 = hsum_f32x4(a20); *y2.add(1) = hsum_f32x4(a21); *y2.add(2) = hsum_f32x4(a22); *y2.add(3) = hsum_f32x4(a23);
            let y3 = y.add((t + 3) * rows + r);
            *y3 = hsum_f32x4(a30); *y3.add(1) = hsum_f32x4(a31); *y3.add(2) = hsum_f32x4(a32); *y3.add(3) = hsum_f32x4(a33);
            t += 4;
        }

        while t < seq_len {
            let xt = x.add(t * cols);
            let (mut a0, mut a1, mut a2, mut a3) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
            let mut c = 0usize;
            while c < cols {
                let xv = vload(xt.add(c) as *const u8);
                a0 = f32x4_add(a0, f32x4_mul(xv, vload(w0_buf.add(c) as *const u8)));
                a1 = f32x4_add(a1, f32x4_mul(xv, vload(w1_buf.add(c) as *const u8)));
                a2 = f32x4_add(a2, f32x4_mul(xv, vload(w2_buf.add(c) as *const u8)));
                a3 = f32x4_add(a3, f32x4_mul(xv, vload(w3_buf.add(c) as *const u8)));
                c += 4;
            }
            let yt = y.add(t * rows + r);
            *yt = hsum_f32x4(a0); *yt.add(1) = hsum_f32x4(a1); *yt.add(2) = hsum_f32x4(a2); *yt.add(3) = hsum_f32x4(a3);
            t += 1;
        }
        r += 4;
    }

    while r < rows {
        dequant_row_any(w, base, r, w0_buf);
        for t in 0..seq_len {
            let xt = x.add(t * cols);
            let mut a0 = f32x4_splat(0.0);
            let mut c = 0usize;
            while c < cols {
                a0 = f32x4_add(a0, f32x4_mul(vload(xt.add(c) as *const u8), vload(w0_buf.add(c) as *const u8)));
                c += 4;
            }
            *y.add(t * rows + r) = hsum_f32x4(a0);
        }
        r += 1;
    }
}

// Apple uses a bounded tile, so the full quantized model never needs
// a second, uncompressed copy. WASM and Android use four-row tiles.
pub const WEIGHT_ROWS: usize = if cfg!(target_vendor = "apple") { 128 } else { 4 };

#[cfg(target_vendor = "apple")]
#[link(name = "Accelerate", kind = "framework")]
extern "C" {
    fn cblas_sgemm(layout: i32, trans_a: i32, trans_b: i32, m: i32, n: i32, k: i32,
        alpha: f32, a: *const f32, lda: i32, b: *const f32, ldb: i32,
        beta: f32, c: *mut f32, ldc: i32);
}

#[cfg(target_vendor = "apple")]
pub unsafe fn matmul_weight(
    x: *const f32, seq_len: usize, w: TensorRef, base: *const u8, y: *mut f32, w_tmp: *mut f32,
) {
    const ROW_MAJOR: i32 = 101;
    const NO_TRANS: i32 = 111;
    const TRANS: i32 = 112;
    for r in (0..w.rows).step_by(WEIGHT_ROWS) {
        let n = (w.rows - r).min(WEIGHT_ROWS);
        for j in 0..n {
            dequant_row_any(w, base, r + j, w_tmp.add(j * w.cols));
        }
        let k = w.cols as i32;
        cblas_sgemm(ROW_MAJOR, NO_TRANS, TRANS, seq_len as i32, n as i32, k,
            1., x, k, w_tmp, k, 0., y.add(r), w.rows as i32);
    }
}

#[cfg(all(target_arch = "aarch64", not(target_vendor = "apple")))]
pub unsafe fn matmul_weight(
    x: *const f32, seq_len: usize, w: TensorRef, base: *const u8, y: *mut f32, tmp: *mut f32,
) {
    use core::arch::aarch64::*;
    // Accumulate 4 output rows for 4 tokens. All full tiles share both input loads.
    let k = w.cols;
    for r in (0..w.rows).step_by(4) {
        let nr = (w.rows - r).min(4);
        for j in 0..nr {
            dequant_row_any(w, base, r + j, tmp.add(j * k));
        }
        for t in (0..seq_len).step_by(4) {
            let nt = (seq_len - t).min(4);
            if nr == 4 && k % 4 == 0 {
                // Short queries often end in a partial tile. Repeat the last
                // valid input lane and only write real tokens.
                let inputs: [_; 4] = core::array::from_fn(|i| x.add((t + i.min(nt - 1)) * k));
                let mut sums = [[vdupq_n_f32(0.); 4]; 4];
                for c in (0..k).step_by(4) {
                    let weights: [_; 4] = core::array::from_fn(|j| vld1q_f32(tmp.add(j*k+c)));
                    for i in 0..4 {
                        let v = vld1q_f32(inputs[i].add(c));
                        for j in 0..4 { sums[i][j] = vfmaq_f32(sums[i][j], v, weights[j]); }
                    }
                }
                for i in 0..nt {
                    for j in 0..4 { *y.add((t+i)*w.rows+r+j) = vaddvq_f32(sums[i][j]); }
                }
            } else {
                for i in 0..nt {
                    for j in 0..nr {
                        let mut sum = 0.;
                        for c in 0..k { sum += *x.add((t+i)*k+c) * *tmp.add(j*k+c); }
                        *y.add((t+i)*w.rows+r+j) = sum;
                    }
                }
            }
        }
    }
}

#[cfg(not(any(target_arch = "wasm32", target_arch = "aarch64", target_vendor = "apple")))]
pub unsafe fn matmul_weight(
    x: *const f32,
    seq_len: usize,
    w: TensorRef,
    base: *const u8,
    y: *mut f32,
    w_tmp: *mut f32,
) {
    let rows = w.rows;
    let cols = w.cols;
    for r in 0..rows {
        dequant_row_any(w, base, r, w_tmp);
        for t in 0..seq_len {
            let mut sum = 0.0f32;
            for c in 0..cols {
                sum += *x.add(t * cols + c) * *w_tmp.add(c);
            }
            *y.add(t * rows + r) = sum;
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn matvec_head(x: &[f32], w: TensorRef, b: TensorRef, base: *const u8, y: &mut [f32]) {
    let rows = w.rows;
    let cols = w.cols;
    let bias = core::slice::from_raw_parts(base.add(b.data_offset) as *const f32, rows);

    if w.dtype == DTYPE_F32 {
        let wp = base.add(w.data_offset) as *const f32;
        for r in 0..rows {
            let wr = core::slice::from_raw_parts(wp.add(r * cols), cols);
            y[r] = dot_f32(x, wr) + bias[r];
        }
        return;
    }

    if w.dtype == DTYPE_INT8_ROW_F32 {
        let w_data = base.add(w.data_offset) as *const i8;
        let scales = core::slice::from_raw_parts(base.add(w.scales_offset) as *const f32, rows);
        for r in 0..rows {
            let row_ptr = w_data.add(r * cols);
            let (mut acc0, mut acc1, mut acc2, mut acc3) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
            let mut c = 0usize;
            while c + 16 <= cols {
                let qv = vload(row_ptr.add(c) as *const u8);
                let lo = i16x8_extend_low_i8x16(qv);
                let hi = i16x8_extend_high_i8x16(qv);
                let xp = x.as_ptr().add(c);
                acc0 = f32x4_add(acc0, f32x4_mul(vload(xp as *const u8), f32x4_convert_i32x4(i32x4_extend_low_i16x8(lo))));
                acc1 = f32x4_add(acc1, f32x4_mul(vload(xp.add(4) as *const u8), f32x4_convert_i32x4(i32x4_extend_high_i16x8(lo))));
                acc2 = f32x4_add(acc2, f32x4_mul(vload(xp.add(8) as *const u8), f32x4_convert_i32x4(i32x4_extend_low_i16x8(hi))));
                acc3 = f32x4_add(acc3, f32x4_mul(vload(xp.add(12) as *const u8), f32x4_convert_i32x4(i32x4_extend_high_i16x8(hi))));
                c += 16;
            }
            let mut sum = hsum_f32x4(f32x4_add(f32x4_add(acc0, acc1), f32x4_add(acc2, acc3)));
            while c < cols {
                sum += (*row_ptr.add(c) as f32) * x[c];
                c += 1;
            }
            y[r] = sum * scales[r] + bias[r];
        }
        return;
    }

    let row_data_bytes = cols >> 1;
    let row_scale_bytes = (cols >> 6) * 2;
    let w_data = base.add(w.data_offset);
    let bytes_slice = core::slice::from_raw_parts(base, w.scales_offset + rows * row_scale_bytes);
    for r in 0..rows {
        let groups = cols >> 6;
        let mut total = 0.0f32;
        for g in 0..groups {
            let s = f16_to_f32(read_u16(bytes_slice, w.scales_offset + r * row_scale_bytes + g * 2));
            let mut gsum = 0.0f32;
            for j in 0..32 {
                let b_val = *w_data.add(r * row_data_bytes + g * 32 + j);
                let q0 = ((b_val & 0x0F) as i32) - 8;
                let q1 = (((b_val >> 4) & 0x0F) as i32) - 8;
                gsum += (q0 as f32) * x[g * 64 + j * 2] + (q1 as f32) * x[g * 64 + j * 2 + 1];
            }
            total += gsum * s;
        }
        y[r] = total + bias[r];
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub unsafe fn matvec_head(x: &[f32], w: TensorRef, b: TensorRef, base: *const u8, y: &mut [f32]) {
    let rows = w.rows;
    let cols = w.cols;
    let bias = core::slice::from_raw_parts(base.add(b.data_offset) as *const f32, rows);
    for r in 0..rows {
        let mut sum = 0.0f32;
        if w.dtype == DTYPE_F32 {
            let wp = (base.add(w.data_offset) as *const f32).add(r * cols);
            sum = dot_f32(&x[..cols], core::slice::from_raw_parts(wp, cols));
        } else if w.dtype == DTYPE_INT8_ROW_F32 {
            let wp = (base.add(w.data_offset) as *const i8).add(r * cols);
            let sc = *(base.add(w.scales_offset) as *const f32).add(r);
            sum = dot_i8(&x[..cols], wp) * sc;
        }
        y[r] = sum + bias[r];
    }
}

pub unsafe fn dequant_row_into(w: TensorRef, base: *const u8, r: usize, dst: *mut f32) {
    dequant_row_any(w, base, r, dst);
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn matvec_weight_accum(x: &[f32], w: TensorRef, base: *const u8, y: &mut [f32]) {
    let rows = w.rows;
    let cols = w.cols;
    if w.dtype == DTYPE_F32 {
        let wp = base.add(w.data_offset) as *const f32;
        for r in 0..rows {
            let wr = core::slice::from_raw_parts(wp.add(r * cols), cols);
            y[r] += dot_f32(x, wr);
        }
        return;
    }
    if w.dtype == DTYPE_INT8_ROW_F32 {
        let w_data = base.add(w.data_offset) as *const i8;
        let scales = core::slice::from_raw_parts(base.add(w.scales_offset) as *const f32, rows);
        for r in 0..rows {
            let row_ptr = w_data.add(r * cols);
            let (mut acc0, mut acc1, mut acc2, mut acc3) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
            let mut c = 0usize;
            while c + 16 <= cols {
                let qv = vload(row_ptr.add(c) as *const u8);
                let lo = i16x8_extend_low_i8x16(qv);
                let hi = i16x8_extend_high_i8x16(qv);
                let xp = x.as_ptr().add(c);
                acc0 = f32x4_add(acc0, f32x4_mul(vload(xp as *const u8), f32x4_convert_i32x4(i32x4_extend_low_i16x8(lo))));
                acc1 = f32x4_add(acc1, f32x4_mul(vload(xp.add(4) as *const u8), f32x4_convert_i32x4(i32x4_extend_high_i16x8(lo))));
                acc2 = f32x4_add(acc2, f32x4_mul(vload(xp.add(8) as *const u8), f32x4_convert_i32x4(i32x4_extend_low_i16x8(hi))));
                acc3 = f32x4_add(acc3, f32x4_mul(vload(xp.add(12) as *const u8), f32x4_convert_i32x4(i32x4_extend_high_i16x8(hi))));
                c += 16;
            }
            let mut sum = hsum_f32x4(f32x4_add(f32x4_add(acc0, acc1), f32x4_add(acc2, acc3)));
            while c < cols {
                sum += (*row_ptr.add(c) as f32) * x[c];
                c += 1;
            }
            y[r] += sum * scales[r];
        }
        return;
    }
    let row_data_bytes = cols >> 1;
    let row_scale_bytes = (cols >> 6) * 2;
    let w_data = base.add(w.data_offset);
    let bytes_slice = core::slice::from_raw_parts(base, w.scales_offset + rows * row_scale_bytes);
    for r in 0..rows {
        let groups = cols >> 6;
        let mut total = 0.0f32;
        for g in 0..groups {
            let s = f16_to_f32(read_u16(bytes_slice, w.scales_offset + r * row_scale_bytes + g * 2));
            let mut gsum = 0.0f32;
            for j in 0..32 {
                let b_val = *w_data.add(r * row_data_bytes + g * 32 + j);
                let q0 = ((b_val & 0x0F) as i32) - 8;
                let q1 = (((b_val >> 4) & 0x0F) as i32) - 8;
                gsum += (q0 as f32) * x[g * 64 + j * 2] + (q1 as f32) * x[g * 64 + j * 2 + 1];
            }
            total += gsum * s;
        }
        y[r] += total;
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub unsafe fn matvec_weight_accum(x: &[f32], w: TensorRef, base: *const u8, y: &mut [f32]) {
    let rows = w.rows;
    let cols = w.cols;
    for r in 0..rows {
        let mut sum = 0.0f32;
        if w.dtype == DTYPE_F32 {
            let wp = (base.add(w.data_offset) as *const f32).add(r * cols);
            sum = dot_f32(&x[..cols], core::slice::from_raw_parts(wp, cols));
        } else if w.dtype == DTYPE_INT8_ROW_F32 {
            let wp = (base.add(w.data_offset) as *const i8).add(r * cols);
            let sc = *(base.add(w.scales_offset) as *const f32).add(r);
            sum = dot_i8(&x[..cols], wp) * sc;
        } else if w.dtype == DTYPE_INT4_G64_F16 {
            let row_data_bytes = cols >> 1;
            let row_scale_bytes = (cols >> 6) * 2;
            let w_data = base.add(w.data_offset);
            let bytes_slice = core::slice::from_raw_parts(base, w.scales_offset + rows * row_scale_bytes);
            let groups = cols >> 6;
            for g in 0..groups {
                let s = f16_to_f32(read_u16(bytes_slice, w.scales_offset + r * row_scale_bytes + g * 2));
                let mut gsum = 0.0f32;
                for j in 0..32 {
                    let b_val = *w_data.add(r * row_data_bytes + g * 32 + j);
                    let q0 = ((b_val & 0x0F) as i32) - 8;
                    let q1 = (((b_val >> 4) & 0x0F) as i32) - 8;
                    gsum += (q0 as f32) * x[g * 64 + j * 2] + (q1 as f32) * x[g * 64 + j * 2 + 1];
                }
                sum += gsum * s;
            }
        }
        y[r] += sum;
    }
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn dot_f32(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len();
    let mut acc = f32x4_splat(0.0);
    let mut i = 0usize;
    let ap = a.as_ptr();
    let bp = b.as_ptr();
    while i + 4 <= n {
        acc = f32x4_add(acc, f32x4_mul(vload(ap.add(i) as *const u8), vload(bp.add(i) as *const u8)));
        i += 4;
    }
    let mut sum = hsum_f32x4(acc);
    while i < n { sum += *ap.add(i) * *bp.add(i); i += 1; }
    sum
}

#[cfg(target_arch = "aarch64")]
#[inline]
unsafe fn dot_i8(x: &[f32], weights: *const i8) -> f32 {
    use core::arch::aarch64::*;
    let mut sums = [vdupq_n_f32(0.); 4];
    let end = x.len() / 16 * 16;
    for i in (0..end).step_by(16) {
        let q = vld1q_s8(weights.add(i));
        let a = vmovl_s8(vget_low_s8(q));
        let b = vmovl_high_s8(q);
        let words = [vmovl_s16(vget_low_s16(a)), vmovl_high_s16(a),
                     vmovl_s16(vget_low_s16(b)), vmovl_high_s16(b)];
        for j in 0..4 {
            let v = vld1q_f32(x.as_ptr().add(i + j * 4));
            sums[j] = vfmaq_f32(sums[j], v, vcvtq_f32_s32(words[j]));
        }
    }
    let mut sum = vaddvq_f32(vaddq_f32(vaddq_f32(sums[0], sums[1]), vaddq_f32(sums[2], sums[3])));
    for i in end..x.len() { sum += x[i] * *weights.add(i) as f32; }
    sum
}

#[cfg(not(any(target_arch = "aarch64", target_arch = "wasm32")))]
unsafe fn dot_i8(x: &[f32], weights: *const i8) -> f32 {
    x.iter().enumerate().map(|(i, v)| *v * *weights.add(i) as f32).sum()
}

#[cfg(target_arch = "aarch64")]
pub unsafe fn dot_f32(a: &[f32], b: &[f32]) -> f32 {
    use core::arch::aarch64::*;
    assert!(b.len() >= a.len());
    let mut sums = [vdupq_n_f32(0.); 4];
    let end = a.len() / 16 * 16;
    for i in (0..end).step_by(16) {
        for j in 0..4 {
            let v = vld1q_f32(a.as_ptr().add(i + j * 4));
            let w = vld1q_f32(b.as_ptr().add(i + j * 4));
            sums[j] = vfmaq_f32(sums[j], v, w);
        }
    }
    let mut sum = vaddvq_f32(vaddq_f32(vaddq_f32(sums[0], sums[1]), vaddq_f32(sums[2], sums[3])));
    for i in end..a.len() { sum += a[i] * b[i]; }
    sum
}

#[cfg(not(any(target_arch = "wasm32", target_arch = "aarch64")))]
pub unsafe fn dot_f32(a: &[f32], b: &[f32]) -> f32 {
    let mut s = 0.0f32;
    for i in 0..a.len() { s += a[i] * b[i]; }
    s
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn axpy_f32(dst: &mut [f32], src: &[f32], alpha: f32) {
    let n = dst.len();
    let va = f32x4_splat(alpha);
    let dp = dst.as_mut_ptr();
    let sp = src.as_ptr();
    let mut i = 0usize;
    while i + 4 <= n {
        vstore(dp.add(i) as *mut u8, f32x4_add(vload(dp.add(i) as *const u8), f32x4_mul(va, vload(sp.add(i) as *const u8))));
        i += 4;
    }
    while i < n { *dp.add(i) += alpha * *sp.add(i); i += 1; }
}

#[cfg(not(target_arch = "wasm32"))]
pub unsafe fn axpy_f32(dst: &mut [f32], src: &[f32], alpha: f32) {
    for i in 0..dst.len() { dst[i] += alpha * src[i]; }
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn layernorm_f32(x: &[f32], gamma: &[f32], eps: f32, out: &mut [f32]) {
    let d = x.len();
    let xp = x.as_ptr();
    let gp = gamma.as_ptr();
    let op = out.as_mut_ptr();
    let mut vsum = f32x4_splat(0.0);
    let mut i = 0usize;
    while i + 4 <= d { vsum = f32x4_add(vsum, vload(xp.add(i) as *const u8)); i += 4; }
    let mut sum = hsum_f32x4(vsum);
    while i < d { sum += *xp.add(i); i += 1; }
    let mean = sum / (d as f32);
    let vmean = f32x4_splat(mean);
    let mut vvar = f32x4_splat(0.0);
    i = 0;
    while i + 4 <= d {
        let diff = f32x4_sub(vload(xp.add(i) as *const u8), vmean);
        vvar = f32x4_add(vvar, f32x4_mul(diff, diff));
        i += 4;
    }
    let mut var_sum = hsum_f32x4(vvar);
    while i < d { let diff = *xp.add(i) - mean; var_sum += diff * diff; i += 1; }
    let inv_std = 1.0 / sqrtf(var_sum / (d as f32) + eps);
    let vinv = f32x4_splat(inv_std);
    i = 0;
    while i + 4 <= d {
        let vy = f32x4_mul(f32x4_mul(f32x4_sub(vload(xp.add(i) as *const u8), vmean), vinv), vload(gp.add(i) as *const u8));
        vstore(op.add(i) as *mut u8, vy);
        i += 4;
    }
    while i < d { *op.add(i) = (*xp.add(i) - mean) * inv_std * *gp.add(i); i += 1; }
}

#[cfg(not(target_arch = "wasm32"))]
pub unsafe fn layernorm_f32(x: &[f32], gamma: &[f32], eps: f32, out: &mut [f32]) {
    let d = x.len();
    let mut sum = 0.0f32;
    for i in 0..d { sum += x[i]; }
    let mean = sum / (d as f32);
    let mut var = 0.0f32;
    for i in 0..d { let diff = x[i] - mean; var += diff * diff; }
    let inv_std = 1.0 / sqrtf(var / (d as f32) + eps);
    for i in 0..d { out[i] = (x[i] - mean) * inv_std * gamma[i]; }
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn layernorm_bias_f32(x: &[f32], gamma: &[f32], beta: &[f32], eps: f32, out: &mut [f32]) {
    let d = x.len();
    let xp = x.as_ptr();
    let gp = gamma.as_ptr();
    let bp = beta.as_ptr();
    let op = out.as_mut_ptr();
    let mut vsum = f32x4_splat(0.0);
    let mut i = 0usize;
    while i + 4 <= d { vsum = f32x4_add(vsum, vload(xp.add(i) as *const u8)); i += 4; }
    let mut sum = hsum_f32x4(vsum);
    while i < d { sum += *xp.add(i); i += 1; }
    let mean = sum / (d as f32);
    let vmean = f32x4_splat(mean);
    let mut vvar = f32x4_splat(0.0);
    i = 0;
    while i + 4 <= d {
        let diff = f32x4_sub(vload(xp.add(i) as *const u8), vmean);
        vvar = f32x4_add(vvar, f32x4_mul(diff, diff));
        i += 4;
    }
    let mut var_sum = hsum_f32x4(vvar);
    while i < d { let diff = *xp.add(i) - mean; var_sum += diff * diff; i += 1; }
    let inv_std = 1.0 / sqrtf(var_sum / (d as f32) + eps);
    let vinv = f32x4_splat(inv_std);
    i = 0;
    while i + 4 <= d {
        let vy = f32x4_add(
            f32x4_mul(f32x4_mul(f32x4_sub(vload(xp.add(i) as *const u8), vmean), vinv), vload(gp.add(i) as *const u8)),
            vload(bp.add(i) as *const u8),
        );
        vstore(op.add(i) as *mut u8, vy);
        i += 4;
    }
    while i < d { *op.add(i) = (*xp.add(i) - mean) * inv_std * *gp.add(i) + *bp.add(i); i += 1; }
}

#[cfg(not(target_arch = "wasm32"))]
pub unsafe fn layernorm_bias_f32(x: &[f32], gamma: &[f32], beta: &[f32], eps: f32, out: &mut [f32]) {
    let d = x.len();
    let mut sum = 0.0f32;
    for i in 0..d { sum += x[i]; }
    let mean = sum / (d as f32);
    let mut var = 0.0f32;
    for i in 0..d { let diff = x[i] - mean; var += diff * diff; }
    let inv_std = 1.0 / sqrtf(var / (d as f32) + eps);
    for i in 0..d { out[i] = (x[i] - mean) * inv_std * gamma[i] + beta[i]; }
}

#[cfg(target_arch = "wasm32")]
pub unsafe fn add_bias_rows_f32(y: *mut f32, bias: *const f32, num_rows: usize, cols: usize) {
    for r in 0..num_rows {
        let yp = y.add(r * cols);
        let mut c = 0usize;
        while c + 4 <= cols {
            vstore(yp.add(c) as *mut u8, f32x4_add(vload(yp.add(c) as *const u8), vload(bias.add(c) as *const u8)));
            c += 4;
        }
        while c < cols {
            *yp.add(c) += *bias.add(c);
            c += 1;
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub unsafe fn add_bias_rows_f32(y: *mut f32, bias: *const f32, num_rows: usize, cols: usize) {
    for r in 0..num_rows {
        let yp = y.add(r * cols);
        for c in 0..cols { *yp.add(c) += *bias.add(c); }
    }
}
