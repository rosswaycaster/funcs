// Inference uses only the serialized program and probe, including in the Trainer.
// A prediction's confidence ranks evidence. It is not a calibrated probability.
import { openFrames } from './hybrid-frames.mjs'
import { improve, validateRecall } from './hybrid-recall.mjs'
import { openProbe } from './hybrid-probe.mjs'

export function openHybrid(schema, { hybrid, payload }) {
  const { frames, diverse, punctuation, support } = hybrid
  const probe = openProbe(schema, payload, hybrid)
  if (!frames) {
    if (hybrid.recall !== null) throw Error('Unexpected Hybrid recovery data')
    return probe
  }
  const stats = validateRecall(hybrid.recall, schema)
  const parse = openFrames(frames, schema, punctuation)
  const keys = Object.keys(schema)
  return (encoded, opts = {}) => {
    const { text } = encoded
    const frame = parse(text)
    const neural = probe(encoded, { confidenceThreshold: 0 })
    let fields = {},
      spans = {}
    const reserved = Object.values(frame.spans)
    // Respect strong, conflicting evidence by leaving the field for review.
    for (const [i, key] of keys.entries()) {
      const f = frame.spans[key]
      if (!f) continue
      const p = neural.spans[key]
      const agrees = p && p.start === f.start && p.end === f.end
      if (!agrees && p && p.confidence >= (diverse[i] === '1' ? 0.7 : 0.6)) continue
      const value = text.slice(f.start, f.end)
      fields[key] = value
      spans[key] = {
        start: f.start,
        end: f.end,
        text: value,
        confidence: agrees ? Math.max(0.5, p.confidence) : support
      }
    }
    // Open vocabularies need less corroboration than repeating labels.
    const proposals = Object.entries(neural.spans).sort((a, b) => b[1].confidence - a[1].confidence)
    for (const [key, p] of proposals) {
      if (frame.spans[key] || p.confidence < (diverse[keys.indexOf(key)] === '1' ? 0.5 : 0.8)) continue
      if (reserved.some((s) => s.start < p.end && p.start < s.end)) continue
      reserved.push(p)
      fields[key] = p.text
      spans[key] = p
    }
    ;({ fields, spans } = improve(stats, text, frame, neural, { fields, spans }))
    const scores = []
    for (const [key, span] of Object.entries(spans)) {
      if (span.confidence < (opts.confidenceThreshold ?? 0)) {
        delete fields[key]
        delete spans[key]
      } else scores.push(span.confidence)
    }
    return { fields, spans, scores }
  }
}
