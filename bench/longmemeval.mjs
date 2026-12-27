// LongMemEval-S retrieval (ICLR 2025, arXiv 2410.10813) on the same `search` that `roadbook search` runs.
// usage: node bench/longmemeval.mjs <longmemeval_s_cleaned.json> [--words]
// Data: https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned
// Needs `roadbook model` first, unless --words. The first run embeds about 270,000 passages and takes an hour or more on a CPU.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SEARCH_MODEL, searchModel } from '../src/embed.js'
import { search } from '../src/search.js'
import { Store } from '../src/store.js'

const [file, mode] = process.argv.slice(2), words = mode === '--words'
const raw = fs.readFileSync(file), data = JSON.parse(raw)
let model = null
if (!words) {
  const fresh = await searchModel(), cache = new Store(path.join(os.tmpdir(), 'roadbook-longmemeval'))
  if (!fresh) throw new Error(`Run "roadbook model" first, to get ${SEARCH_MODEL}.`)
  model = { query: fresh.query, passages: texts => cache.vectors(texts, fresh.passages) }
}

// The weight of the word match was chosen on this third of the questions. The rest were not looked at until the end.
const isDev = q => parseInt(createHash('sha1').update(q.question_id).digest('hex').slice(0, 8), 16) % 100 < 32
const rows = []
for (const q of data) {
  const hits = await search(q.question, q.haystack_sessions, model)
  const ranked = [...new Set(hits.map(h => q.haystack_session_ids[h.index]))], gold = new Set(q.answer_session_ids)
  const top = k => ranked.slice(0, k), dcg = xs => xs.reduce((s, x, i) => s + x / Math.log2(i + 2), 0)
  rows.push({
    id: q.question_id, type: q.question_type, dev: isDev(q), abstain: q.question_id.endsWith('_abs'),
    any5: +top(5).some(x => gold.has(x)), all5: +[...gold].every(x => top(5).includes(x)), all10: +[...gold].every(x => top(10).includes(x)),
    ndcg10: dcg(top(10).map(x => +gold.has(x))) / dcg(Array(Math.min(10, gold.size)).fill(1)),
  })
  if (rows.length % 25 === 0) console.error(rows.length, 'of', data.length)
}

const score = xs => ({ n: xs.length, ...Object.fromEntries(['any5', 'all5', 'all10', 'ndcg10'].map(k => [k, +(100 * xs.reduce((a, x) => a + x[k], 0) / xs.length).toFixed(2)])) })
const answerable = rows.filter(r => !r.abstain)
const result = {
  date: new Date().toISOString().slice(0, 10), data: createHash('sha256').update(raw).digest('hex'), model: words ? 'words only' : SEARCH_MODEL,
  answerable: score(answerable), heldOut: score(answerable.filter(r => !r.dev)), dev: score(answerable.filter(r => r.dev)), everyQuestion: score(rows),
  byType: Object.fromEntries([...new Set(rows.map(r => r.type))].sort().map(t => [t, score(answerable.filter(r => r.type === t))])),
  missed: answerable.filter(r => !r.all5).map(r => r.id),
}
fs.writeFileSync(path.join(import.meta.dirname, 'results', `longmemeval${words ? '-words' : ''}.json`), JSON.stringify(result, null, 2) + '\n')
console.log(result)
