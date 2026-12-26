#![no_std]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::*;
use core::panic::PanicInfo;

const MAX_DIM: usize = 256;
const HEAP_BYTES: usize = 65536;
const EPS_F64: f64 = 1e-8;
const BLOCK_HDR_BYTES: usize = 16;

#[repr(align(16))]
struct AlignedMatrix([f32; MAX_DIM * MAX_DIM]);

#[repr(align(16))]
struct AlignedVec([f32; MAX_DIM]);

#[repr(align(16))]
struct AlignedHeap([u8; HEAP_BYTES]);

#[repr(C)]
#[derive(Clone, Copy)]
struct BlockHeader {
    size: usize,
    used: usize,
    _pad0: usize,
    _pad1: usize,
}

static mut DIM: usize = 0;
static mut STATE_A: AlignedMatrix = AlignedMatrix([0.0; MAX_DIM * MAX_DIM]);
static mut VEC_K: AlignedVec = AlignedVec([0.0; MAX_DIM]);
static mut VEC_V: AlignedVec = AlignedVec([0.0; MAX_DIM]);
static mut VEC_Q: AlignedVec = AlignedVec([0.0; MAX_DIM]);
static mut VEC_U: AlignedVec = AlignedVec([0.0; MAX_DIM]);
static mut VEC_W: AlignedVec = AlignedVec([0.0; MAX_DIM]);
static mut VEC_P: AlignedVec = AlignedVec([0.0; MAX_DIM]);

static mut HEAP: AlignedHeap = AlignedHeap([0; HEAP_BYTES]);
static mut HEAP_INIT: bool = false;

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    #[cfg(target_arch = "wasm32")]
    {
        core::arch::wasm32::unreachable();
    }
    #[cfg(not(target_arch = "wasm32"))]
    loop {}
}

#[inline(always)]
unsafe fn heap_base() -> *mut u8 {
    (&raw mut HEAP.0) as *mut u8
}

unsafe fn ensure_heap_init() {
    if !HEAP_INIT {
        let base = heap_base() as *mut BlockHeader;
        (*base) = BlockHeader {
            size: HEAP_BYTES - BLOCK_HDR_BYTES,
            used: 0,
            _pad0: 0,
            _pad1: 0,
        };
        HEAP_INIT = true;
    }
}

unsafe fn coalesce_heap() {
    let base = heap_base();
    let end = base.add(HEAP_BYTES);
    let mut cur = base;
    while cur < end {
        let hdr = &mut *(cur as *mut BlockHeader);
        let next = cur.add(BLOCK_HDR_BYTES + hdr.size);
        if hdr.used == 0 && next < end {
            let next_hdr = &*(next as *const BlockHeader);
            if next_hdr.used == 0 {
                hdr.size += BLOCK_HDR_BYTES + next_hdr.size;
                continue;
            }
        }
        cur = next;
    }
}

#[no_mangle]
pub unsafe extern "C" fn mem_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return core::ptr::null_mut();
    }
    ensure_heap_init();
    let aligned = (size + 15) & !15;
    let base = heap_base();
    let end = base.add(HEAP_BYTES);
    let mut cur = base;
    while cur < end {
        let hdr = &mut *(cur as *mut BlockHeader);
        if hdr.used == 0 && hdr.size >= aligned {
            if hdr.size >= aligned + BLOCK_HDR_BYTES + 16 {
                let rem_size = hdr.size - aligned - BLOCK_HDR_BYTES;
                let next_ptr = cur.add(BLOCK_HDR_BYTES + aligned) as *mut BlockHeader;
                *next_ptr = BlockHeader {
                    size: rem_size,
                    used: 0,
                    _pad0: 0,
                    _pad1: 0,
                };
                hdr.size = aligned;
            }
            hdr.used = 1;
            return cur.add(BLOCK_HDR_BYTES);
        }
        cur = cur.add(BLOCK_HDR_BYTES + hdr.size);
    }
    core::ptr::null_mut()
}

#[no_mangle]
pub unsafe extern "C" fn mem_free(ptr: *mut u8, _size: usize) {
    if ptr.is_null() || !HEAP_INIT {
        return;
    }
    let base = heap_base();
    let end = base.add(HEAP_BYTES);
    if ptr < base.add(BLOCK_HDR_BYTES) || ptr >= end {
        return;
    }
    let hdr_ptr = ptr.sub(BLOCK_HDR_BYTES) as *mut BlockHeader;
    (*hdr_ptr).used = 0;
    coalesce_heap();
}

#[inline(always)]
unsafe fn validate_and_normalize(src: *const f32, dst: *mut f32, dim: usize) -> bool {
    let mut norm_sq: f64 = 0.0;
    let mut i = 0;
    while i < dim {
        let val = *src.add(i);
        if !val.is_finite() {
            return false;
        }
        let vf = val as f64;
        norm_sq += vf * vf;
        i += 1;
    }
    if !norm_sq.is_finite() {
        return false;
    }
    let norm = sqrt_f64(norm_sq);
    if !norm.is_finite() || norm <= EPS_F64 {
        return false;
    }
    let inv = 1.0 / norm;
    let mut j = 0;
    while j < dim {
        let normalized = ((*src.add(j) as f64) * inv) as f32;
        if !normalized.is_finite() {
            return false;
        }
        *dst.add(j) = normalized;
        j += 1;
    }
    true
}

#[inline(always)]
fn sqrt_f64(x: f64) -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        let v = f64x2_splat(x);
        let s = f64x2_sqrt(v);
        f64x2_extract_lane::<0>(s)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if x <= 0.0 {
            return 0.0;
        }
        let mut g = x;
        let mut i = 0;
        while i < 64 {
            g = 0.5 * (g + x / g);
            i += 1;
        }
        g
    }
}

#[inline(always)]
unsafe fn dot_f32(a: *const f32, b: *const f32, dim: usize) -> f32 {
    #[cfg(target_arch = "wasm32")]
    {
        let mut acc = f32x4_splat(0.0);
        let mut j = 0;
        while j + 4 <= dim {
            let va = v128_load(a.add(j) as *const v128);
            let vb = v128_load(b.add(j) as *const v128);
            acc = f32x4_add(acc, f32x4_mul(va, vb));
            j += 4;
        }
        let mut sum = (f32x4_extract_lane::<0>(acc) + f32x4_extract_lane::<1>(acc))
            + (f32x4_extract_lane::<2>(acc) + f32x4_extract_lane::<3>(acc));
        while j < dim {
            sum += (*a.add(j)) * (*b.add(j));
            j += 1;
        }
        sum
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut sum = 0.0_f32;
        let mut j = 0;
        while j < dim {
            sum += (*a.add(j)) * (*b.add(j));
            j += 1;
        }
        sum
    }
}

#[inline(always)]
unsafe fn matvec_f32(a: *const f32, x: *const f32, out: *mut f32, dim: usize) {
    let mut i = 0;
    while i < dim {
        let row = a.add(i * dim);
        *out.add(i) = dot_f32(row, x, dim);
        i += 1;
    }
}

#[inline(always)]
unsafe fn matvec_t_f32(a: *const f32, v: *const f32, out: *mut f32, dim: usize) {
    let mut j = 0;
    while j < dim {
        *out.add(j) = 0.0;
        j += 1;
    }
    #[cfg(target_arch = "wasm32")]
    {
        let mut i = 0;
        while i < dim {
            let vi = *v.add(i);
            let v_splat = f32x4_splat(vi);
            let row = a.add(i * dim);
            let mut k = 0;
            while k + 4 <= dim {
                let va = v128_load(row.add(k) as *const v128);
                let vo = v128_load(out.add(k) as *const v128);
                v128_store(out.add(k) as *mut v128, f32x4_add(vo, f32x4_mul(v_splat, va)));
                k += 4;
            }
            while k < dim {
                *out.add(k) += vi * (*row.add(k));
                k += 1;
            }
            i += 1;
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut i = 0;
        while i < dim {
            let vi = *v.add(i);
            let row = a.add(i * dim);
            let mut k = 0;
            while k < dim {
                *out.add(k) += vi * (*row.add(k));
                k += 1;
            }
            i += 1;
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn learn_init(dim: usize) -> i32 {
    if dim == 0 || dim > MAX_DIM {
        return -1;
    }
    DIM = dim;
    learn_reset()
}

#[no_mangle]
pub unsafe extern "C" fn learn_reset() -> i32 {
    let dim = DIM;
    if dim == 0 || dim > MAX_DIM {
        return -1;
    }
    let total = dim * dim;
    let a = (&raw mut STATE_A.0) as *mut f32;
    let mut i = 0;
    #[cfg(target_arch = "wasm32")]
    {
        let z = f32x4_splat(0.0);
        while i + 4 <= total {
            v128_store(a.add(i) as *mut v128, z);
            i += 4;
        }
    }
    while i < total {
        *a.add(i) = 0.0;
        i += 1;
    }
    0
}

#[no_mangle]
pub unsafe extern "C" fn learn_dim() -> usize {
    DIM
}

#[no_mangle]
pub unsafe extern "C" fn learn_state_ptr() -> *const f32 {
    (&raw const STATE_A.0) as *const f32
}

#[no_mangle]
pub unsafe extern "C" fn learn_step_eq822(
    k_ptr: *const f32,
    v_ptr: *const f32,
    s: f32,
) -> i32 {
    let dim = DIM;
    if dim == 0 || dim > MAX_DIM || k_ptr.is_null() || v_ptr.is_null() {
        return -1;
    }
    if !s.is_finite() {
        return -2;
    }
    let k_unit = (&raw mut VEC_K.0) as *mut f32;
    let v_unit = (&raw mut VEC_V.0) as *mut f32;
    if !validate_and_normalize(k_ptr, k_unit, dim)
        || !validate_and_normalize(v_ptr, v_unit, dim)
    {
        return -2;
    }

    let s_clamped = if s < 0.0 {
        0.0
    } else if s > 1.0 {
        1.0
    } else {
        s
    };

    let a = (&raw mut STATE_A.0) as *mut f32;
    let u = (&raw mut VEC_U.0) as *mut f32;
    let w = (&raw mut VEC_W.0) as *mut f32;
    let p = (&raw mut VEC_P.0) as *mut f32;

    matvec_f32(a, k_unit, u, dim);
    matvec_t_f32(a, v_unit, w, dim);
    let c = dot_f32(v_unit, u, dim);
    let one_plus_c = 1.0_f32 + c;

    let mut i = 0;
    while i < dim {
        *p.add(i) = one_plus_c * (*v_unit.add(i)) - (*u.add(i));
        i += 1;
    }

    #[cfg(target_arch = "wasm32")]
    {
        let mut r = 0;
        while r < dim {
            let sp = f32x4_splat(s_clamped * (*p.add(r)));
            let sv = f32x4_splat(s_clamped * (*v_unit.add(r)));
            let row = a.add(r * dim);
            let mut col = 0;
            while col + 4 <= dim {
                let va = v128_load(row.add(col) as *const v128);
                let vk = v128_load(k_unit.add(col) as *const v128);
                let vw = v128_load(w.add(col) as *const v128);
                let delta = f32x4_sub(f32x4_mul(sp, vk), f32x4_mul(sv, vw));
                v128_store(row.add(col) as *mut v128, f32x4_add(va, delta));
                col += 4;
            }
            let sp_s = s_clamped * (*p.add(r));
            let sv_s = s_clamped * (*v_unit.add(r));
            while col < dim {
                *row.add(col) += sp_s * (*k_unit.add(col)) - sv_s * (*w.add(col));
                col += 1;
            }
            r += 1;
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut r = 0;
        while r < dim {
            let sp_s = s_clamped * (*p.add(r));
            let sv_s = s_clamped * (*v_unit.add(r));
            let row = a.add(r * dim);
            let mut col = 0;
            while col < dim {
                *row.add(col) += sp_s * (*k_unit.add(col)) - sv_s * (*w.add(col));
                col += 1;
            }
            r += 1;
        }
    }
    0
}

#[no_mangle]
pub unsafe extern "C" fn learn_step_hebbian(
    k_ptr: *const f32,
    v_ptr: *const f32,
    eta: f32,
) -> i32 {
    let dim = DIM;
    if dim == 0 || dim > MAX_DIM || k_ptr.is_null() || v_ptr.is_null() {
        return -1;
    }
    if !eta.is_finite() {
        return -2;
    }
    let k_unit = (&raw mut VEC_K.0) as *mut f32;
    let v_unit = (&raw mut VEC_V.0) as *mut f32;
    if !validate_and_normalize(k_ptr, k_unit, dim)
        || !validate_and_normalize(v_ptr, v_unit, dim)
    {
        return -2;
    }

    let a = (&raw mut STATE_A.0) as *mut f32;
    #[cfg(target_arch = "wasm32")]
    {
        let mut r = 0;
        while r < dim {
            let ev_s = eta * (*v_unit.add(r));
            let ev = f32x4_splat(ev_s);
            let row = a.add(r * dim);
            let mut col = 0;
            while col + 4 <= dim {
                let va = v128_load(row.add(col) as *const v128);
                let vk = v128_load(k_unit.add(col) as *const v128);
                v128_store(row.add(col) as *mut v128, f32x4_add(va, f32x4_mul(ev, vk)));
                col += 4;
            }
            while col < dim {
                *row.add(col) += ev_s * (*k_unit.add(col));
                col += 1;
            }
            r += 1;
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut r = 0;
        while r < dim {
            let ev_s = eta * (*v_unit.add(r));
            let row = a.add(r * dim);
            let mut col = 0;
            while col < dim {
                *row.add(col) += ev_s * (*k_unit.add(col));
                col += 1;
            }
            r += 1;
        }
    }
    0
}

#[no_mangle]
pub unsafe extern "C" fn learn_step_deltanet(
    k_ptr: *const f32,
    v_ptr: *const f32,
    beta: f32,
) -> i32 {
    let dim = DIM;
    if dim == 0 || dim > MAX_DIM || k_ptr.is_null() || v_ptr.is_null() {
        return -1;
    }
    if !beta.is_finite() {
        return -2;
    }
    let k_unit = (&raw mut VEC_K.0) as *mut f32;
    let v_unit = (&raw mut VEC_V.0) as *mut f32;
    if !validate_and_normalize(k_ptr, k_unit, dim)
        || !validate_and_normalize(v_ptr, v_unit, dim)
    {
        return -2;
    }

    let a = (&raw mut STATE_A.0) as *mut f32;
    let u = (&raw mut VEC_U.0) as *mut f32;
    let p = (&raw mut VEC_P.0) as *mut f32;

    matvec_f32(a, k_unit, u, dim);
    let mut i = 0;
    while i < dim {
        *p.add(i) = beta * ((*v_unit.add(i)) - (*u.add(i)));
        i += 1;
    }

    #[cfg(target_arch = "wasm32")]
    {
        let mut r = 0;
        while r < dim {
            let bp_s = *p.add(r);
            let bp = f32x4_splat(bp_s);
            let row = a.add(r * dim);
            let mut col = 0;
            while col + 4 <= dim {
                let va = v128_load(row.add(col) as *const v128);
                let vk = v128_load(k_unit.add(col) as *const v128);
                v128_store(row.add(col) as *mut v128, f32x4_add(va, f32x4_mul(bp, vk)));
                col += 4;
            }
            while col < dim {
                *row.add(col) += bp_s * (*k_unit.add(col));
                col += 1;
            }
            r += 1;
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut r = 0;
        while r < dim {
            let bp_s = *p.add(r);
            let row = a.add(r * dim);
            let mut col = 0;
            while col < dim {
                *row.add(col) += bp_s * (*k_unit.add(col));
                col += 1;
            }
            r += 1;
        }
    }
    0
}

#[no_mangle]
pub unsafe extern "C" fn learn_query(q_ptr: *const f32, out_ptr: *mut f32) -> i32 {
    let dim = DIM;
    if dim == 0 || dim > MAX_DIM || q_ptr.is_null() || out_ptr.is_null() {
        return -1;
    }
    let q_unit = (&raw mut VEC_Q.0) as *mut f32;
    if !validate_and_normalize(q_ptr, q_unit, dim) {
        return -2;
    }
    let a = (&raw const STATE_A.0) as *const f32;
    matvec_f32(a, q_unit, out_ptr, dim);
    0
}
