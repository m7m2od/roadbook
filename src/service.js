// The steps shared by the command line, the hooks, the MCP server and the dashboard.
import fs from 'node:fs'
import path from 'node:path'
import { activeContext, withDrift } from './drift.js'
import { embed } from './embed.js'
import { hash } from './extract.js'
import { matchHazard, renderHazard } from './hazard.js'
import { chain, detectPatterns, isActionableGeneric, isFiller, isVague, matchPattern, preferred, rank, render, renderChain, renderPattern, splitTask, taskKey } from './recall.js'
import { firstLine, projectOf } from './store.js'
import { sync } from './team.js'

function embedText(p) {
  const writes = (Array.isArray(p.writes) ? p.writes : JSON.parse(p.writes || '[]')).join(' ')
  const verify = p.verify || ''
  return `${p.title}${writes ? '\n' + writes : ''}${verify ? '\n' + verify : ''}`
}

export async function record(store, trace) {
  const r = store.record(trace)
  if (r.stored) {
    const p = store.db.prepare('SELECT vector, title, writes, verify FROM procedures WHERE id=?').get(r.procedure)
    if (p && !p.vector) { const v = await embed(embedText(p)); if (v) store.setVector(r.procedure, v) }
  }
  return r
}

function normalizeFiles(files) {
  if (!files) return null
  if (Array.isArray(files)) return { dirty: files, recent: [] }
  if (typeof files === 'object') return { dirty: files.dirty || [], recent: files.recent || [] }
  return null
}

/** Look first with words. Use the model only when words did not settle it. */
export async function recall(store, task, { project = null, all = false, meaning = 'auto', except = new Set(), files = null, root = null, useGit = true, rawTask = null } = {}) {
  const t0 = performance.now(), text = firstLine(task)
  const procs = preferred(store.procedures(project)).filter(p => !except.has(p.id))
  for (const p of procs) if (p.source === 'team' && !p.vector) { const v = await embed(embedText(p)); if (!v) break; p.vector = v; store.setVector(p.id, v) }
  const activeFiles = normalizeFiles(files) || (root && useGit !== false ? await activeContext(root) : { dirty: [], recent: [] })
  const opts = { activeFiles, rawTask: rawTask ?? task }
  let hits = rank(text, procs, null, opts), vector = null
  if (procs.length && (meaning === 'always' || !hits.some(h => h.decision === 'use'))) {
    vector = await embed(text)
    if (vector) hits = rank(text, procs, vector, opts)
  }
  return { task: text, hits: all ? hits : hits.slice(0, 5), use: hits.find(h => h.decision === 'use') || null, meaningUsed: !!vector, searched: procs.length, ms: performance.now() - t0 }
}

export async function plan(store, task, project, root) {
  const procs = preferred(store.procedures(project)), vectors = new Map()
  for (const part of splitTask(task)) vectors.set(part, await embed(part))
  return chain(task, procs, vectors, f => !!root && fs.existsSync(path.resolve(root, f)))
}

const EXPLICIT_ERROR = /\b(?:error TS\d{4}|error\[E\d{4}\]|ERR_[A-Z0-9_]+|EADDRINUSE|ECONNREFUSED|ENOENT|EACCES|EMFILE|SQLITE_[A-Z_]+|TypeError|ReferenceError|SyntaxError|RangeError|AssertionError|ModuleNotFoundError|ImportError|AttributeError|KeyError|ValueError|FileNotFoundError|PermissionError|RuntimeError|Traceback|Cannot find module|Failed to resolve import|npm ERR!|does not exist|lock timeout|Problem binding to port|command not found)\b|^\s*at\s+\S+:\d+/m
const PATH_HINT = /(?:^|[\s`'"])[\w.-]+\/[\w./-]+\.[a-z0-9]{1,8}\b/i

/** Runs before each prompt. Returns the text to hand over, or '' to stay silent. */
export async function onPrompt(store, { session_id, prompt, cwd }) {
  if (store.consent === 'off' || !prompt || store.excluded(cwd)) return ''
  const first = firstLine(prompt)
  if (!first || isFiller(first)) return ''
  const { project, root } = projectOf(cwd), t0 = performance.now()
  const explicitErr = EXPLICIT_ERROR.test(prompt)
  const vague = isVague(first)
  const activeFiles = await activeContext(root)
  if (vague && !(isActionableGeneric(first) && activeFiles.dirty.length > 0) && !explicitErr && !PATH_HINT.test(prompt)) return ''

  sync(store, root, project)
  const except = new Set([...store.recalledIn(session_id), ...store.learnedIn(session_id)])
  const log = (procedure, arm, reason, extra = {}) => {
    if (store.consent === 'on') store.logRecall({ session: session_id, project, task: prompt, procedure, arm, reason, ms: performance.now() - t0, ...extra })
  }

  if (!vague && splitTask(first).length > 1) {
    const c = await plan(store, first, project, root)
    const steps = c.steps.filter(s => !except.has(s.proc.id))
    if (steps.length > 1) { log(steps.at(-1).proc.id, 'plan', `Plan of ${steps.length} procedures.`); return renderChain({ ...c, steps }) }
  }

  const { use } = await recall(store, first, { project, except, files: activeFiles, rawTask: prompt })
  if (use) {
    // Hold some matches back, so that "with memory" can be compared with "without" on the same kind of task.
    const held = store.consent === 'on' && parseInt(hash(session_id + taskKey(first)), 16) / 0xffffffff < store.holdout
    log(use.proc.id, held ? 'held back' : 'memory', use.reason)
    if (held) return ''
    await withDrift([use.proc])
    return render(use.proc)
  }

  // No procedure matched: check if the prompt contains an explicit error/traceback matching a proven hazard.
  if (explicitErr) {
    const hit = matchHazard(store.hazards(project), { error: prompt, root })
    if (hit && !except.has(hit.hazard.id)) {
      const hzKey = 'hazard:' + hit.hazard.errorHash
      const seenKey = session_id && store.db.prepare('SELECT 1 FROM recalls WHERE session=? AND task_key=?').get(session_id, hzKey)
      if (!seenKey) {
        log(hit.hazard.id, 'hazard', hit.reason, { task_key: hzKey, task: hit.hazard.errorSig })
        if (store.consent === 'on') store.markHazardRecalled(hit.hazard.id)
        return renderHazard(hit.hazard)
      }
    }
  }

  // Fallback: check recurring structural project patterns when prompt is specific.
  if (!vague) {
    const procs = preferred(store.procedures(project))
    const patHit = matchPattern(first, detectPatterns(procs))
    if (patHit) {
      const patId = 'pattern:' + patHit.pattern.key
      const alreadyGiven = except.has(patId) || patHit.pattern.examples.some(e => except.has(e.id))
      if (!alreadyGiven) {
        log(patId, 'pattern', patHit.reason)
        return renderPattern(patHit.pattern)
      }
    }
  }
  return ''
}

const HOOK_REFUSED = /^(?:Permission (?:to use|for this action)|Claude requested permissions|The user doesn't want to|[^\n]{0,300}requires approval)/

/** Fast (<20ms) reflex lookup when a tool call fails. Zero git subprocesses, zero embeddings. */
export function onToolFailure(store, { session_id, cwd, error, command = '', is_interrupt = false }) {
  if (store.consent === 'off' || is_interrupt || !error || HOOK_REFUSED.test(String(error)) || store.excluded(cwd)) return ''
  const t0 = performance.now(), { project, root } = projectOf(cwd)
  const hazards = store.hazards(project)
  if (!hazards.length) return ''
  const hit = matchHazard(hazards, { error, command, root })
  if (!hit) return ''
  const hzKey = 'hazard:' + hit.hazard.errorHash
  if (session_id) {
    if (store.recalledIn(session_id).has(hit.hazard.id)) return ''
    if (store.db.prepare('SELECT 1 FROM recalls WHERE session=? AND task_key=?').get(session_id, hzKey)) return ''
  }
  if (store.consent === 'on' && session_id) {
    store.logRecall({ session: session_id, project, task_key: hzKey, task: hit.hazard.errorSig, procedure: hit.hazard.id, arm: 'hazard', reason: hit.reason, ms: performance.now() - t0 })
    store.markHazardRecalled(hit.hazard.id)
  }
  return renderHazard(hit.hazard)
}

/** Explicit lookup of a proven recovery hazard for an error string. */
export function recover(store, error, { project = null, command = '', root = '' } = {}) {
  if (!project && root) project = projectOf(root).project
  const hit = matchHazard(store.hazards(project), { error, command, root })
  if (!hit) return { hazard: null, score: 0, reason: '', text: '' }
  return { hazard: hit.hazard, score: hit.score, reason: hit.reason, text: renderHazard(hit.hazard) }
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
