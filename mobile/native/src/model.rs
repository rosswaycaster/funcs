// The native owner keeps every backing allocation alive for its parsed views.
// No WASM heap, global model slot or mutable state shared between sessions.
use crate::{engine, fnc2, pltc_v2};

pub struct Model {
    parsed: fnc2::ParsedFnc2,
    scratch: engine::Scratch,
    cartridge: Option<pltc_v2::ParsedPltcV2>,
    weights: Vec<u8>,
    _workspace: Box<[u128]>,
    cartridge_bytes: Vec<u8>,
    output: Vec<f32>,
}

impl Model {
    pub fn new(weights: Vec<u8>) -> Result<Self, i32> {
        if !(weights.as_ptr() as usize).is_multiple_of(4) {
            return Err(-10);
        }
        // SAFETY: The manifest digest is checked before construction. The immutable
        // Vec owns the aligned bytes and its backing allocation never moves.
        let parsed = unsafe { fnc2::parse_and_validate(weights.as_ptr(), weights.len())? };
        let mut workspace = Box::default();
        let scratch = unsafe {
            engine::alloc_scratch(&parsed, |bytes| {
                workspace = vec![0u128; bytes.div_ceil(16)].into_boxed_slice();
                workspace.as_mut_ptr().cast()
            })?
        };
        let c = engine::MAX_SPAN_CANDS;
        let f = engine::MAX_SPAN_FLDS;
        Ok(Self {
            weights,
            parsed,
            scratch,
            cartridge: None,
            _workspace: workspace,
            cartridge_bytes: vec![],
            output: vec![0.; 2 + c * (8 + f + c) + f],
        })
    }

    pub fn header(&self) -> &[u8] {
        &self.weights[..96]
    }

    pub fn load(&mut self, bytes: Vec<u8>) -> Result<(), i32> {
        if !(bytes.as_ptr() as usize).is_multiple_of(4) {
            return Err(-10);
        }
        let h = &self.parsed.header;
        let parsed = unsafe {
            pltc_v2::parse_and_validate_pltc_v2(
                bytes.as_ptr(),
                bytes.len(),
                bytes.as_ptr(),
                h.hidden_dim,
                h.head_hidden,
            )?
        };
        self.cartridge = Some(parsed);
        self.cartridge_bytes = bytes;
        Ok(())
    }

    pub fn embed(&mut self, ids: &[u32], cls: bool) -> Result<Vec<f32>, i32> {
        let mut out = vec![0.; self.parsed.header.hidden_dim];
        unsafe { engine::run_embed(&self.parsed, &mut self.scratch, ids, cls as u32, &mut out)? };
        Ok(out)
    }

    pub fn decide(
        &mut self,
        ids: &[u32],
        positions: &[u32],
        loops: usize,
        eps: f32,
    ) -> Result<Vec<f32>, i32> {
        let mut out = vec![0.; 128];
        unsafe {
            engine::run_decide(
                &self.parsed,
                &mut self.scratch,
                ids,
                positions,
                loops,
                eps,
                &mut out,
            )?
        };
        Ok(out)
    }

    pub fn spans(
        &mut self,
        ids: &[u32],
        types: &[u32],
        fields: &[u32],
        params: &[u32],
    ) -> Result<Vec<f32>, i32> {
        let &[start, end, width, top, limit] = params else {
            return Err(-24);
        };
        let types = (!types.is_empty()).then_some(types);
        let n = unsafe {
            engine::run_extract_spans(
                &self.parsed,
                &mut self.scratch,
                ids,
                types,
                fields,
                start as usize,
                end as usize,
                width as usize,
                top as usize,
                limit as usize,
                &mut self.output,
                self.cartridge.as_ref(),
            )?
        };
        Ok(self.output[..n].to_vec())
    }
}
