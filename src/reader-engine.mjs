// Single-record inference for the shared schema + message encoder.
// Offsets crossing the WASM boundary are byte offsets. All math is FP32
// except for JS scalar operations and the quantized weights.
const F = Float32Array
const LIMIT = 512

// Optional grouped int4 transport. Rebuild the kernel's standard int8
// layout once at load time. Group endpoints are signed row-scale units.
function expandedSize(data, entries) {
  let bytes = 0
  for (const {
    shape: [rows, cols = 1],
    encoding,
    group
  } of entries) {
    if (
      !Number.isInteger(rows) ||
      !Number.isInteger(cols) ||
      rows < 1 ||
      cols < 1 ||
      (group && (group !== 32 || cols % 32 || !encoding || (encoding === 'tiles' && rows % 16)))
    )
      throw new Error('Invalid grouped weights')
    bytes += encoding ? rows * (4 + cols) : rows * cols * 4
  }
  if (bytes > 2 * data.length) throw new Error('Truncated grouped weights')
  return bytes
}

function unpack4(data, entries, result) {
  const signed = new Int8Array(data.buffer, data.byteOffset, data.byteLength)
  let pos = 0
  for (const t of entries) {
    const {
      shape: [rows, cols = 1],
      encoding,
      group,
      offset
    } = t
    const raw = encoding ? 4 * rows + (group ? 0 : rows * cols) : 4 * rows * cols
    const end = offset + raw + (group ? (18 * rows * cols) / group : 0)
    if (!Number.isInteger(offset) || offset < 0 || end > data.length) throw new Error('Invalid grouped offset')
    t.offset = pos
    result.set(data.subarray(offset, offset + raw), pos)
    pos += raw
    if (!group) continue
    let p = offset + raw
    const tiled = encoding === 'tiles'
    const step = tiled ? 16 : 1
    for (let r = 0; r < rows; ++r) {
      let dst = pos + (tiled ? (r & ~15) * cols + (r & 15) : r * cols)
      for (let c = 0; c < cols; c += 32) {
        const lo = signed[p++],
          range = signed[p++] - lo
        for (let k = 0; k < 16; ++k) {
          const pair = data[p++]
          result[dst] = lo + Math.round((range * (pair & 15)) / 15)
          result[dst + step] = lo + Math.round((range * (pair >> 4)) / 15)
          dst += 2 * step
        }
      }
    }
    pos += rows * cols
  }
}

export async function createReaderEngine(bytes, wasm) {
  const { instance } = await WebAssembly.instantiate(wasm, { env: { exponential: Math.exp } })
  const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const header = new DataView(file)
  if (header.getUint32(0) !== 0x44535431) throw new Error('Expected a DST1 student')
  const size = header.getUint32(4, true)
  const config = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 8, size)))
  const { tensors, globalLayers, theta, local, window, pad } = config
  const { memory, project, attention, __heap_base } = instance.exports
  const data = new Uint8Array(file, 8 + size)
  const entries = Object.values(tensors)
  const grouped = entries.some((t) => t.group)
  const length = grouped ? expandedSize(data, entries) : data.length
  const base = __heap_base.value
  const input = base + length
  const output = input + 4 * LIMIT * 1024
  const mask = output + 4 * LIMIT * 1536
  memory.grow(Math.ceil((mask + LIMIT - memory.buffer.byteLength) / 65536))
  const buf = memory.buffer
  const weights = new Uint8Array(buf, base, length)
  if (grouped) unpack4(data, entries, weights)
  else weights.set(data)
  const valid = new Uint8Array(buf, mask, LIMIT)

  const params = Object.create(null)
  for (const [name, { offset, shape, encoding }] of Object.entries(tensors)) {
    const [rows, cols = 1] = shape
    const count = rows * cols
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(count) ||
      !Number.isInteger(rows) ||
      !Number.isInteger(cols) ||
      rows < 1 ||
      cols < 1 ||
      offset + (encoding ? rows * 4 + count : count * 4) > length
    )
      throw new Error(`Invalid tensor ${name}`)
    const p = base + offset
    if (!encoding) params[name] = new F(buf, p, count)
    else {
      if (encoding === 'tiles' && (rows > 1536 || cols > 1024 || rows % 16))
        throw new Error(`Unsupported projection ${name}`)
      params[name] = { rows, cols, scale: new F(buf, p, rows), q: new Int8Array(buf, p + rows * 4, count) }
    }
  }
  const embedding = params['backbone.tok.weight']
  const d = embedding.cols
  if (![256, 384, 512].includes(d) || config.version !== 1) throw new Error('Unsupported student')

  // Reuse two scratch buffers across all projections. Row padding is confined
  // to the matrix product and never included in attention or convolution.
  function linear(x, name) {
    const { scale, q, rows, cols } = params[name + '.weight']
    const n = x.length / cols
    if (!Number.isInteger(n) || n > LIMIT || rows > 1536 || cols > 1024 || rows % 16)
      throw new Error(`Incorrect shape for ${name}`)
    new F(buf, input, x.length).set(x)
    project(input, q.byteOffset, scale.byteOffset, output, (n + 3) & ~3, cols, rows)
    const y = new F(buf, output, n * rows).slice()
    const bias = params[name + '.bias']
    if (bias) for (let i = 0; i < y.length; ++i) y[i] += bias[i % rows]
    return y
  }

  function norm(x, width, name) {
    const scale = params[name + '.weight'],
      bias = params[name + '.bias']
    const y = new F(x.length)
    for (let i = 0; i < x.length; i += width) {
      let mean = 0,
        variance = 0
      for (let c = 0; c < width; ++c) mean += x[i + c]
      mean /= width
      for (let c = 0; c < width; ++c) variance += (x[i + c] - mean) ** 2
      const inv = 1 / Math.sqrt(variance / width + 1e-5)
      for (let c = 0; c < width; ++c)
        y[i + c] = (x[i + c] - mean) * inv * (scale ? scale[c] : 1) + (bias ? bias[c] : 0)
    }
    return y
  }

  const globalTable = rotaryTable(theta)
  const localTable = theta === local ? globalTable : rotaryTable(local)
  function encoder(ids, cache) {
    const n = ids.length
    const tokens = new F(n * d)
    for (let i = 0; i < n; ++i) {
      const id = ids[i]
      valid[i] = +(id !== pad)
      const s = embedding.scale[id]
      for (let c = 0; c < d; ++c) tokens[i * d + c] = s * embedding.q[id * d + c]
    }
    const x = norm(tokens, d, 'backbone.norm')
    let mid
    for (let i = 0; i < globalLayers.length; ++i) {
      const prefix = 'backbone.layers.' + i + '.'
      const z = params[prefix + 'attn_norm.weight'] ? norm(x, d, prefix + 'attn_norm') : x
      const qkv = linear(z, prefix + 'attn_wqkv')
      if (qkv.length !== n * d * 3) throw new Error('Invalid attention shape')
      rotate(qkv, d, globalLayers[i] ? globalTable : localTable)
      new F(buf, output, qkv.length).set(qkv)
      attention(output, input, mask, n, d, globalLayers[i] || !window ? n : window >> 1)
      residual(x, linear(new F(buf, input, n * d), prefix + 'attn_wo'))
      const pair = linear(norm(x, d, prefix + 'mlp_norm'), prefix + 'mlp_wi')
      const f = pair.length / (2 * n)
      const gated = new F(n * f)
      for (let j = 0; j < n; ++j)
        for (let c = 0; c < f; ++c) {
          const k = j * 2 * f + c
          gated[j * f + c] = gelu(pair[k]) * pair[k + f]
        }
      residual(x, linear(gated, prefix + 'mlp_wo'))
      // A compact fit can replay just the final MLP projection from this point.
      if (cache && i === globalLayers.length - 1) {
        cache.gated = gated
        cache.residual = x
        cache.scale = params['backbone.end.weight']
      }
      if (i + 1 === Math.floor(globalLayers.length / 2)) mid = norm(x, d)
    }
    const end = norm(norm(x, d, 'backbone.end'), d)
    const hidden = new F(n * 2 * d)
    for (let i = 0; i < n; ++i) {
      hidden.set(mid.subarray(i * d, (i + 1) * d), 2 * i * d)
      hidden.set(end.subarray(i * d, (i + 1) * d), (2 * i + 1) * d)
    }
    return hidden
  }

  // Tiny unquantized projections for the per-token and record decisions.
  function classify(x, name) {
    const w = params[name + '.weight'],
      b = params[name + '.bias']
    const width = w.length / b.length
    const result = new F((x.length / width) * b.length)
    for (let i = 0; i < result.length; ++i) {
      const j = i % b.length
      result[i] = b[j] + dot(x, ((i - j) / b.length) * width, w, j * width, width)
    }
    return result
  }

  function encode(ids, regions, types, start, length, cache) {
    const fields = regions.length
    if (
      ids.length > LIMIT ||
      fields < 1 ||
      fields > LIMIT ||
      fields !== types.length ||
      !Number.isInteger(start) ||
      !Number.isInteger(length) ||
      start < 1 ||
      length < 1 ||
      start + length > ids.length ||
      ids.some((i) => !Number.isInteger(i) || i < 0 || i >= embedding.rows)
    )
      throw new RangeError('Invalid sequence for student')
    for (let j = 0; j < fields; ++j) {
      const [a, b] = regions[j]
      if (
        !Number.isInteger(a) ||
        !Number.isInteger(b) ||
        a < 0 ||
        a >= b ||
        b > start ||
        ![1, 2, 3, 4].includes(types[j])
      )
        throw new RangeError('Invalid schema for student')
    }
    const hidden = encoder(ids, cache)
    if (cache) Object.assign(cache, {regions, start})
    // Message-only mean of the concatenated midpoint and final states.
    const context = new F(2 * d)
    for (let c = 0; c < 2 * d; ++c) {
      let sum = 0
      for (let i = start; i < start + length; ++i) sum += hidden[i * 2 * d + c]
      context[c] = sum / length
    }
    const pooled = new F(fields * 2 * d)
    for (let j = 0; j < fields; ++j) {
      const [a, b] = regions[j]
      for (let i = a; i < b; ++i)
        for (let c = 0; c < 2 * d; ++c) pooled[j * 2 * d + c] += hidden[i * 2 * d + c] / (b - a)
    }
    return { context, pooled, types, text: hidden.slice(start * 2 * d, (start + length) * 2 * d) }
  }

  function predict({ context, pooled, types, text }) {
    const fields = types.length,
      length = text.length / (2 * d)
    const q = linear(pooled, 'head.query')
    const code = params['head.typecode.weight']
    for (let j = 0; j < fields; ++j)
      for (let c = 0; c < 160; ++c) q[j * 160 + c] += 1.6 * code[types[j] * 160 + c]
    const query = norm(q, 160, 'head.qnorm')
    const k = linear(query, 'head.key_proj')
    const x = linear(text, 'head.text').map(gelu)
    const windows = new F(length * 480)
    for (let i = 0; i < length; ++i) {
      const a = Math.max(i - 1, 0),
        b = Math.min(i + 2, length)
      windows.set(x.subarray(a * 160, b * 160), i * 480 + (a - i + 1) * 160)
    }
    residual(x, linear(windows, 'head.ctx').map(gelu))
    const z = norm(x, 160, 'head.xnorm')
    const v = linear(z, 'head.val_proj')
    const other = classify(z, 'head.other')
    const logits = new F(length * 3 * (1 + fields))
    for (let i = 0; i < length * 3; ++i) {
      const p = i * (fields + 1)
      logits[p] = other[i]
      for (let j = 0; j < fields; ++j) logits[p + j + 1] = dot(v, i * 64, k, j * 192 + (i % 3) * 64, 64) / 8
    }
    const focus = classify(z, 'head.focus')
    const record = new F(320)
    for (let h = 0; h < 2; ++h) {
      let max = -Infinity,
        sum = 0
      for (let i = h; i < focus.length; i += 2) max = Math.max(max, focus[i])
      for (let i = h; i < focus.length; i += 2) sum += Math.exp(focus[i] - max)
      for (let i = 0; i < length; ++i) {
        const p = Math.exp(focus[2 * i + h] - max) / sum
        for (let c = 0; c < 160; ++c) record[h * 160 + c] += p * z[i * 160 + c]
      }
    }
    // Evidence belongs to the field. The same record can assert both
    // a negative and a positive answer for two different questions.
    const pairs = new F(fields * 320)
    for (let j = 0; j < fields; j++) {
      pairs.set(query.subarray(j * 160, j * 160 + 160), j * 320)
      let high = -Infinity,
        total = 0
      const w = new F(length)
      for (let i = 0; i < length; i++) {
        const pos = i * 3 * (fields + 1)
        high = Math.max(high, (w[i] = 0.55 * (logits[pos + 1 + j] - logits[pos])))
      }
      for (let i = 0; i < length; i++) total += w[i] = Math.exp(w[i] - high)
      for (let i = 0; i < length; i++)
        for (let h = 0; h < 160; h++) pairs[320 * j + 160 + h] += (w[i] / total) * z[160 * i + h]
    }
    const state = classify(linear(pairs, 'head.joint').map(gelu), 'head.decision')
    return {
      state,
      logits,
      polarity: classify(z, 'head.polarity'),
      live: classify(record, 'head.record'),
      context
    }
  }
  // The final tensors are contiguous and never overlap the frozen encoder.
  const offset = tensors['head.text.weight'].offset
  const head = weights.subarray(offset)
  const layout = Object.entries(tensors)
    .filter(([k]) => k.startsWith('head.'))
    .map(([key, t]) => ({
      key: key.slice(5),
      shape: t.shape,
      offset: t.offset - offset,
      tiled: t.encoding === 'tiles'
    }))
  return { encode, predict, head, layout }
}

function residual(x, y) {
  for (let i = 0; i < x.length; ++i) x[i] += y[i]
}

function dot(x, a, y, b, len) {
  let sum = 0
  for (let i = 0; i < len; ++i) sum += x[a + i] * y[b + i]
  return sum
}

// Abramowitz and Stegun 7.1.26 approximation to erf(x / sqrt(2)).
export function gelu(x) {
  const u = Math.abs(x) * Math.SQRT1_2
  const t = 1 / (1 + 0.3275911 * u)
  const r = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t
  const tail = 0.5 * r * Math.exp(-u * u)
  return x * (x < 0 ? tail : 1 - tail)
}

function rotaryTable(theta) {
  const table = new F(LIMIT * 64)
  for (let i = 0; i < LIMIT; ++i)
    for (let c = 0; c < 32; ++c) {
      const angle = i / theta ** (c / 32)
      table[i * 64 + c] = Math.cos(angle)
      table[i * 64 + 32 + c] = Math.sin(angle)
    }
  return table
}

function rotate(qkv, d, table) {
  for (let i = 0; i * 3 * d < qkv.length; ++i)
    for (let h = 0; h < 2 * d; h += 64)
      for (let c = 0; c < 32; ++c) {
        const p = i * 3 * d + h + c,
          cos = table[i * 64 + c],
          sin = table[i * 64 + 32 + c]
        const a = qkv[p],
          b = qkv[p + 32]
        qkv[p] = a * cos - b * sin
        qkv[p + 32] = a * sin + b * cos
      }
}
