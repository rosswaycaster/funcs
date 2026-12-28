#![no_std]
#![allow(clippy::missing_safety_doc)]

mod engine;
mod fnc2;
mod math;
mod pltc_v2;
mod simd;

use core::cell::UnsafeCell;
use core::panic::PanicInfo;

use engine::{alloc_scratch, run_decide, run_embed, run_extract_spans, run_forward_tokens, Scratch};
use fnc2::{parse_and_validate, read_f32, read_u32, ParsedFnc2, FLAG_SPAN_HEAD, MAX_OPTS};
use pltc_v2::{parse_and_validate_pltc_v2, ParsedPltcV2, PLTC_V2_MAX_BYTES};

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    loop {}
}

struct SyncCell<T>(UnsafeCell<T>);
unsafe impl<T> Sync for SyncCell<T> {}

// ---------------- Minimal Free-List + Bump Allocator ----------------
const MAX_FREE_BLOCKS: usize = 256;

#[derive(Clone, Copy)]
struct FreeBlock {
    ptr: usize,
    len: usize,
}

struct AllocState {
    initialized: bool,
    heap_pos: usize,
    heap_end: usize,
    free_count: usize,
    free_list: [FreeBlock; MAX_FREE_BLOCKS],
}

static ALLOC: SyncCell<AllocState> = SyncCell(UnsafeCell::new(AllocState {
    initialized: false,
    heap_pos: 0,
    heap_end: 0,
    free_count: 0,
    free_list: [FreeBlock { ptr: 0, len: 0 }; MAX_FREE_BLOCKS],
}));

#[cfg(target_arch = "wasm32")]
extern "C" {
    static __heap_base: u8;
}

#[inline(always)]
fn align_up(v: usize, align: usize) -> usize {
    (v + (align - 1)) & !(align - 1)
}

unsafe fn init_alloc_if_needed(st: &mut AllocState) {
    if !st.initialized {
        #[cfg(target_arch = "wasm32")]
        {
            st.heap_pos = align_up((&__heap_base as *const u8) as usize, 16);
            st.heap_end = core::arch::wasm32::memory_size(0) * 65536;
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            st.heap_pos = 0;
            st.heap_end = 0;
        }
        st.initialized = true;
    }
}

unsafe fn alloc_bytes(len: usize) -> *mut u8 {
    if len == 0 {
        return core::ptr::null_mut();
    }
    let req = align_up(len, 16);
    let st = &mut *ALLOC.0.get();
    init_alloc_if_needed(st);

    for i in 0..st.free_count {
        let b = st.free_list[i];
        if b.len >= req {
            if b.len - req >= 16 {
                st.free_list[i].ptr = b.ptr + req;
                st.free_list[i].len = b.len - req;
            } else {
                st.free_count -= 1;
                st.free_list[i] = st.free_list[st.free_count];
            }
            return b.ptr as *mut u8;
        }
    }

    let new_pos = match st.heap_pos.checked_add(req) {
        Some(v) => v,
        None => return core::ptr::null_mut(),
    };
    if new_pos > st.heap_end {
        #[cfg(target_arch = "wasm32")]
        {
            let pages = (new_pos - st.heap_end + 65535) >> 16;
            if core::arch::wasm32::memory_grow(0, pages) == usize::MAX {
                return core::ptr::null_mut();
            }
            st.heap_end += pages * 65536;
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            return core::ptr::null_mut();
        }
    }
    let ptr = st.heap_pos as *mut u8;
    st.heap_pos = new_pos;
    ptr
}

unsafe fn free_bytes(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let req = align_up(len, 16);
    let addr = ptr as usize;
    let st = &mut *ALLOC.0.get();
    if !st.initialized {
        return;
    }
    if addr + req == st.heap_pos {
        st.heap_pos = addr;
        return;
    }
    if st.free_count < MAX_FREE_BLOCKS {
        st.free_list[st.free_count] = FreeBlock { ptr: addr, len: req };
        st.free_count += 1;
    }
}

struct KernelState {
    model: Option<ParsedFnc2>,
    scratch: Option<Scratch>,
    cartridge_slot_ptr: *mut u8,
    cartridge_slot_cap: usize,
    cartridge: Option<ParsedPltcV2>,
    last_max_diff: f32,
}

static STATE: SyncCell<KernelState> = SyncCell(UnsafeCell::new(KernelState {
    model: None,
    scratch: None,
    cartridge_slot_ptr: core::ptr::null_mut(),
    cartridge_slot_cap: 0,
    cartridge: None,
    last_max_diff: 0.0,
}));

#[no_mangle]
pub unsafe extern "C" fn fnc2_alloc(byte_len: usize) -> *mut u8 {
    alloc_bytes(byte_len)
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_free(ptr: *mut u8, byte_len: usize) {
    free_bytes(ptr, byte_len);
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_init(ptr: *const u8, byte_len: usize) -> i32 {
    let parsed = match parse_and_validate(ptr, byte_len) {
        Ok(m) => m,
        Err(code) => return code,
    };
    let sc = match alloc_scratch(&parsed, |len| alloc_bytes(len)) {
        Ok(s) => s,
        Err(code) => return code,
    };
    let st = &mut *STATE.0.get();
    if st.cartridge_slot_ptr.is_null() {
        let slot = alloc_bytes(PLTC_V2_MAX_BYTES);
        if slot.is_null() {
            return -13;
        }
        st.cartridge_slot_ptr = slot;
        st.cartridge_slot_cap = PLTC_V2_MAX_BYTES;
    }
    st.model = Some(parsed);
    st.scratch = Some(sc);
    st.cartridge = None;
    st.last_max_diff = 0.0;
    0
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_load_cartridge(ptr: *const u8, len: usize) -> i32 {
    let st = &mut *STATE.0.get();
    let model = match st.model.as_ref() {
        Some(m) => m,
        None => return -11,
    };
    if (model.header.flags & FLAG_SPAN_HEAD) == 0 {
        return -12;
    }
    if st.cartridge_slot_ptr.is_null() || st.cartridge_slot_cap < PLTC_V2_MAX_BYTES {
        return -13;
    }
    let parsed = match parse_and_validate_pltc_v2(
        ptr,
        len,
        st.cartridge_slot_ptr as *const u8,
        model.header.hidden_dim,
        model.header.head_hidden,
    ) {
        Ok(c) => c,
        Err(code) => return code,
    };
    core::ptr::copy_nonoverlapping(ptr, st.cartridge_slot_ptr, len);
    st.cartridge = Some(parsed);
    0
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_unload_cartridge() -> i32 {
    let st = &mut *STATE.0.get();
    st.cartridge = None;
    0
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_cartridge_active() -> i32 {
    let st = &*STATE.0.get();
    if st.cartridge.is_some() { 1 } else { 0 }
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_decide(
    ids_ptr: *const u32,
    seq_len: usize,
    opt_pos_ptr: *const u32,
    num_opts: usize,
    loops_override: usize,
    halt_eps: f32,
    out_ptr: *mut f32,
) -> i32 {
    if ids_ptr.is_null() || opt_pos_ptr.is_null() || out_ptr.is_null() {
        return -10;
    }
    let st = &mut *STATE.0.get();
    let (model, sc) = match (st.model.as_ref(), st.scratch.as_mut()) {
        (Some(m), Some(s)) => (m, s),
        _ => return -11,
    };
    let tokens = core::slice::from_raw_parts(ids_ptr, seq_len);
    let opt_pos = core::slice::from_raw_parts(opt_pos_ptr, num_opts);
    let out = core::slice::from_raw_parts_mut(out_ptr, 128);
    match run_decide(model, sc, tokens, opt_pos, loops_override, halt_eps, out) {
        Ok(()) => 0,
        Err(code) => code,
    }
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_embed(
    ids_ptr: *const u32,
    seq_len: usize,
    pooling_mode: u32,
    out_ptr: *mut f32,
) -> i32 {
    if ids_ptr.is_null() || out_ptr.is_null() {
        return -10;
    }
    let st = &mut *STATE.0.get();
    let (model, sc) = match (st.model.as_ref(), st.scratch.as_mut()) {
        (Some(m), Some(s)) => (m, s),
        _ => return -11,
    };
    let tokens = core::slice::from_raw_parts(ids_ptr, seq_len);
    let out = core::slice::from_raw_parts_mut(out_ptr, model.header.hidden_dim);
    match run_embed(model, sc, tokens, pooling_mode, out) {
        Ok(()) => 0,
        Err(code) => code,
    }
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_forward_tokens(
    ids_ptr: *const u32,
    ttype_ptr: *const u32,
    seq_len: usize,
    out_h_ptr: *mut f32,
) -> i32 {
    if ids_ptr.is_null() || out_h_ptr.is_null() {
        return -10;
    }
    let st = &mut *STATE.0.get();
    let (model, sc) = match (st.model.as_ref(), st.scratch.as_mut()) {
        (Some(m), Some(s)) => (m, s),
        _ => return -11,
    };
    let tokens = core::slice::from_raw_parts(ids_ptr, seq_len);
    let ttype_opt = if ttype_ptr.is_null() {
        None
    } else {
        Some(core::slice::from_raw_parts(ttype_ptr, seq_len))
    };
    let out_h = core::slice::from_raw_parts_mut(out_h_ptr, seq_len * model.header.hidden_dim);
    match run_forward_tokens(model, sc, tokens, ttype_opt, out_h) {
        Ok(n) => n as i32,
        Err(code) => code,
    }
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_extract_spans(
    ids_ptr: *const u32,
    ttype_ptr: *const u32,
    seq_len: usize,
    fld_pos_ptr: *const u32,
    num_flds: usize,
    text_start: usize,
    text_end: usize,
    max_width: usize,
    top_k: usize,
    max_cands: usize,
    out_ptr: *mut f32,
    out_cap_f32: usize,
) -> i32 {
    if ids_ptr.is_null() || fld_pos_ptr.is_null() || out_ptr.is_null() {
        return -10;
    }
    let st = &mut *STATE.0.get();
    let (model, sc) = match (st.model.as_ref(), st.scratch.as_mut()) {
        (Some(m), Some(s)) => (m, s),
        _ => return -11,
    };
    let tokens = core::slice::from_raw_parts(ids_ptr, seq_len);
    let ttype_opt = if ttype_ptr.is_null() {
        None
    } else {
        Some(core::slice::from_raw_parts(ttype_ptr, seq_len))
    };
    let fld_pos = core::slice::from_raw_parts(fld_pos_ptr, num_flds);
    let out = core::slice::from_raw_parts_mut(out_ptr, out_cap_f32);
    match run_extract_spans(
        model, sc, tokens, ttype_opt, fld_pos, text_start, text_end, max_width, top_k, max_cands, out,
        st.cartridge.as_ref(),
    ) {
        Ok(written) => written as i32,
        Err(code) => code,
    }
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_hidden_dim() -> usize {
    let st = &*STATE.0.get();
    match st.model.as_ref() {
        Some(m) => m.header.hidden_dim,
        None => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_verify_golden() -> i32 {
    let st = &mut *STATE.0.get();
    let (model, sc) = match (st.model.as_ref(), st.scratch.as_mut()) {
        (Some(m), Some(s)) => (m, s),
        _ => return -11,
    };
    if model.header.golden_count == 0 || model.header.golden_offset == 0 {
        return -30;
    }
    if (model.header.flags & FLAG_SPAN_HEAD) != 0 {
        let buf = core::slice::from_raw_parts(model.base_ptr, model.byte_len);
        let mut off = model.header.golden_offset;
        let mut max_diff = 0.0f32;
        let max_s = model.header.max_seq_len;
        let ttype_bytes = match max_s.checked_mul(4) {
            Some(b) => b,
            None => return -32,
        };

        let ttype_tmp = alloc_bytes(ttype_bytes) as *mut u32;
        let fld_tmp = alloc_bytes(64 * 4) as *mut u32;
        if ttype_tmp.is_null() || fld_tmp.is_null() {
            if !ttype_tmp.is_null() { free_bytes(ttype_tmp as *mut u8, ttype_bytes); }
            if !fld_tmp.is_null() { free_bytes(fld_tmp as *mut u8, 64 * 4); }
            return -13;
        }

        for _ in 0..model.header.golden_count {
            if off + 32 > buf.len() {
                free_bytes(ttype_tmp as *mut u8, ttype_bytes);
                free_bytes(fld_tmp as *mut u8, 64 * 4);
                return -31;
            }
            let seq_len = read_u32(buf, off) as usize;
            let num_flds = read_u32(buf, off + 4) as usize;
            let text_start = read_u32(buf, off + 8) as usize;
            let text_end = read_u32(buf, off + 12) as usize;
            let max_width = read_u32(buf, off + 16) as usize;
            let top_k = read_u32(buf, off + 20) as usize;
            let max_cands = read_u32(buf, off + 24) as usize;
            let out_len = read_u32(buf, off + 28) as usize;
            off += 32;

            let needed_bytes = seq_len
                .checked_add(seq_len)
                .and_then(|v| v.checked_add(num_flds))
                .and_then(|v| v.checked_add(out_len))
                .and_then(|v| v.checked_mul(4));
            let out_bytes = out_len.checked_mul(4);
            let (needed_bytes, out_bytes) = match (needed_bytes, out_bytes) {
                (Some(n), Some(o)) if off.checked_add(n).is_some() => (n, o),
                _ => {
                    free_bytes(ttype_tmp as *mut u8, ttype_bytes);
                    free_bytes(fld_tmp as *mut u8, 64 * 4);
                    return -32;
                }
            };
            if seq_len == 0 || seq_len > max_s || num_flds == 0 || num_flds > 64 || out_len < 2 || off + needed_bytes > buf.len() {
                free_bytes(ttype_tmp as *mut u8, ttype_bytes);
                free_bytes(fld_tmp as *mut u8, 64 * 4);
                return -32;
            }

            for i in 0..seq_len {
                *sc.tok_tmp.add(i) = read_u32(buf, off + i * 4);
            }
            off += seq_len * 4;
            for i in 0..seq_len {
                *ttype_tmp.add(i) = read_u32(buf, off + i * 4);
            }
            off += seq_len * 4;
            for i in 0..num_flds {
                *fld_tmp.add(i) = read_u32(buf, off + i * 4);
            }
            off += num_flds * 4;

            let out_ptr = alloc_bytes(out_bytes) as *mut f32;
            if out_ptr.is_null() {
                free_bytes(ttype_tmp as *mut u8, ttype_bytes);
                free_bytes(fld_tmp as *mut u8, 64 * 4);
                return -13;
            }

            let tok_slice = core::slice::from_raw_parts(sc.tok_tmp, seq_len);
            let tt_slice = core::slice::from_raw_parts(ttype_tmp, seq_len);
            let fld_slice = core::slice::from_raw_parts(fld_tmp, num_flds);
            let out_slice = core::slice::from_raw_parts_mut(out_ptr, out_len);

            let res = run_extract_spans(
                model, sc, tok_slice, Some(tt_slice), fld_slice, text_start, text_end, max_width, top_k, max_cands, out_slice,
                None,
            );
            let written = match res {
                Ok(w) => w,
                Err(code) => {
                    free_bytes(out_ptr as *mut u8, out_bytes);
                    free_bytes(ttype_tmp as *mut u8, ttype_bytes);
                    free_bytes(fld_tmp as *mut u8, 64 * 4);
                    return code;
                }
            };
            if written != out_len {
                free_bytes(out_ptr as *mut u8, out_bytes);
                free_bytes(ttype_tmp as *mut u8, ttype_bytes);
                free_bytes(fld_tmp as *mut u8, 64 * 4);
                return -32;
            }
            for i in 0..out_len {
                let exp = read_f32(buf, off + i * 4);
                let d = (out_slice[i] - exp).abs();
                if d > max_diff { max_diff = d; }
            }
            off += out_bytes;
            free_bytes(out_ptr as *mut u8, out_bytes);
        }

        free_bytes(ttype_tmp as *mut u8, ttype_bytes);
        free_bytes(fld_tmp as *mut u8, 64 * 4);
        st.last_max_diff = max_diff;
        return if max_diff <= 5.0e-3 { 0 } else { -33 };
    }
    let buf = core::slice::from_raw_parts(model.base_ptr, model.byte_len);
    let mut off = model.header.golden_offset;
    let mut max_diff = 0.0f32;
    let mut out = [0.0f32; 128];

    for _ in 0..model.header.golden_count {
        if off + 16 > buf.len() {
            return -31;
        }
        let seq_len = read_u32(buf, off) as usize;
        let num_opts = read_u32(buf, off + 4) as usize;
        let loops_used = read_u32(buf, off + 8) as usize;
        off += 16;
        let needed = (seq_len + num_opts + (num_opts + 1) + 1 + 8) * 4;
        if seq_len == 0 || seq_len > model.header.max_seq_len || num_opts == 0 || num_opts > MAX_OPTS || off + needed > buf.len() {
            return -32;
        }
        for i in 0..seq_len {
            *sc.tok_tmp.add(i) = read_u32(buf, off + i * 4);
        }
        off += seq_len * 4;
        for i in 0..num_opts {
            *sc.pos_tmp.add(i) = read_u32(buf, off + i * 4);
        }
        off += num_opts * 4;

        let tok_slice = core::slice::from_raw_parts(sc.tok_tmp, seq_len);
        let pos_slice = core::slice::from_raw_parts(sc.pos_tmp, num_opts);
        if let Err(code) = run_decide(model, sc, tok_slice, pos_slice, loops_used, 0.0, &mut out) {
            return code;
        }

        for i in 0..num_opts {
            let exp = read_f32(buf, off + i * 4);
            let d = (out[4 + i] - exp).abs();
            if d > max_diff { max_diff = d; }
        }
        let exp_none = read_f32(buf, off + num_opts * 4);
        let dn = (out[3] - exp_none).abs();
        if dn > max_diff { max_diff = dn; }
        off += (num_opts + 1) * 4;

        let exp_fp = read_f32(buf, off);
        let dfp = (out[2] - exp_fp).abs();
        if dfp > max_diff { max_diff = dfp; }
        off += 4;

        for i in 0..8 {
            let ez = read_f32(buf, off + i * 4);
            let dz = (out[76 + i] - ez).abs();
            if dz > max_diff { max_diff = dz; }
        }
        off += 32;
    }

    st.last_max_diff = max_diff;
    if max_diff <= 1.0e-4 { 0 } else { -33 }
}

#[no_mangle]
pub unsafe extern "C" fn fnc2_last_golden_diff() -> f32 {
    (*STATE.0.get()).last_max_diff
}
