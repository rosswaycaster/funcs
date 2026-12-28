//! Private training kernels. JS owns the arena and checks dimensions against
//! the pinned tensor metadata. Matrices here are row-major [output, input].
#![no_std]
use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

#[inline(always)]
unsafe fn sum(x: v128) -> f32 {
    (f32x4_extract_lane::<0>(x) + f32x4_extract_lane::<1>(x))
        + (f32x4_extract_lane::<2>(x) + f32x4_extract_lane::<3>(x))
}

#[no_mangle]
pub unsafe extern "C" fn dense(
    x: *const f32,
    w: *const f32,
    y: *mut f32,
    n: usize,
    d: usize,
    h: usize,
) {
    for i in 0..n {
        for j in 0..h {
            let mut a = f32x4_splat(0.);
            let mut b = a;
            let mut c = a;
            let mut e = a;
            let mut k = 0;
            while k < d {
                let u = x.add(i * d + k);
                let v = w.add(j * d + k);
                a = f32x4_add(a, f32x4_mul(v128_load(u.cast()), v128_load(v.cast())));
                b = f32x4_add(
                    b,
                    f32x4_mul(v128_load(u.add(4).cast()), v128_load(v.add(4).cast())),
                );
                c = f32x4_add(
                    c,
                    f32x4_mul(v128_load(u.add(8).cast()), v128_load(v.add(8).cast())),
                );
                e = f32x4_add(
                    e,
                    f32x4_mul(v128_load(u.add(12).cast()), v128_load(v.add(12).cast())),
                );
                k += 16;
            }
            *y.add(i * h + j) = sum(f32x4_add(f32x4_add(a, b), f32x4_add(c, e)));
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn backward(
    x: *const f32,
    w: *const f32,
    dy: *const f32,
    dx: *mut f32,
    dw: *mut f32,
    n: usize,
    d: usize,
    h: usize,
) {
    // Accumulate dW one output channel at a time while it's still in L1.
    for j in 0..h {
        for i in 0..n {
            let a = f32x4_splat(*dy.add(i * h + j));
            let mut k = 0;
            while k < d {
                let p = dw.add(j * d + k).cast();
                v128_store(
                    p,
                    f32x4_add(
                        v128_load(p),
                        f32x4_mul(a, v128_load(x.add(i * d + k).cast())),
                    ),
                );
                if !dx.is_null() {
                    let q = dx.add(i * d + k).cast();
                    v128_store(
                        q,
                        f32x4_add(
                            v128_load(q),
                            f32x4_mul(a, v128_load(w.add(j * d + k).cast())),
                        ),
                    );
                }
                k += 4;
            }
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn step(
    weights: *mut f32,
    grad: *mut f32,
    m: *mut f32,
    v: *mut f32,
    n: usize,
    rate: f32,
    scale: f32,
) {
    let mut norm = 0.;
    for i in 0..n {
        let g = *grad.add(i);
        norm += g * g;
    }
    let clip = 1. / sqrt(norm).max(1.);
    for i in 0..n {
        let g = *grad.add(i) * clip;
        *grad.add(i) = 0.;
        let mt = 0.9 * *m.add(i) + 0.1 * g;
        let vt = 0.999 * *v.add(i) + 0.001 * g * g;
        *m.add(i) = mt;
        *v.add(i) = vt;
        let p = weights.add(i);
        *p -= rate * (scale * mt / (sqrt(vt) + 1e-8) + 0.01 * *p);
    }
}
#[inline(always)]
fn sqrt(x: f32) -> f32 {
    f32x4_extract_lane::<0>(f32x4_sqrt(f32x4_splat(x)))
}
