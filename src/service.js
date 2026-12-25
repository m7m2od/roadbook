// The steps shared by the command line, the hooks, the MCP server and the dashboard.
import fs from 'node:fs'
import path from 'node:path'
import { embed } from './embed.js'
import { hash } from './extract.js'
import { chain, isVague, preferred, rank, render, renderChain, splitTask, taskKey } from './recall.js'
import { withDrift } from './drift.js'
import { firstLine, projectOf } from './store.js'
import { sync } from './team.js'

export async function record(store, trace) {
  const r = store.record(trace)
  if (r.stored) {
    const p = store.db.prepare('SELECT vector, title FROM procedures WHERE id=?').get(r.procedure)
    if (!p.vector) { const v = await embed(p.title); if (v) store.setVector(r.procedure, v) }
  }
  return r
}

/** Look first with words. Use the model only when words did not settle it. */
export async function recall(store, task, { project = null, all = false, meaning = 'auto', except = new Set() } = {}) {
  const t0 = performance.now(), text = firstLine(task)
  const procs = preferred(store.procedures(project)).filter(p => !except.has(p.id))
  for (const p of procs) if (p.source === 'team' && !p.vector) { const v = await embed(p.title); if (!v) break; p.vector = v; store.setVector(p.id, v) }
  let hits = rank(text, procs), vector = null
  if (procs.length && (meaning === 'always' || !hits.some(h => h.decision === 'use'))) { vector = await embed(text); if (vector) hits = rank(text, procs, vector) }
  return { task: text, hits: all ? hits : hits.slice(0, 5), use: hits.find(h => h.decision === 'use') || null, meaningUsed: !!vector, searched: procs.length, ms: performance.now() - t0 }
}

export async function plan(store, task, project, root) {
  const procs = preferred(store.procedures(project)), vectors = new Map()
  for (const part of splitTask(task)) vectors.set(part, await embed(part))
  return chain(task, procs, vectors, f => !!root && fs.existsSync(path.resolve(root, f)))
}

/** Runs before each prompt. Returns the text to hand over, or '' to stay silent. */
export async function onPrompt(store, { session_id, prompt, cwd }) {
  if (store.consent === 'off' || !prompt || isVague(firstLine(prompt)) || store.excluded(cwd)) return ''
  const { project, root } = projectOf(cwd), t0 = performance.now()
  sync(store, root, project)
  const except = new Set([...store.recalledIn(session_id), ...store.learnedIn(session_id)])
  const log = (procedure, arm, reason) => { if (store.consent === 'on') store.logRecall({ session: session_id, project, task: prompt, procedure, arm, reason, ms: performance.now() - t0 }) }
  if (splitTask(firstLine(prompt)).length > 1) {
    const c = await plan(store, firstLine(prompt), project, root)
    const steps = c.steps.filter(s => !except.has(s.proc.id))
    if (steps.length > 1) { log(steps.at(-1).proc.id, 'plan', `Plan of ${steps.length} procedures.`); return renderChain({ ...c, steps }) }
  }
  const { use } = await recall(store, prompt, { project, except })
  if (!use) return ''
  // Hold some matches back, so that "with memory" can be compared with "without" on the same kind of task.
  const held = store.consent === 'on' && parseInt(hash(session_id + taskKey(firstLine(prompt))), 16) / 0xffffffff < store.holdout
  log(use.proc.id, held ? 'held back' : 'memory', use.reason)
  if (held) return ''
  await withDrift([use.proc]); return render(use.proc)
}

const median = xs => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null }
/** Compare runs of the same task only, and only runs that reached a proven result. */
export function savings(runs) {
  const groups = Map.groupBy(runs.filter(r => r.outcome === 'passed' && r.arm !== 'plan'), r => r.project + '\n' + (r.recalled_id || r.procedure_id))
  const pairs = []
  for (const g of groups.values()) {
    const withM = g.filter(r => r.arm === 'memory'), without = g.filter(r => r.arm !== 'memory')
    if (withM.length && without.length) pairs.push({ task: without.at(-1).task, id: withM[0].recalled_id, withRuns: withM.length, withoutRuns: without.length, heldBack: without.filter(r => r.arm === 'held back').length,
      calls: [median(without.map(r => r.calls)), median(withM.map(r => r.calls))], tokens: [median(without.map(r => r.tokens).filter(Boolean)), median(withM.map(r => r.tokens).filter(Boolean))], cost: [median(without.map(r => r.cost).filter(c => c !== null)), median(withM.map(r => r.cost).filter(c => c !== null))], seconds: [median(without.filter(r => r.started).map(r => (r.ended - r.started) / 1000)), median(withM.filter(r => r.started).map(r => (r.ended - r.started) / 1000))] })
  }
  const total = k => pairs.reduce((t, p) => (p[k][0] === null || p[k][1] === null ? t : [t[0] + p[k][0], t[1] + p[k][1]]), [0, 0])
  const share = k => { const [a, b] = total(k); return a ? (b - a) / a : null }
  return { pairs, calls: share('calls'), tokens: share('tokens'), cost: share('cost'), seconds: share('seconds'), withRuns: pairs.reduce((n, p) => n + p.withRuns, 0), withoutRuns: pairs.reduce((n, p) => n + p.withoutRuns, 0) }
}
