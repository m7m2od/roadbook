// Hybrid search over long texts (conversations, run logs): word match on the whole text, meaning match on its best passage.
import { stem } from './recall.js'

const SIZE = 1000 // about what a small embedding model reads in one go
const STOP = new Set('a about an and any are as at be been but by can could did do does for from had has have how i if in into is it its me my of on or our so some than that the their them then there these they this to us was we were what when where which who why will with would you your'.split(' '))

export const terms = text => (String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(w => !STOP.has(w)).map(stem)

/** Cuts a conversation into passages of whole turns where they fit. */
export function chunk(turns) {
  const out = []
  let cur = ''
  for (const t of turns) {
    const s = `${t.role}: ${t.content}`
    if (cur && cur.length + s.length + 1 > SIZE) { out.push(cur); cur = '' }
    if (s.length <= SIZE) cur = cur ? cur + '\n' + s : s
    else for (let i = 0; i < s.length; i += SIZE) out.push(s.slice(i, i + SIZE))
  }
  if (cur) out.push(cur)
  return out
}

/** Okapi BM25 (k1 = 1.2, b = 0.75) of a query against each document. */
export function bm25(query, docs) {
  const tf = docs.map(d => { const m = new Map(); for (const w of terms(d)) m.set(w, (m.get(w) || 0) + 1); return m })
  const len = tf.map(m => [...m.values()].reduce((a, b) => a + b, 0))
  const avg = len.reduce((a, b) => a + b, 0) / docs.length || 1
  const q = [...new Set(terms(query))]
  const idf = new Map(q.map(w => { const n = tf.filter(m => m.has(w)).length; return [w, Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))] }))
  return tf.map((m, i) => q.reduce((sum, w) => {
    const f = m.get(w) || 0
    return sum + idf.get(w) * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * len[i] / avg))
  }, 0))
}

const scale = xs => { const lo = Math.min(...xs), hi = Math.max(...xs); return xs.map(x => (x - lo) / (hi - lo || 1)) }
const near = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }
/** Share of the word match in the final score; the rest is meaning. Chosen on 124 LongMemEval development questions. */
export const LEXICAL = 0.2

/**
 * Ranks conversations for a question. A session is a list of turns: { role, content }.
 * `model` is { query(text), passages(texts) } giving unit vectors. Without it, only words are matched.
 */
export async function search(question, sessions, model = null) {
  if (!sessions.length) return []
  const passages = sessions.map(chunk)
  // A person's own words say best what a conversation was about.
  const said = sessions.map((s, i) => (model ? s.filter(t => t.role === 'user') : s).map(t => t.content).join('\n') || passages[i].join('\n'))
  const word = scale(bm25(question, said))
  let meaning = null, best = passages.map(p => p.find(c => terms(question).some(w => terms(c).includes(w))) || p[0] || '')
  if (model) {
    const q = await model.query(question), flat = await model.passages(passages.flat())
    let k = 0
    meaning = scale(passages.map((ps, i) => ps.reduce((top, c) => { const s = near(q, flat[k++]); if (s <= top) return top; best[i] = c; return s }, -1)))
  }
  return sessions.map((_, index) => ({ index, score: meaning ? (1 - LEXICAL) * meaning[index] + LEXICAL * word[index] : word[index], passage: best[index] }))
    .sort((a, b) => b.score - a.score)
}
