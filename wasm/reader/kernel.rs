//! Single-threaded wasm SIMD primitives for the distilled encoder.
//! All buffers live in a JS-managed arena above __heap_base.
#![no_std]
use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

#[link(wasm_import_module = "env")]
extern "C" {
    fn exponential(x: f32) -> f32;
}

#[inline(always)]
unsafe fn load(p: *const f32) -> v128 {
    v128_load(p.cast())
}

#[inline(always)]
unsafe fn store(p: *mut f32, a: v128) {
    v128_store(p.cast(), a);
}

// Weight layout [outputs/16, channels, 16]. Unpack one tile at a time.
// n is padded to a multiple of four. The JS wrapper discards extra rows.
#[no_mangle]
pub unsafe extern "C" fn project(
    x: *const f32,
    packed: *const i8,
    scale: *const f32,
    y: *mut f32,
    n: usize,
    channels: usize,
    outputs: usize,
) {
    let mut tile = [0.0f32; 1024 * 16];
    assert!(channels <= 1024 && outputs % 16 == 0 && n % 4 == 0);
    for j in (0..outputs).step_by(16) {
        for k in 0..channels {
            let w = v128_load(packed.add(j * channels + k * 16).cast());
            let lo = i16x8_extend_low_i8x16(w);
            let hi = i16x8_extend_high_i8x16(w);
            let v = [
                i32x4_extend_low_i16x8(lo),
                i32x4_extend_high_i16x8(lo),
                i32x4_extend_low_i16x8(hi),
                i32x4_extend_high_i16x8(hi),
            ];
            for c in 0..4 {
                store(
                    tile.as_mut_ptr().add(k * 16 + c * 4),
                    f32x4_convert_i32x4(v[c]),
                );
            }
        }
        for t in (0..n).step_by(4) {
            let mut acc = [[f32x4_splat(0.0); 4]; 4];
            for k in 0..channels {
                let p = tile.as_ptr().add(k * 16);
                let w = [load(p), load(p.add(4)), load(p.add(8)), load(p.add(12))];
                for r in 0..4 {
                    let a = f32x4_splat(*x.add((t + r) * channels + k));
                    for c in 0..4 {
                        acc[r][c] = f32x4_add(acc[r][c], f32x4_mul(a, w[c]));
                    }
                }
            }
            for r in 0..4 {
                for c in 0..4 {
                    store(
                        y.add((t + r) * outputs + j + c * 4),
                        f32x4_mul(acc[r][c], load(scale.add(j + c * 4))),
                    );
                }
            }
        }
    }
}

// qkv is [sequence, 3, heads, 64], with rotary positions already applied.
// Context is [sequence, heads, 64]. Padding IDs are masked even inside text.
#[no_mangle]
pub unsafe extern "C" fn attention(
    qkv: *const f32,
    context: *mut f32,
    valid: *const u8,
    n: usize,
    width: usize,
    radius: usize,
) {
    assert!(n <= 512 && width % 64 == 0 && radius <= 512);
    let mut scores = [0.0f32; 512];
    for i in 0..n {
        let begin = i.saturating_sub(radius);
        let end = n.min(i + radius + 1);
        for h in (0..width).step_by(64) {
            let q = qkv.add(3 * i * width + h);
            let mut top = f32::NEG_INFINITY;
            for j in begin..end {
                let k = qkv.add((3 * j + 1) * width + h);
                let mut a = f32x4_splat(0.0);
                for c in (0..64).step_by(4) {
                    a = f32x4_add(a, f32x4_mul(load(q.add(c)), load(k.add(c))));
                }
                let dot = f32x4_extract_lane::<0>(a)
                    + f32x4_extract_lane::<1>(a)
                    + f32x4_extract_lane::<2>(a)
                    + f32x4_extract_lane::<3>(a);
                scores[j] = if *valid.add(j) == 0 {
                    f32::NEG_INFINITY
                } else {
                    dot * 0.125
                };
                top = top.max(scores[j]);
            }
            // A literal run of pad tokens can fill a local window. Return
            // zero context in that case instead of subtracting infinities.
            if top == f32::NEG_INFINITY {
                core::ptr::write_bytes(context.add(i * width + h), 0, 64);
                continue;
            }
            let mut sum = 0.0;
            let mut out = [f32x4_splat(0.0); 16];
            for j in begin..end {
                let p = exponential(scores[j] - top);
                sum += p;
                let v = qkv.add((3 * j + 2) * width + h);
                for c in 0..16 {
                    out[c] = f32x4_add(out[c], f32x4_mul(f32x4_splat(p), load(v.add(c * 4))));
                }
            }
            for c in 0..16 {
                store(
                    context.add(i * width + h + c * 4),
                    f32x4_mul(out[c], f32x4_splat(1.0 / sum)),
                );
            }
        }
    }
}
