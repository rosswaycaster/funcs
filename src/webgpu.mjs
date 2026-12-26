// End-to-End WebGPU WGSL Compute Shader Engine for `ettin-17m`, `ettin-32m`, and `ettin-68m`.
// Uploads quantized weights once at init into persistent GPU buffers, reuses pre-allocated
// activation buffers and bind groups, and submits 2 batched passes per extractSpansRawAsync call.
// Browser-safe ESM (zero top-level node:* imports).

import { buildTokenizer } from './fnc2.mjs'
import { parseCalibration, softmax4 } from './guard.mjs'
import { l2NormalizeInPlace, loadAssetBytes, sigmoid } from './utils.mjs'

const MAX_CANDIDATES = 256
const MAX_FIELDS = 64
const FLAG_SPAN_HEAD = 0x40
const FLAG_SPAN_V2 = 0x100

const BUFFER_USAGE = globalThis.GPUBufferUsage ?? {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080
}

const MAP_READ = globalThis.GPUMapMode?.READ ?? 0x0001

/**
 * Returns true if the WebGPU API is available in the given navigator object.
 */
export function hasWebGPU(navigatorObj = globalThis.navigator) {
  return Boolean(
    navigatorObj &&
      typeof navigatorObj.gpu === 'object' &&
      typeof navigatorObj.gpu.requestAdapter === 'function'
  )
}

// ---------------- Shared WGSL Helpers ----------------

const WGSL_HELPERS = /* wgsl */ `
fn f16_to_f32(h: u32) -> f32 {
  let sign = (h & 0x8000u) << 16u;
  let exp = (h >> 10u) & 0x1Fu;
  let frac = h & 0x03FFu;
  var bits: u32 = 0u;
  if (exp == 0u) {
    if (frac == 0u) {
      bits = sign;
    } else {
      var mant: u32 = frac;
      var unbiased_exp: u32 = 113u;
      for (var k: u32 = 0u; k < 11u; k = k + 1u) {
        if ((mant & 0x0400u) != 0u) { break; }
        mant = mant << 1u;
        unbiased_exp = unbiased_exp - 1u;
      }
      mant = mant & 0x03FFu;
      bits = sign | (unbiased_exp << 23u) | (mant << 13u);
    }
  } else if (exp == 0x1Fu) {
    if (frac == 0u) {
      bits = sign | 0x7F800000u;
    } else {
      bits = 0u;
    }
  } else {
    let unbiased_exp = exp + 112u;
    bits = sign | (unbiased_exp << 23u) | (frac << 13u);
  }
  return bitcast<f32>(bits);
}

fn erf_approx(x: f32) -> f32 {
  let sign = select(1.0, -1.0, x < 0.0);
  let ax = abs(x);
  if (ax > 5.5) { return sign; }
  let t = 1.0 / (1.0 + 0.3275911 * ax);
  let poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  let y = 1.0 - poly * exp(-ax * ax);
  return sign * y;
}

fn gelu_erf(x: f32) -> f32 {
  return 0.5 * x * (1.0 + erf_approx(x * 0.7071067811865475));
}

struct RuntimeParams {
  seq_len: u32,
  num_flds: u32,
  num_cands: u32,
  pad_id: u32,
  hidden_dim: u32,
  inter_dim: u32,
  num_heads: u32,
  head_dim: u32,
  head_hidden: u32,
  norm_eps: f32,
  cal_none_bias: f32,
  inv_sqrt_h: f32,
};

struct OpParams {
  rows: u32,
  cols: u32,
  dtype: u32,
  flag: u32,
};
`

const WGSL_EMBED_LOOKUP = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<uniform> op: OpParams;
@group(0) @binding(2) var<storage, read> ids_buf: array<u32>;
@group(0) @binding(3) var<storage, read> emb_data: array<u32>;
@group(0) @binding(4) var<storage, read> emb_scales: array<u32>;
@group(0) @binding(5) var<storage, read_write> out_x: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(workgroup_id) wg_id: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let c = wg_id.x * 64u + lid.x;
  let t = wg_id.y;
  if (t >= rt.seq_len || c >= op.cols) { return; }
  let tid = ids_buf[t];
  var val: f32 = 0.0;
  if (op.dtype == 1u) {
    let group_idx = c >> 6u;
    let groups_per_row = op.cols >> 6u;
    let scale_idx = tid * groups_per_row + group_idx;
    let scale_word = emb_scales[scale_idx >> 1u];
    let h16 = (scale_word >> ((scale_idx & 1u) * 16u)) & 0xFFFFu;
    let scale = f16_to_f32(h16);
    let byte_idx = tid * (op.cols >> 1u) + (c >> 1u);
    let word = emb_data[byte_idx >> 2u];
    let nibble = (word >> ((byte_idx & 3u) * 8u + (c & 1u) * 4u)) & 0xFu;
    val = f32(i32(nibble) - 8) * scale;
  } else if (op.dtype == 2u) {
    let scale = bitcast<f32>(emb_scales[tid]);
    let byte_idx = tid * op.cols + c;
    let word = emb_data[byte_idx >> 2u];
    let signed_byte = extractBits(i32(word), (byte_idx & 3u) * 8u, 8u);
    val = f32(signed_byte) * scale;
  } else {
    val = bitcast<f32>(emb_data[tid * op.cols + c]);
  }
  out_x[t * op.cols + c] = val;
}
`

const WGSL_LAYERNORM = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<uniform> op: OpParams;
@group(0) @binding(2) var<storage, read> x_in: array<f32>;
@group(0) @binding(3) var<storage, read> gamma: array<f32>;
@group(0) @binding(4) var<storage, read_write> y_out: array<f32>;

var<workgroup> smem: array<f32, 64>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(workgroup_id) wg_id: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let t = wg_id.x;
  let d = op.cols;
  let lane = lid.x;

  var partial: f32 = 0.0;
  if (t < rt.seq_len) {
    for (var c: u32 = lane; c < d; c = c + 64u) {
      partial = partial + x_in[t * d + c];
    }
  }
  smem[lane] = partial;
  workgroupBarrier();
  for (var stride: u32 = 32u; stride > 0u; stride = stride >> 1u) {
    if (lane < stride) { smem[lane] = smem[lane] + smem[lane + stride]; }
    workgroupBarrier();
  }
  let mean = smem[0] / f32(d);
  workgroupBarrier();

  var var_part: f32 = 0.0;
  if (t < rt.seq_len) {
    for (var c: u32 = lane; c < d; c = c + 64u) {
      let diff = x_in[t * d + c] - mean;
      var_part = var_part + diff * diff;
    }
  }
  smem[lane] = var_part;
  workgroupBarrier();
  for (var stride: u32 = 32u; stride > 0u; stride = stride >> 1u) {
    if (lane < stride) { smem[lane] = smem[lane] + smem[lane + stride]; }
    workgroupBarrier();
  }
  let inv_std = inverseSqrt(smem[0] / f32(d) + rt.norm_eps);
  workgroupBarrier();

  if (t < rt.seq_len) {
    for (var c: u32 = lane; c < d; c = c + 64u) {
      y_out[t * d + c] = (x_in[t * d + c] - mean) * inv_std * gamma[c];
    }
  }
}
`

const WGSL_MATMUL = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<uniform> op: OpParams;
@group(0) @binding(2) var<storage, read> x_buf: array<f32>;
@group(0) @binding(3) var<storage, read> w_data: array<u32>;
@group(0) @binding(4) var<storage, read> w_scales: array<u32>;
@group(0) @binding(5) var<storage, read_write> y_buf: array<f32>;

var<workgroup> x_tile: array<f32, 64>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(workgroup_id) wg_id: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let r = wg_id.x * 64u + lid.x;
  let t = wg_id.y;
  let n_rows = select(rt.seq_len, rt.num_cands, op.flag >= 2u);
  let valid_t = t < n_rows;
  let valid_r = r < op.rows;
  let is_active = valid_t && valid_r;

  var acc: f32 = 0.0;
  let groups = op.cols >> 6u;
  let words4_row = op.cols >> 2u;
  let words8_row = op.cols >> 3u;

  for (var c_base: u32 = 0u; c_base < op.cols; c_base = c_base + 64u) {
    if (valid_t && (c_base + lid.x) < op.cols) {
      x_tile[lid.x] = x_buf[t * op.cols + c_base + lid.x];
    } else {
      x_tile[lid.x] = 0.0;
    }
    workgroupBarrier();

    if (is_active) {
      if (op.dtype == 1u) {
        let g = c_base >> 6u;
        let scale_idx = r * groups + g;
        let h16 = (w_scales[scale_idx >> 1u] >> ((scale_idx & 1u) * 16u)) & 0xFFFFu;
        let scale = f16_to_f32(h16);
        let w_base = r * words8_row + g * 8u;
        var gsum: f32 = 0.0;
        for (var u: u32 = 0u; u < 8u; u = u + 1u) {
          let packed = w_data[w_base + u];
          let xb = u * 8u;
          for (var k: u32 = 0u; k < 8u; k = k + 1u) {
            gsum = gsum + f32(i32((packed >> (k * 4u)) & 0xFu) - 8) * x_tile[xb + k];
          }
        }
        acc = acc + gsum * scale;
      } else if (op.dtype == 2u) {
        let w_base = r * words4_row + (c_base >> 2u);
        var gsum: f32 = 0.0;
        for (var u: u32 = 0u; u < 16u; u = u + 1u) {
          let packed = i32(w_data[w_base + u]);
          let xb = u * 4u;
          for (var k: u32 = 0u; k < 4u; k = k + 1u) {
            gsum = gsum + f32(extractBits(packed, k * 8u, 8u)) * x_tile[xb + k];
          }
        }
        acc = acc + gsum;
      } else {
        let w_base = r * op.cols + c_base;
        for (var k: u32 = 0u; k < 64u; k = k + 1u) {
          acc = acc + x_tile[k] * bitcast<f32>(w_data[w_base + k]);
        }
      }
    }
    workgroupBarrier();
  }

  if (is_active) {
    if (op.dtype == 2u) {
      acc = acc * bitcast<f32>(w_scales[r]);
    }
    let out_idx = t * op.rows + r;
    if ((op.flag & 1u) == 1u) {
      y_buf[out_idx] = y_buf[out_idx] + acc;
    } else {
      y_buf[out_idx] = acc;
    }
  }
}
`

const WGSL_ROPE_INPLACE = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<storage, read> rope_cos: array<f32>;
@group(0) @binding(2) var<storage, read> rope_sin: array<f32>;
@group(0) @binding(3) var<storage, read_write> qkv_buf: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let half = rt.head_dim >> 1u;
  let total = rt.seq_len * rt.num_heads * half;
  let idx = gid.x;
  if (idx >= total) { return; }

  let j = idx % half;
  let tmp = idx / half;
  let h = tmp % rt.num_heads;
  let t = tmp / rt.num_heads;

  let cos_v = rope_cos[t * half + j];
  let sin_v = rope_sin[t * half + j];
  let d = rt.hidden_dim;
  let q_off = t * 3u * d + h * rt.head_dim;
  let k_off = q_off + d;

  let q1 = qkv_buf[q_off + j];
  let q2 = qkv_buf[q_off + j + half];
  qkv_buf[q_off + j] = q1 * cos_v - q2 * sin_v;
  qkv_buf[q_off + j + half] = q2 * cos_v + q1 * sin_v;

  let k1 = qkv_buf[k_off + j];
  let k2 = qkv_buf[k_off + j + half];
  qkv_buf[k_off + j] = k1 * cos_v - k2 * sin_v;
  qkv_buf[k_off + j + half] = k2 * cos_v + k1 * sin_v;
}
`

const WGSL_MHA_ATTN = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<uniform> op: OpParams;
@group(0) @binding(2) var<storage, read> ids_buf: array<u32>;
@group(0) @binding(3) var<storage, read> qkv_buf: array<f32>;
@group(0) @binding(4) var<storage, read_write> attn_out: array<f32>;

var<workgroup> q_shared: array<f32, 64>;
var<workgroup> scores: array<f32, 512>;
var<workgroup> red: array<f32, 64>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(workgroup_id) wg_id: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let t = wg_id.x;
  let h = wg_id.y;
  let lane = lid.x;
  let S = rt.seq_len;
  let d = rt.hidden_dim;
  let hd = rt.head_dim;
  let is_global = op.flag == 1u;
  let half_win = op.cols;
  let attn_scale = inverseSqrt(f32(hd));

  if (t < S && lane < hd) {
    q_shared[lane] = qkv_buf[t * 3u * d + h * hd + lane];
  } else {
    q_shared[lane] = 0.0;
  }
  workgroupBarrier();

  if (t < S) {
    for (var j: u32 = lane; j < S; j = j + 64u) {
      let dist = select(j - t, t - j, t >= j);
      if (ids_buf[j] == rt.pad_id || (!is_global && dist > half_win)) {
        scores[j] = -1.0e9;
      } else {
        let k_off = j * 3u * d + d + h * hd;
        var dot_v: f32 = 0.0;
        for (var k: u32 = 0u; k < hd; k = k + 1u) {
          dot_v = dot_v + q_shared[k] * qkv_buf[k_off + k];
        }
        scores[j] = dot_v * attn_scale;
      }
    }
  }
  workgroupBarrier();

  var local_max: f32 = -1.0e30;
  if (t < S) {
    for (var j: u32 = lane; j < S; j = j + 64u) {
      local_max = max(local_max, scores[j]);
    }
  }
  red[lane] = local_max;
  workgroupBarrier();
  for (var stride: u32 = 32u; stride > 0u; stride = stride >> 1u) {
    if (lane < stride) { red[lane] = max(red[lane], red[lane + stride]); }
    workgroupBarrier();
  }
  let max_score = red[0];
  workgroupBarrier();

  var local_sum: f32 = 0.0;
  if (t < S) {
    for (var j: u32 = lane; j < S; j = j + 64u) {
      let exp_v = exp(scores[j] - max_score);
      scores[j] = exp_v;
      local_sum = local_sum + exp_v;
    }
  }
  red[lane] = local_sum;
  workgroupBarrier();
  for (var stride: u32 = 32u; stride > 0u; stride = stride >> 1u) {
    if (lane < stride) { red[lane] = red[lane] + red[lane + stride]; }
    workgroupBarrier();
  }
  let inv_sum = select(0.0, 1.0 / red[0], red[0] > 0.0);
  workgroupBarrier();

  if (t < S && lane < hd) {
    var out_v: f32 = 0.0;
    for (var j: u32 = 0u; j < S; j = j + 1u) {
      let prob = scores[j] * inv_sum;
      if (prob > 0.0) {
        out_v = out_v + prob * qkv_buf[j * 3u * d + 2u * d + h * hd + lane];
      }
    }
    attn_out[t * d + h * hd + lane] = out_v;
  }
}
`

const WGSL_GEGLU = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<storage, read> mlp_in: array<f32>;
@group(0) @binding(2) var<storage, read_write> mlp_act: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let inter = rt.inter_dim;
  let total = rt.seq_len * inter;
  if (idx >= total) { return; }
  let t = idx / inter;
  let j = idx - t * inter;
  let base = t * 2u * inter;
  mlp_act[idx] = gelu_erf(mlp_in[base + j]) * mlp_in[base + inter + j];
}
`

const WGSL_SPAN_BOUNDARY = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<storage, read> h_tok: array<f32>;
@group(0) @binding(2) var<storage, read> w_start: array<f32>;
@group(0) @binding(3) var<storage, read> w_end: array<f32>;
@group(0) @binding(4) var<storage, read> biases: array<f32>;
@group(0) @binding(5) var<storage, read_write> out_logits: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let t = gid.x;
  if (t >= rt.seq_len) { return; }
  let d = rt.hidden_dim;
  let h_off = t * d;
  var acc_start: f32 = biases[0];
  var acc_end: f32 = biases[1];
  for (var k: u32 = 0u; k < d; k = k + 1u) {
    let hv = h_tok[h_off + k];
    acc_start = acc_start + hv * w_start[k];
    acc_end = acc_end + hv * w_end[k];
  }
  out_logits[t] = acc_start;
  out_logits[512u + t] = acc_end;
}
`

const WGSL_FIELD_PROJ = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<uniform> op: OpParams;
@group(0) @binding(2) var<storage, read> h_tok: array<f32>;
@group(0) @binding(3) var<storage, read> fld_pos: array<u32>;
@group(0) @binding(4) var<storage, read> w_data: array<u32>;
@group(0) @binding(5) var<storage, read> w_scales: array<u32>;
@group(0) @binding(6) var<storage, read> b_vec: array<f32>;
@group(0) @binding(7) var<storage, read_write> q_f_out: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let H = rt.head_hidden;
  let total = rt.num_flds * H;
  if (idx >= total) { return; }
  let f = idx / H;
  let r = idx - f * H;
  let fp = fld_pos[f];
  let d = rt.hidden_dim;
  let h_off = fp * d;
  var acc: f32 = 0.0;
  if (op.dtype == 2u) {
    let words4 = d >> 2u;
    let w_base = r * words4;
    for (var u: u32 = 0u; u < words4; u = u + 1u) {
      let packed = i32(w_data[w_base + u]);
      let c = u * 4u;
      for (var k: u32 = 0u; k < 4u; k = k + 1u) {
        acc = acc + f32(extractBits(packed, k * 8u, 8u)) * h_tok[h_off + c + k];
      }
    }
    acc = acc * bitcast<f32>(w_scales[r]);
  } else {
    let w_base = r * d;
    for (var c: u32 = 0u; c < d; c = c + 1u) {
      acc = acc + bitcast<f32>(w_data[w_base + c]) * h_tok[h_off + c];
    }
  }
  q_f_out[idx] = acc + b_vec[r];
}
`

const WGSL_PRESENCE = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<uniform> op: OpParams;
@group(0) @binding(2) var<storage, read> h_tok: array<f32>;
@group(0) @binding(3) var<storage, read> fld_pos: array<u32>;
@group(0) @binding(4) var<storage, read> pw1_data: array<u32>;
@group(0) @binding(5) var<storage, read> pw1_scales: array<u32>;
@group(0) @binding(6) var<storage, read> p_meta: array<f32>;
@group(0) @binding(7) var<storage, read_write> out_pres: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let f = gid.x;
  if (f >= rt.num_flds) { return; }
  let d = rt.hidden_dim;
  let H = rt.head_hidden;
  let fp = fld_pos[f];
  let h_off = fp * d;
  var total_out: f32 = p_meta[2u * H];
  let cols = 2u * d;
  for (var r: u32 = 0u; r < H; r = r + 1u) {
    var acc: f32 = 0.0;
    if (op.dtype == 2u) {
      let w_base = r * (cols >> 2u);
      let half4 = d >> 2u;
      for (var u: u32 = 0u; u < half4; u = u + 1u) {
        let p1 = i32(pw1_data[w_base + u]);
        let p2 = i32(pw1_data[w_base + half4 + u]);
        let c = u * 4u;
        for (var k: u32 = 0u; k < 4u; k = k + 1u) {
          acc = acc + f32(extractBits(p1, k * 8u, 8u)) * h_tok[h_off + c + k]
                    + f32(extractBits(p2, k * 8u, 8u)) * h_tok[c + k];
        }
      }
      acc = acc * bitcast<f32>(pw1_scales[r]);
    } else {
      let w_base = r * cols;
      for (var c: u32 = 0u; c < d; c = c + 1u) {
        acc = acc + bitcast<f32>(pw1_data[w_base + c]) * h_tok[h_off + c]
                  + bitcast<f32>(pw1_data[w_base + d + c]) * h_tok[c];
      }
    }
    let h1 = gelu_erf(acc + p_meta[r]);
    total_out = total_out + h1 * p_meta[H + r];
  }
  out_pres[1024u + f] = total_out;
}
`

const WGSL_SPAN_BUILD_FEAT = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<storage, read> h_tok: array<f32>;
@group(0) @binding(2) var<storage, read> cand_ij: array<u32>;
@group(0) @binding(3) var<storage, read_write> cand_feat: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(workgroup_id) wg_id: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let k = wg_id.x * 64u + lid.x;
  let c = wg_id.y;
  let d = rt.hidden_dim;
  if (c >= rt.num_cands || k >= d) { return; }
  let i = cand_ij[c * 2u];
  let j = cand_ij[c * 2u + 1u];
  let out_base = c * 3u * d;
  cand_feat[out_base + k] = h_tok[i * d + k];
  cand_feat[out_base + d + k] = h_tok[j * d + k];
  var sum_v: f32 = 0.0;
  for (var t: u32 = i; t <= j; t = t + 1u) {
    sum_v = sum_v + h_tok[t * d + k];
  }
  cand_feat[out_base + 2u * d + k] = sum_v / f32(j - i + 1u);
}
`

const WGSL_ADD_BIAS_OPT_GELU = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<uniform> op: OpParams;
@group(0) @binding(2) var<storage, read> bias_vec: array<f32>;
@group(0) @binding(3) var<storage, read_write> data_buf: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let cols = op.cols;
  let total = rt.num_cands * cols;
  if (idx >= total) { return; }
  let val = data_buf[idx] + bias_vec[idx % cols];
  data_buf[idx] = select(val, gelu_erf(val), op.flag == 1u);
}
`

const WGSL_SPAN_FIELD_SCORE = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<storage, read> z_buf: array<f32>;
@group(0) @binding(2) var<storage, read> q_buf: array<f32>;
@group(0) @binding(3) var<storage, read_write> out_buf: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let total = rt.num_cands * rt.num_flds;
  if (idx >= total) { return; }
  let c = idx / rt.num_flds;
  let f = idx - c * rt.num_flds;
  let H = rt.head_hidden;
  let z_off = c * H;
  let q_off = f * H;
  var dot_v: f32 = 0.0;
  for (var k: u32 = 0u; k < H; k = k + 1u) {
    dot_v = dot_v + z_buf[z_off + k] * q_buf[q_off + k];
  }
  out_buf[idx] = dot_v * rt.inv_sqrt_h + rt.cal_none_bias;
}
`

const WGSL_SPAN_PAIR_SCORE = WGSL_HELPERS + /* wgsl */ `
@group(0) @binding(0) var<uniform> rt: RuntimeParams;
@group(0) @binding(1) var<storage, read> z_buf: array<f32>;
@group(0) @binding(2) var<storage, read> pair_tmp: array<f32>;
@group(0) @binding(3) var<storage, read> pair_b: array<f32>;
@group(0) @binding(4) var<storage, read_write> pair_out: array<f32>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let C = rt.num_cands;
  if (idx >= C * C) { return; }
  let a = idx / C;
  let b = idx - a * C;
  let H = rt.head_hidden;
  let za_off = a * H;
  let tb_off = b * H;
  var dot_v: f32 = pair_b[0];
  for (var k: u32 = 0u; k < H; k = k + 1u) {
    dot_v = dot_v + z_buf[za_off + k] * pair_tmp[tb_off + k];
  }
  pair_out[idx] = dot_v;
}
`

function parseBaseModelForWebGPU(modelU8) {
  const dv = new DataView(modelU8.buffer, modelU8.byteOffset, modelU8.byteLength)
  const magic = String.fromCharCode(modelU8[0], modelU8[1], modelU8[2], modelU8[3])
  if (magic !== 'FNC2' || dv.getUint32(4, true) !== 2) {
    throw new Error('Invalid base-func-v2 model binary')
  }

  const flags = dv.getUint32(8, true)
  const hiddenDim = dv.getUint32(16, true)
  const numHeads = dv.getUint32(32, true)
  const ropeTheta = dv.getFloat32(64, true)
  const rawLocalRope = dv.getFloat32(100, true)
  const calTemperature = dv.getFloat32(80, true)
  const calNoneBias = dv.getFloat32(84, true)
  const numTensors = dv.getUint32(48, true)

  const tensors = new Map()
  for (let i = 0; i < numTensors; i++) {
    const off = 128 + i * 32
    const tag = dv.getUint16(off, true)
    const layerIdx = dv.getUint16(off + 2, true)
    const dataOff = dv.getUint32(off + 16, true)
    const dataLen = dv.getUint32(off + 20, true)
    const scalesOff = dv.getUint32(off + 24, true)
    const scalesLen = dv.getUint32(off + 28, true)
    tensors.set(`${tag}:${layerIdx}`, {
      dtype: dv.getUint16(off + 4, true),
      rows: dv.getUint32(off + 8, true),
      cols: dv.getUint32(off + 12, true),
      data: modelU8.subarray(dataOff, dataOff + dataLen),
      scales: scalesLen > 0 ? modelU8.subarray(scalesOff, scalesOff + scalesLen) : null
    })
  }

  return {
    flags,
    hasSpanHead: (flags & FLAG_SPAN_HEAD) !== 0,
    hasSpanV2: (flags & FLAG_SPAN_V2) !== 0,
    hiddenDim,
    interDim: dv.getUint32(20, true),
    numLayers: dv.getUint32(24, true),
    numHeads,
    headDim: hiddenDim / numHeads,
    headHidden: dv.getUint32(36, true),
    maxSeqLen: dv.getUint32(40, true),
    padId: dv.getUint32(44, true),
    ropeTheta,
    localRopeTheta: Number.isFinite(rawLocalRope) && rawLocalRope > 0 ? rawLocalRope : ropeTheta,
    localWindow: dv.getUint32(104, true),
    globalEvery: dv.getUint32(108, true),
    normEps: dv.getFloat32(68, true),
    calTemperature: Number.isFinite(calTemperature) && calTemperature > 1e-3 ? calTemperature : 1,
    calNoneBias: Number.isFinite(calNoneBias) ? calNoneBias : 0,
    tensors
  }
}

/**
 * Creates a WebGPU compute engine for neural span extraction and mean/cls embeddings.
 * Returns `null` when WebGPU is unavailable unless `config.requireWebGPU` is true.
 */
export async function createWebGPUExtractEngine(config = {}) {
  const navigatorObj = config.navigator ?? globalThis.navigator
  if (!hasWebGPU(navigatorObj)) {
    if (config.requireWebGPU) throw new Error('WebGPU unavailable')
    return null
  }

  let device
  try {
    const adapter = await navigatorObj.gpu.requestAdapter()
    device = await adapter?.requestDevice()
    if (!device) throw new Error('No WebGPU device')
  } catch (err) {
    if (config.requireWebGPU) {
      throw new Error(`WebGPU unavailable: ${err?.message || err}`)
    }
    return null
  }

  const [rawModel, vocabBytes, loadedCal] = await Promise.all([
    config.modelBytes ? loadAssetBytes(config.modelBytes) : loadAssetBytes(config.modelUrl),
    config.tokenizerJson || config.vocabText !== undefined
      ? Promise.resolve(null)
      : loadAssetBytes(config.vocabUrl),
    config.calibration
      ? Promise.resolve(config.calibration)
      : config.calibrationUrl
        ? loadAssetBytes(config.calibrationUrl)
            .then(bytes => JSON.parse(new TextDecoder().decode(bytes)))
            .catch(() => null)
        : Promise.resolve(null)
  ])

  const tokenizer =
    config.tokenizerJson || config.vocabText !== undefined
      ? buildTokenizer({ tokenizerJson: config.tokenizerJson, vocabText: config.vocabText })
      : (() => {
          const text = new TextDecoder().decode(vocabBytes)
          return buildTokenizer(
            text.trimStart().startsWith('{') ? { tokenizerJson: JSON.parse(text) } : { vocabText: text }
          )
        })()

  const modelU8 = rawModel instanceof Uint8Array ? rawModel : new Uint8Array(rawModel)
  const meta = parseBaseModelForWebGPU(modelU8)
  if (!meta.hasSpanHead) {
    throw new Error('Base model is missing span head weights')
  }

  const { calT, calNB, tauMap, defTau, scopeT, pT, pB, pTau } = parseCalibration(
    loadedCal,
    meta.calTemperature,
    meta.calNoneBias
  )

  const makePipeline = code =>
    device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code }), entryPoint: 'main' }
    })

  const pEmbed = makePipeline(WGSL_EMBED_LOOKUP)
  const pLayerNorm = makePipeline(WGSL_LAYERNORM)
  const pMatmul = makePipeline(WGSL_MATMUL)
  const pRope = makePipeline(WGSL_ROPE_INPLACE)
  const pAttn = makePipeline(WGSL_MHA_ATTN)
  const pGeglu = makePipeline(WGSL_GEGLU)
  const pBoundary = makePipeline(WGSL_SPAN_BOUNDARY)
  const pFieldProj = makePipeline(WGSL_FIELD_PROJ)
  const pPresence = makePipeline(WGSL_PRESENCE)
  const pBuildFeat = makePipeline(WGSL_SPAN_BUILD_FEAT)
  const pAddBiasGelu = makePipeline(WGSL_ADD_BIAS_OPT_GELU)
  const pSpanField = makePipeline(WGSL_SPAN_FIELD_SCORE)
  const pSpanPair = makePipeline(WGSL_SPAN_PAIR_SCORE)

  const gpuBuffers = []
  const makeBuffer = (size, usage) => {
    const buffer = device.createBuffer({
      size: Math.max(16, Math.ceil(size / 4) * 4),
      usage
    })
    gpuBuffers.push(buffer)
    return buffer
  }

  const uploadBytes = (u8, extraUsage = 0) => {
    const paddedSize = Math.max(16, Math.ceil(u8.byteLength / 4) * 4)
    const buffer = makeBuffer(paddedSize, BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST | extraUsage)
    if (u8.byteLength === paddedSize) {
      device.queue.writeBuffer(buffer, 0, u8)
    } else {
      const padded = new Uint8Array(paddedSize)
      padded.set(u8)
      device.queue.writeBuffer(buffer, 0, padded)
    }
    return buffer
  }

  const uploadTyped = (arr, extraUsage = 0) =>
    uploadBytes(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), extraUsage)

  const makeStorageBuffer = (byteLen, extraUsage = 0) =>
    makeBuffer(byteLen, BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST | extraUsage)

  const makeOpUniform = (rows, cols, dtype, flag) => {
    const buffer = makeBuffer(16, BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST)
    device.queue.writeBuffer(buffer, 0, new Uint32Array([rows, cols, dtype, flag]))
    return buffer
  }

  const dummyU32Buf = makeStorageBuffer(16)

  const uploadWeightPair = (tag, layerIdx = 0xffff) => {
    const tensor = meta.tensors.get(`${tag}:${layerIdx}`)
    if (!tensor) return null
    return {
      dtype: tensor.dtype,
      rows: tensor.rows,
      cols: tensor.cols,
      dataBuf: uploadBytes(tensor.data),
      scalesBuf: tensor.scales ? uploadBytes(tensor.scales) : dummyU32Buf
    }
  }

  const uploadVector = (tag, layerIdx = 0xffff) => {
    const tensor = meta.tensors.get(`${tag}:${layerIdx}`)
    return tensor ? uploadBytes(tensor.data) : null
  }

  const buildRopeBuffers = theta => {
    const half = meta.headDim >> 1
    const cos = new Float32Array(meta.maxSeqLen * half)
    const sin = new Float32Array(meta.maxSeqLen * half)
    for (let k = 0; k < half; k++) {
      const invFreq = 1 / Math.pow(theta, (2 * k) / meta.headDim)
      for (let pos = 0; pos < meta.maxSeqLen; pos++) {
        const angle = pos * invFreq
        cos[pos * half + k] = Math.cos(angle)
        sin[pos * half + k] = Math.sin(angle)
      }
    }
    return [uploadTyped(cos), uploadTyped(sin)]
  }

  const wTokEmb = uploadWeightPair(1)
  const wTokNorm = uploadVector(2)
  const wFinalNorm = uploadVector(3)
  const [globalCosBuf, globalSinBuf] = buildRopeBuffers(meta.ropeTheta)
  const [localCosBuf, localSinBuf] =
    Math.abs(meta.localRopeTheta - meta.ropeTheta) > 1e-3
      ? buildRopeBuffers(meta.localRopeTheta)
      : [globalCosBuf, globalSinBuf]

  const layers = Array.from({ length: meta.numLayers }, (_, layerIdx) => ({
    attnNorm: uploadVector(10, layerIdx),
    wqkv: uploadWeightPair(11, layerIdx),
    wo: uploadWeightPair(12, layerIdx),
    mlpNorm: uploadVector(13, layerIdx),
    mlpWi: uploadWeightPair(14, layerIdx),
    mlpWo: uploadWeightPair(15, layerIdx)
  }))

  const readTensorF32 = (tag, len = 0) => {
    const tensor = meta.tensors.get(`${tag}:0`)
    return new Float32Array(tensor.data.buffer, tensor.data.byteOffset, len || 1)
  }

  const wStart = uploadVector(60, 0)
  const wEnd = uploadVector(62, 0)
  const boundBiasBuf = uploadTyped(new Float32Array([readTensorF32(61)[0], readTensorF32(63)[0]]))
  const wFfn1 = uploadWeightPair(64, 0)
  const bFfn1 = uploadVector(65, 0)
  const wFfn2 = uploadWeightPair(66, 0)
  const bFfn2 = uploadVector(67, 0)
  const wField = uploadWeightPair(68, 0)
  const bField = uploadVector(69, 0)
  const wScope = uploadWeightPair(70, 0)
  const bScope = uploadVector(71, 0)
  const wPair = uploadWeightPair(72, 0)
  const bPair = uploadVector(73, 0)

  const maxSeqLen = meta.maxSeqLen
  const hiddenDim = meta.hiddenDim
  const interDim = meta.interDim
  const headHidden = meta.headHidden

  let wPres1 = null
  let presMetaBuf = null
  if (meta.hasSpanV2) {
    wPres1 = uploadWeightPair(74, 0)
    const presMeta = new Float32Array(headHidden * 2 + 1)
    presMeta.set(readTensorF32(75, headHidden), 0)
    presMeta.set(readTensorF32(76, headHidden), headHidden)
    presMeta[headHidden * 2] = readTensorF32(77)[0]
    presMetaBuf = uploadTyped(presMeta)
  }

  const runtimeBuf = makeBuffer(64, BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST)
  const idsBuf = makeStorageBuffer(maxSeqLen * 4)
  const fldPosBuf = makeStorageBuffer(MAX_FIELDS * 4)
  const candIjBuf = makeStorageBuffer(MAX_CANDIDATES * 8)

  const xBuf = makeStorageBuffer(maxSeqLen * hiddenDim * 4)
  const xNormBuf = makeStorageBuffer(maxSeqLen * hiddenDim * 4, BUFFER_USAGE.COPY_SRC)
  const qkvBuf = makeStorageBuffer(maxSeqLen * 3 * hiddenDim * 4)
  const attnOutBuf = makeStorageBuffer(maxSeqLen * hiddenDim * 4)
  const mlpInBuf = makeStorageBuffer(maxSeqLen * 2 * interDim * 4)
  const mlpActBuf = makeStorageBuffer(maxSeqLen * interDim * 4)

  const stage1OutFloats = 1024 + MAX_FIELDS
  const stage1OutBuf = makeStorageBuffer(stage1OutFloats * 4, BUFFER_USAGE.COPY_SRC)
  const stage1ReadBuf = makeBuffer(stage1OutFloats * 4, MAP_READ | BUFFER_USAGE.COPY_DST)
  const embedReadBuf = makeBuffer(maxSeqLen * hiddenDim * 4, MAP_READ | BUFFER_USAGE.COPY_DST)

  const qFBuf = makeStorageBuffer(MAX_FIELDS * headHidden * 4)
  const candFeatBuf = makeStorageBuffer(MAX_CANDIDATES * 3 * hiddenDim * 4)
  const candH1Buf = makeStorageBuffer(MAX_CANDIDATES * headHidden * 4)
  const zCBuf = makeStorageBuffer(MAX_CANDIDATES * headHidden * 4)
  const pairTmpBuf = makeStorageBuffer(MAX_CANDIDATES * headHidden * 4)

  const scopeOutBuf = makeStorageBuffer(MAX_CANDIDATES * 16, BUFFER_USAGE.COPY_SRC)
  const fieldOutBuf = makeStorageBuffer(MAX_CANDIDATES * MAX_FIELDS * 4, BUFFER_USAGE.COPY_SRC)
  const pairOutBuf = makeStorageBuffer(MAX_CANDIDATES * MAX_CANDIDATES * 4, BUFFER_USAGE.COPY_SRC)
  const stage2ReadBuf = makeBuffer(
    MAX_CANDIDATES * (4 + MAX_FIELDS + MAX_CANDIDATES) * 4,
    MAP_READ | BUFFER_USAGE.COPY_DST
  )

  const makeBindGroup = (pipeline, buffers) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } }))
    })

  const opLayerNorm = makeOpUniform(1, hiddenDim, 3, 0)
  const halfWindow = meta.localWindow >> 1

  const bgEmbed = makeBindGroup(pEmbed, [
    runtimeBuf,
    makeOpUniform(wTokEmb.rows, wTokEmb.cols, wTokEmb.dtype, 0),
    idsBuf,
    wTokEmb.dataBuf,
    wTokEmb.scalesBuf,
    xNormBuf
  ])
  const bgTokNorm = makeBindGroup(pLayerNorm, [runtimeBuf, opLayerNorm, xNormBuf, wTokNorm, xBuf])
  const bgFinalNorm = makeBindGroup(pLayerNorm, [runtimeBuf, opLayerNorm, xBuf, wFinalNorm, xNormBuf])

  const layerDispatches = layers.map((lw, layerIdx) => {
    const isGlobal =
      meta.localWindow === 0 || (meta.globalEvery !== 0 && layerIdx % meta.globalEvery === 0)
    return {
      lw,
      bgAttnNorm: lw.attnNorm
        ? makeBindGroup(pLayerNorm, [runtimeBuf, opLayerNorm, xBuf, lw.attnNorm, xNormBuf])
        : null,
      bgWqkv: makeBindGroup(pMatmul, [
        runtimeBuf,
        makeOpUniform(lw.wqkv.rows, lw.wqkv.cols, lw.wqkv.dtype, 0),
        lw.attnNorm ? xNormBuf : xBuf,
        lw.wqkv.dataBuf,
        lw.wqkv.scalesBuf,
        qkvBuf
      ]),
      bgRope: makeBindGroup(pRope, [
        runtimeBuf,
        isGlobal ? globalCosBuf : localCosBuf,
        isGlobal ? globalSinBuf : localSinBuf,
        qkvBuf
      ]),
      bgAttn: makeBindGroup(pAttn, [
        runtimeBuf,
        makeOpUniform(meta.numHeads, halfWindow, 0, isGlobal ? 1 : 0),
        idsBuf,
        qkvBuf,
        attnOutBuf
      ]),
      bgWo: makeBindGroup(pMatmul, [
        runtimeBuf,
        makeOpUniform(lw.wo.rows, lw.wo.cols, lw.wo.dtype, 1),
        attnOutBuf,
        lw.wo.dataBuf,
        lw.wo.scalesBuf,
        xBuf
      ]),
      bgMlpNorm: makeBindGroup(pLayerNorm, [runtimeBuf, opLayerNorm, xBuf, lw.mlpNorm, xNormBuf]),
      bgWi: makeBindGroup(pMatmul, [
        runtimeBuf,
        makeOpUniform(lw.mlpWi.rows, lw.mlpWi.cols, lw.mlpWi.dtype, 0),
        xNormBuf,
        lw.mlpWi.dataBuf,
        lw.mlpWi.scalesBuf,
        mlpInBuf
      ]),
      bgGeglu: makeBindGroup(pGeglu, [runtimeBuf, mlpInBuf, mlpActBuf]),
      bgMlpWo: makeBindGroup(pMatmul, [
        runtimeBuf,
        makeOpUniform(lw.mlpWo.rows, lw.mlpWo.cols, lw.mlpWo.dtype, 1),
        mlpActBuf,
        lw.mlpWo.dataBuf,
        lw.mlpWo.scalesBuf,
        xBuf
      ])
    }
  })

  const bgBoundary = makeBindGroup(pBoundary, [runtimeBuf, xNormBuf, wStart, wEnd, boundBiasBuf, stage1OutBuf])
  const bgFieldProj = makeBindGroup(pFieldProj, [
    runtimeBuf,
    makeOpUniform(wField.rows, wField.cols, wField.dtype, 0),
    xNormBuf,
    fldPosBuf,
    wField.dataBuf,
    wField.scalesBuf,
    bField,
    qFBuf
  ])
  const bgPresence =
    meta.hasSpanV2 && wPres1
      ? makeBindGroup(pPresence, [
          runtimeBuf,
          makeOpUniform(wPres1.rows, wPres1.cols, wPres1.dtype, 0),
          xNormBuf,
          fldPosBuf,
          wPres1.dataBuf,
          wPres1.scalesBuf,
          presMetaBuf,
          stage1OutBuf
        ])
      : null

  const bgBuildFeat = makeBindGroup(pBuildFeat, [runtimeBuf, xNormBuf, candIjBuf, candFeatBuf])
  const bgFfn1 = makeBindGroup(pMatmul, [
    runtimeBuf,
    makeOpUniform(wFfn1.rows, wFfn1.cols, wFfn1.dtype, 2),
    candFeatBuf,
    wFfn1.dataBuf,
    wFfn1.scalesBuf,
    candH1Buf
  ])
  const bgBias1 = makeBindGroup(pAddBiasGelu, [
    runtimeBuf,
    makeOpUniform(1, headHidden, 0, 1),
    bFfn1,
    candH1Buf
  ])
  const bgFfn2 = makeBindGroup(pMatmul, [
    runtimeBuf,
    makeOpUniform(wFfn2.rows, wFfn2.cols, wFfn2.dtype, 2),
    candH1Buf,
    wFfn2.dataBuf,
    wFfn2.scalesBuf,
    zCBuf
  ])
  const bgBias2 = makeBindGroup(pAddBiasGelu, [
    runtimeBuf,
    makeOpUniform(1, headHidden, 0, 0),
    bFfn2,
    zCBuf
  ])
  const bgScope = makeBindGroup(pMatmul, [
    runtimeBuf,
    makeOpUniform(wScope.rows, wScope.cols, wScope.dtype, 2),
    zCBuf,
    wScope.dataBuf,
    wScope.scalesBuf,
    scopeOutBuf
  ])
  const bgScopeBias = makeBindGroup(pAddBiasGelu, [
    runtimeBuf,
    makeOpUniform(1, 4, 0, 0),
    bScope,
    scopeOutBuf
  ])
  const bgSpanField = makeBindGroup(pSpanField, [runtimeBuf, zCBuf, qFBuf, fieldOutBuf])
  const bgPairMat = makeBindGroup(pMatmul, [
    runtimeBuf,
    makeOpUniform(wPair.rows, wPair.cols, wPair.dtype, 2),
    zCBuf,
    wPair.dataBuf,
    wPair.scalesBuf,
    pairTmpBuf
  ])
  const bgSpanPair = makeBindGroup(pSpanPair, [runtimeBuf, zCBuf, pairTmpBuf, bPair, pairOutBuf])

  const rtHostBuf = new ArrayBuffer(48)
  const rtU32 = new Uint32Array(rtHostBuf)
  const rtF32 = new Float32Array(rtHostBuf)

  const writeRuntimeUniform = (seqLen, numFlds, numCands) => {
    rtU32.set([
      seqLen,
      numFlds,
      numCands,
      meta.padId,
      hiddenDim,
      interDim,
      meta.numHeads,
      meta.headDim,
      headHidden
    ])
    rtF32[9] = meta.normEps
    rtF32[10] = calNB
    rtF32[11] = 1 / Math.sqrt(headHidden)
    device.queue.writeBuffer(runtimeBuf, 0, rtHostBuf)
  }

  const dispatch = (pass, pipeline, bindGroup, x, y = 1) => {
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bindGroup)
    pass.dispatchWorkgroups(x, y, 1)
  }

  const encodeBackbone = (pass, seqLen) => {
    dispatch(pass, pEmbed, bgEmbed, Math.ceil(hiddenDim / 64), seqLen)
    dispatch(pass, pLayerNorm, bgTokNorm, seqLen)
    for (const ld of layerDispatches) {
      if (ld.bgAttnNorm) dispatch(pass, pLayerNorm, ld.bgAttnNorm, seqLen)
      dispatch(pass, pMatmul, ld.bgWqkv, Math.ceil(ld.lw.wqkv.rows / 64), seqLen)
      dispatch(pass, pRope, ld.bgRope, Math.ceil((seqLen * meta.numHeads * (meta.headDim >> 1)) / 64))
      dispatch(pass, pAttn, ld.bgAttn, seqLen, meta.numHeads)
      dispatch(pass, pMatmul, ld.bgWo, Math.ceil(hiddenDim / 64), seqLen)
      dispatch(pass, pLayerNorm, ld.bgMlpNorm, seqLen)
      dispatch(pass, pMatmul, ld.bgWi, Math.ceil(ld.lw.mlpWi.rows / 64), seqLen)
      dispatch(pass, pGeglu, ld.bgGeglu, Math.ceil((seqLen * interDim) / 64))
      dispatch(pass, pMatmul, ld.bgMlpWo, Math.ceil(hiddenDim / 64), seqLen)
    }
    dispatch(pass, pLayerNorm, bgFinalNorm, seqLen)
  }

  const runPass = async (recordFn, copies, readBuf, readBytes) => {
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    recordFn(pass)
    pass.end()
    for (const [srcBuf, srcOff, dstBuf, dstOff, len] of copies) {
      encoder.copyBufferToBuffer(srcBuf, srcOff, dstBuf, dstOff, len)
    }
    device.queue.submit([encoder.finish()])
    await readBuf.mapAsync(MAP_READ)
    const result = new Float32Array(readBuf.getMappedRange(0, readBytes).slice(0))
    readBuf.unmap()
    return result
  }

  // Serialize GPU buffer writes, dispatches, and mapAsync staging reads so concurrent
  // calls (e.g. extract.async or rapid UI triggers) never collide on mapAsync.
  let gpuQueue = Promise.resolve()
  const serializeGpu = fn => {
    const run = gpuQueue.then(fn)
    gpuQueue = run.catch(() => {})
    return run
  }

  return {
    backend: 'webgpu',
    tokenizer,
    hiddenDim,
    headHidden,
    maxSeqLen,
    flags: meta.flags,
    hasSpanHead: meta.hasSpanHead,
    hasSpanV2: meta.hasSpanV2,
    calTemperature: calT,
    calNoneBias: calNB,
    defaultTau: defTau,
    tauByType: tauMap,
    scopeAssertedThresh: scopeT,
    presTemperature: pT,
    presBias: pB,
    presenceThresh: pTau,
    thresholdForType: fieldType => (typeof tauMap[fieldType] === 'number' ? tauMap[fieldType] : defTau),

    embedAsync(text, { pooling = 'mean', maxLen = 128 } = {}) {
      return serializeGpu(async () => {
        const ids = tokenizer.encodeSingle(text, maxLen, maxSeqLen)
        const seqLen = ids.length
        writeRuntimeUniform(seqLen, 0, 0)
        device.queue.writeBuffer(idsBuf, 0, new Uint32Array(ids))

        const hidden = await runPass(
          pass => encodeBackbone(pass, seqLen),
          [[xNormBuf, 0, embedReadBuf, 0, seqLen * hiddenDim * 4]],
          embedReadBuf,
          seqLen * hiddenDim * 4
        )

        const pooled = new Float32Array(hiddenDim)
        if (pooling === 'cls') {
          pooled.set(hidden.subarray(0, hiddenDim))
        } else {
          for (let t = 0; t < seqLen; t++) {
            for (let c = 0; c < hiddenDim; c++) {
              pooled[c] += hidden[t * hiddenDim + c]
            }
          }
          const invSeq = 1 / seqLen
          for (let c = 0; c < hiddenDim; c++) pooled[c] *= invSeq
        }
        return l2NormalizeInPlace(pooled)
      })
    },

    extractSpansRawAsync(ids, _ttypes, fldPos, textStart, textEnd, opts = {}) {
      return serializeGpu(async () => {
        const seqLen = ids.length
        const numFlds = fldPos.length
        if (!seqLen || seqLen > maxSeqLen) {
          throw new RangeError(`seq_len ${seqLen} out of range 1..${maxSeqLen}`)
        }
        if (!numFlds || numFlds > MAX_FIELDS) {
          throw new RangeError(`num_flds ${numFlds} out of range 1..${MAX_FIELDS}`)
        }

        const maxWidth = opts.maxWidth ?? 24
        const topK = opts.topK ?? 24
        const maxCands = Math.min(MAX_CANDIDATES, opts.maxCands ?? 128)

        writeRuntimeUniform(seqLen, numFlds, 0)
        device.queue.writeBuffer(idsBuf, 0, ids instanceof Uint32Array ? ids : new Uint32Array(ids))
        device.queue.writeBuffer(
          fldPosBuf,
          0,
          fldPos instanceof Uint32Array ? fldPos : new Uint32Array(fldPos)
        )

        const s1 = await runPass(
          pass => {
            encodeBackbone(pass, seqLen)
            dispatch(pass, pBoundary, bgBoundary, Math.ceil(seqLen / 64))
            dispatch(pass, pFieldProj, bgFieldProj, Math.ceil((numFlds * headHidden) / 64))
            if (bgPresence) dispatch(pass, pPresence, bgPresence, Math.ceil(numFlds / 64))
          },
          [[stage1OutBuf, 0, stage1ReadBuf, 0, stage1OutFloats * 4]],
          stage1ReadBuf,
          stage1OutFloats * 4
        )

        const textIndices = []
        for (let i = textStart; i < textEnd; i++) textIndices.push(i)
        const topStarts = textIndices.slice().sort((a, b) => s1[b] - s1[a] || a - b).slice(0, topK)
        const topEnds = textIndices
          .slice()
          .sort((a, b) => s1[512 + b] - s1[512 + a] || a - b)
          .slice(0, topK)

        const pairs = []
        for (const i of topStarts) {
          for (const j of topEnds) {
            if (i <= j && j - i < maxWidth) {
              pairs.push([i, j, s1[i] + s1[512 + j]])
            }
          }
        }
        pairs.sort((a, b) => b[2] - a[2] || a[0] - b[0] || a[1] - b[1])
        if (pairs.length > maxCands) pairs.length = maxCands
        const numCands = pairs.length

        let presenceLogits = null
        let presenceProbs = null
        if (meta.hasSpanV2) {
          presenceLogits = new Float32Array(numFlds)
          presenceProbs = new Float32Array(numFlds)
          for (let f = 0; f < numFlds; f++) {
            presenceLogits[f] = s1[1024 + f] + pB
            presenceProbs[f] = sigmoid(presenceLogits[f] / pT)
          }
        }

        if (!numCands) {
          return {
            numCands: 0,
            numFlds,
            candidates: [],
            pairMatrix: new Float32Array(0),
            presenceLogits,
            presenceProbs
          }
        }

        const ijBuf = new Uint32Array(numCands * 2)
        for (let c = 0; c < numCands; c++) {
          ijBuf[c * 2] = pairs[c][0]
          ijBuf[c * 2 + 1] = pairs[c][1]
        }
        writeRuntimeUniform(seqLen, numFlds, numCands)
        device.queue.writeBuffer(candIjBuf, 0, ijBuf)

        const scopeBytes = numCands * 16
        const fieldBytes = numCands * numFlds * 4
        const pairBytes = numCands * numCands * 4

        const s2 = await runPass(
          pass => {
            dispatch(pass, pBuildFeat, bgBuildFeat, Math.ceil(hiddenDim / 64), numCands)
            dispatch(pass, pMatmul, bgFfn1, Math.ceil(headHidden / 64), numCands)
            dispatch(pass, pAddBiasGelu, bgBias1, Math.ceil((numCands * headHidden) / 64))
            dispatch(pass, pMatmul, bgFfn2, Math.ceil(headHidden / 64), numCands)
            dispatch(pass, pAddBiasGelu, bgBias2, Math.ceil((numCands * headHidden) / 64))
            dispatch(pass, pMatmul, bgScope, 1, numCands)
            dispatch(pass, pAddBiasGelu, bgScopeBias, Math.ceil((numCands * 4) / 64))
            dispatch(pass, pSpanField, bgSpanField, Math.ceil((numCands * numFlds) / 64))
            dispatch(pass, pMatmul, bgPairMat, Math.ceil(headHidden / 64), numCands)
            dispatch(pass, pSpanPair, bgSpanPair, Math.ceil((numCands * numCands) / 64))
          },
          [
            [scopeOutBuf, 0, stage2ReadBuf, 0, scopeBytes],
            [fieldOutBuf, 0, stage2ReadBuf, scopeBytes, fieldBytes],
            [pairOutBuf, 0, stage2ReadBuf, scopeBytes + fieldBytes, pairBytes]
          ],
          stage2ReadBuf,
          scopeBytes + fieldBytes + pairBytes
        )

        const candidates = new Array(numCands)
        const fieldOffset = numCands * 4
        const pairOffset = fieldOffset + numCands * numFlds
        for (let c = 0; c < numCands; c++) {
          const [i, j] = pairs[c]
          const sb = c * 4
          const fb = fieldOffset + c * numFlds
          const scopeLogits = [s2[sb], s2[sb + 1], s2[sb + 2], s2[sb + 3]]
          const fieldLogits = new Array(numFlds)
          const fieldProbs = new Array(numFlds)
          for (let f = 0; f < numFlds; f++) {
            fieldLogits[f] = s2[fb + f]
            fieldProbs[f] = sigmoid(s2[fb + f] / calT)
          }
          candidates[c] = {
            startTok: i,
            endTok: j,
            startLogit: s1[i],
            endLogit: s1[512 + j],
            scopeLogits,
            scopeProbs: softmax4(...scopeLogits),
            fieldLogits,
            fieldProbs
          }
        }

        return {
          numCands,
          numFlds,
          candidates,
          pairMatrix: s2.slice(pairOffset, pairOffset + numCands * numCands),
          presenceLogits,
          presenceProbs
        }
      })
    },

    destroy() {
      for (const buffer of gpuBuffers) buffer.destroy?.()
      device.destroy?.()
    }
  }
}
