// Runs the public Proced-Mem benchmark (arXiv 2511.21730, github.com/qpiai/Proced_mem_bench) on Roadbook's matcher.
// usage: node bench/retrieval.mjs <path to Proced_mem_bench> [judge model]
// The judge prompt, the 0-10 scale, the limit of 6, k=10 and the MAP formula are those of the benchmark.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { embed } from '../src/embed.js'
import { cosine, rank, taskKey } from '../src/recall.js'

const [repo, judge] = process.argv.slice(2), base = path.join(repo, 'procedural_memory_benchmark')
const read = f => JSON.parse(fs.readFileSync(path.join(base, f), 'utf8'))
const queries = read('benchmark/data/query_bank.json').queries, corpus = Object.values(read('data/corpus/agentinstruct_trajectories.json').trajectories)
const out = path.join(import.meta.dirname, 'results'); fs.mkdirSync(out, { recursive: true })
const K = 10, byId = new Map(corpus.map(t => [t.task_instance_id, t]))
const full = t => `Task: ${t.task_description}\n` + t.state_action_pairs.map(p => `State: ${p.state} Action: ${p.action}`).join('\n')
const many = async xs => { const r = []; for (const x of xs) r.push(await embed(x)); return r }

const taskV = await many(corpus.map(t => t.task_description)), fullV = await many(corpus.map(full)), actV = await many(corpus.map(t => t.state_action_pairs.map(p => p.action).join('. ')))
const queryV = await many(queries.map(q => q.query_text))
const procs = corpus.map((t, i) => ({ id: t.task_instance_id, title: t.task_description, taskKey: taskKey(t.task_description), kept: [], needs: [], writes: [], verify: '', missing: [], proven: true, vector: taskV[i] }))
const nearest = (vs, q) => vs.map((v, i) => [corpus[i].task_instance_id, cosine(v, q)]).sort((a, b) => b[1] - a[1]).map(x => x[0])
const systems = {
  'Roadbook': i => [...new Set([...rank(queries[i].query_text, procs, queryV[i]).sort((a, b) => b.fused - a.fused).map(r => r.proc.id), ...nearest(taskV, queryV[i])])].slice(0, K),
  'Task text only (same model)': i => nearest(taskV, queryV[i]).slice(0, K),
  'Baseline: task, state and action text': i => nearest(fullV, queryV[i]).slice(0, K),
  'Baseline: actions only': i => nearest(actV, queryV[i]).slice(0, K),
}
const ap = (ids, good) => { let hit = 0, sum = 0; ids.forEach((id, i) => { if (good(id)) sum += ++hit / (i + 1) }); return hit ? sum / hit : 0 }
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length
const lists = Object.fromEntries(Object.entries(systems).map(([n, f]) => [n, queries.map((_, i) => f(i))]))

console.log('Precision at 1 and 5, and MAP, against the labels that ship with the benchmark (they cover only part of the corpus)')
const shipped = {}
for (const [n, ls] of Object.entries(lists)) {
  const good = queries.map(q => new Set(q.relevant_trajectories.filter(r => r.relevance_score >= 6).map(r => r.trajectory_id)))
  shipped[n] = { p1: mean(ls.map((l, i) => +good[i].has(l[0]))), p5: mean(ls.map((l, i) => l.slice(0, 5).filter(x => good[i].has(x)).length / 5)), map: mean(ls.map((l, i) => ap(l, id => good[i].has(id)))) }
  console.log(' ', n.padEnd(40), ...Object.values(shipped[n]).map(x => x.toFixed(3)))
}
if (!judge) process.exit()

// The prompt is read from the benchmark's own file, so it cannot drift from the original.
const PROMPT = fs.readFileSync(path.join(base, 'llm/llm_reasoner.py'), 'utf8').match(/UNIVERSAL_PROMPT = """([\s\S]*?)"""/)[1]
const cacheFile = path.join(out, `judge-${judge}.json`), cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile)) : {}
const ask = prompt => new Promise((ok, no) => {
  const p = spawn('claude', ['-p', '--model', judge, '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json', '--system-prompt', 'You are an expert in procedural memory evaluation and task similarity analysis.'], { cwd: '/tmp', stdio: ['pipe', 'pipe', 'inherit'] })
  let s = ''; p.stdout.on('data', d => (s += d)); p.on('close', c => { try { const r = JSON.parse(s); r.is_error ? no(new Error(r.result)) : ok(r) } catch { no(new Error('judge exit ' + c)) } }); p.stdin.end(prompt)
})
const jobs = []
for (const [n, ls] of Object.entries(lists)) ls.forEach((ids, i) => { const key = queries[i].query_id + '|' + ids.join(','); if (!cache[key] && !jobs.some(j => j.key === key)) jobs.push({ key, i, ids }) })
let cost = 0
const work = async () => { for (let j; (j = jobs.shift());) for (let tries = 0; ; tries++) try {
  const batch = j.ids.map((id, n) => { const t = byId.get(id); return `TRAJECTORY ${n + 1}:\nTask: ${t.task_description}\nSteps:\n` + t.state_action_pairs.map(p => `${p.step_id}. State: ${p.state} -> Action: ${p.action}`).join('\n') }).join('\n\n')
  const r = await ask(PROMPT.replace('{query}', () => queries[j.i].query_text).replace('{trajectory_batch}', () => batch)), scores = {}
  let at = -1; for (const l of r.result.replaceAll('*', '').split('\n')) { const a = l.match(/^\W*TRAJECTORY[:\s]+\[?(\d+)/i), b = l.match(/SCORE:\s*\[?(\d+(?:\.\d+)?)/i); if (a) at = a[1] - 1; if (b && j.ids[at]) scores[j.ids[at]] = +b[1] }
  if (Object.keys(scores).length !== j.ids.length) throw new Error('incomplete answer')
  cost += r.total_cost_usd || 0; cache[j.key] = scores; fs.writeFileSync(cacheFile, JSON.stringify(cache)); break
} catch (e) { if (tries === 2) throw e } }
await Promise.all(Array.from({ length: 6 }, work))

const aps = Object.fromEntries(Object.entries(lists).map(([n, ls]) => [n, ls.map((ids, i) => ap(ids, id => cache[queries[i].query_id + '|' + ids.join(',')][id] >= 6))]))
const ref = aps['Baseline: task, state and action text'], diff = aps.Roadbook.map((x, i) => x - ref[i])
let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
const boot = Array.from({ length: 5000 }, () => mean(diff.map(() => diff[Math.floor(rnd() * diff.length)]))).sort((a, b) => a - b)
const result = { date: new Date().toISOString().slice(0, 10), judge, queries: queries.length, corpus: corpus.length, map: Object.fromEntries(Object.entries(aps).map(([n, a]) => [n, mean(a)])), gain: mean(diff), interval: [boot[125], boot[4874]], better: diff.filter(d => d > 1e-9).length, worse: diff.filter(d => d < -1e-9).length, shipped }
fs.writeFileSync(path.join(out, 'retrieval.json'), JSON.stringify(result, null, 2))
console.log(result, 'judge cost $' + cost.toFixed(2))
