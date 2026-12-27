// Finds dead ends that come back in different runs, and turns each one into a line for the project's instructions.
import fs from 'node:fs'
import path from 'node:path'
import { scrub } from './scrub.js'

const CAUSES = [[/^Searching/, 'Searching'], [/^Reading the web/, 'Reading the web'], [/^(This check|This call) failed/, 'Failed calls'], [/^Same as/, 'The same call again'], [/^It came after/, 'Work after the proof'], [/./, 'Other']]
const tick = t => '`' + t.replace(/[`\p{Cc}]+/gu, ' ').trim().slice(0, 160) + '`'
const most = xs => [...Map.groupBy(xs, x => x)].map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1])[0]

export function lessons(runs) {
  const causes = new Map(CAUSES.map(([, n]) => [n, 0])), items = []; let calls = 0
  for (const r of runs) for (const s of r.steps) { calls++; if (!s.kept) { const n = CAUSES.find(([re]) => re.test(s.why))[1]; causes.set(n, causes.get(n) + 1) } }
  for (const [project, rs] of Map.groupBy(runs, r => r.project)) {
    const seen = new Map(), add = (kind, target, run, more) => { const k = kind + '\n' + target; if (!seen.has(k)) seen.set(k, { kind, target, runs: new Set(), calls: 0, good: 0, next: [] }); const x = seen.get(k); x.runs.add(run); x.calls++; if (more) x.next.push(more) }
    const worked = new Set(), changed = new Set(rs.flatMap(r => r.steps.flatMap(s => s.writes || [])))
    for (const r of rs) r.steps.forEach((s, i) => {
      if (s.class === 'execute' && s.ok) worked.add(s.target)
      if (s.class === 'execute' && s.ok === false && !s.refused) add('fails', s.target, r.id)
      if (s.class === 'search' && /grep|glob|search/i.test(s.tool) && s.target) add('search', s.target, r.id, r.steps.slice(i + 1).find(n => n.class === 'read' && n.kept)?.target)
      if (s.class === 'read' && s.target && !/\s/.test(s.target)) add('open', s.target, r.id)
    })
    for (const x of seen.values()) {
      const n = x.runs.size, base = { project, kind: x.kind, target: x.target, runs: n, calls: x.calls }
      if (x.kind === 'fails' && n > 1 && !worked.has(x.target)) items.push({ ...base, line: `Do not run ${tick(x.target)}. It has failed every time.` })
      if (x.kind === 'search' && n > 2) { const [file, times] = most(x.next) || []; if (file && times > x.next.length / 2) items.push({ ...base, file, line: `For ${tick(x.target)}, start in ${tick(file)}.` }) }
      const tasks = new Set(rs.filter(r => x.runs.has(r.id)).map(r => r.task_key)).size
      if (x.kind === 'open' && tasks > 3 && !changed.has(x.target)) items.push({ ...base, tasks, line: `Read ${tick(x.target)} first. Many tasks need it.` })
    }
  }
  const order = { fails: 0, search: 1, open: 2 }
  return { calls, causes: [...causes].filter(c => c[1]).sort((a, b) => b[1] - a[1]), items: items.sort((a, b) => order[a.kind] - order[b.kind] || b.calls - a.calls).slice(0, 60) }
}

const START = '<!-- roadbook:lessons:start -->'
const END = '<!-- roadbook:lessons:end -->'
const UNSAFE_LINE = /\[secret\]|\[email\]|\[number\]|<!--|-->|[\p{Cc}]/u

function assertNoSymlinks(absRoot, absFile) {
  const rel = path.relative(absRoot, absFile)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Target file is outside the project folder.')
  let cur = absRoot
  for (const seg of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, seg)
    if (fs.lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${seg} is a link. Roadbook does not write through it.`)
  }
  if (fs.lstatSync(absFile + '.roadbook-tmp', { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Temporary file is a link. Roadbook does not write through it.')
}

function allIndices(text, needle) {
  const out = []
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) out.push(i)
  return out
}

function lineDiff(prev, next, eol) {
  const a = prev ? prev.split(eol) : [], b = next ? next.split(eol) : []
  const oldSet = new Set(a), newSet = new Set(b)
  return [...a.filter(l => !newSet.has(l)).map(l => '- ' + l), ...b.filter(l => !oldSet.has(l)).map(l => '+ ' + l)].join('\n')
}

/** Writes vetted lesson lines inside a fenced marker block, preserving everything outside byte-for-byte. */
export function applyLessons(file, items, { root, dryRun = false, max = 15 } = {}) {
  const absRoot = path.resolve(root || path.dirname(path.resolve(file)))
  const absFile = path.resolve(absRoot, file)
  assertNoSymlinks(absRoot, absFile)

  const seen = new Set(), kept = []
  for (const item of items || []) {
    if (kept.length >= max) break
    const line = scrub(item?.line || '', 200).trim()
    if (!line || UNSAFE_LINE.test(line) || seen.has(line)) continue
    const ref = item.kind === 'search' ? item.file : item.kind === 'open' ? item.target : ''
    if (ref && root && !fs.existsSync(path.resolve(absRoot, ref))) continue
    seen.add(line); kept.push(line)
  }

  const existed = fs.existsSync(absFile)
  const before = existed ? fs.readFileSync(absFile, 'utf8') : ''
  const eol = before.includes('\r\n') ? '\r\n' : '\n'
  const starts = allIndices(before, START), ends = allIndices(before, END)
  if (starts.length !== ends.length || starts.length > 1 || (starts.length === 1 && ends[0] < starts[0])) {
    throw new Error(`${file} has mismatched roadbook lesson markers. Fix or remove them before applying lessons.`)
  }

  const block = kept.length ? [START, ...kept.map(l => '- ' + l), END].join(eol) : [START, END].join(eol)
  let after = before, prevBlock = ''
  if (starts.length === 1) {
    prevBlock = before.slice(starts[0], ends[0] + END.length)
    after = before.slice(0, starts[0]) + block + before.slice(ends[0] + END.length)
  } else if (kept.length) {
    const sep = !before ? '' : before.endsWith(eol + eol) ? '' : before.endsWith(eol) ? eol : eol + eol
    after = before + sep + block + eol
  }

  const changed = after !== before
  const diff = changed ? lineDiff(prevBlock, kept.length || starts.length ? block : '', eol) : ''
  if (!dryRun && changed) {
    fs.mkdirSync(path.dirname(absFile), { recursive: true })
    assertNoSymlinks(absRoot, absFile)
    const tmp = absFile + '.roadbook-tmp'
    fs.writeFileSync(tmp, after, 'utf8')
    fs.renameSync(tmp, absFile)
  }
  return { file: absFile, changed, count: kept.length, diff, block }
}
