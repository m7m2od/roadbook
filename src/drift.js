// Has the code moved on since a procedure was proved? Asks git how often and how much its files changed after that.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { scrub } from './scrub.js'

const run = promisify(execFile), cache = new Map(), ctxCache = new Map()
const SHA = /^[0-9a-f]{40}$/i

/** Reads .git/HEAD directly from disk (no subprocess). Handles worktrees, symbolic refs, packed-refs, and detached HEAD. */
export function readGitHead(root) {
  if (!root) return ''
  try {
    const dotGit = path.join(root, '.git')
    if (!fs.existsSync(dotGit)) return ''
    let gitDir = dotGit
    if (fs.statSync(dotGit).isFile()) {
      const m = fs.readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)$/m)
      if (!m) return ''
      gitDir = path.resolve(root, m[1].trim())
    }
    let commonDir = gitDir
    const commonFile = path.join(gitDir, 'commondir')
    if (fs.existsSync(commonFile)) commonDir = path.resolve(gitDir, fs.readFileSync(commonFile, 'utf8').trim())
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim()
    if (SHA.test(head)) return head.toLowerCase()
    if (!head.startsWith('ref:')) return ''
    const ref = head.slice(4).trim()
    for (const base of [gitDir, commonDir]) {
      const refFile = path.join(base, ref)
      if (fs.existsSync(refFile)) {
        const sha = fs.readFileSync(refFile, 'utf8').trim()
        if (SHA.test(sha)) return sha.toLowerCase()
      }
    }
    const packed = path.join(commonDir, 'packed-refs')
    if (fs.existsSync(packed)) {
      for (const line of fs.readFileSync(packed, 'utf8').split('\n')) {
        if (!line || line.startsWith('#') || line.startsWith('^')) continue
        const sp = line.indexOf(' ')
        if (sp > 0 && line.slice(sp + 1).trim() === ref) {
          const sha = line.slice(0, sp).trim()
          if (SHA.test(sha)) return sha.toLowerCase()
        }
      }
    }
  } catch {}
  return ''
}

function parseLog(stdout) {
  return stdout.split('\x01').slice(1).map(chunk => {
    const lines = chunk.split('\n'), head = lines[0] || ''
    const sep = head.indexOf('\x02')
    const t = +(sep >= 0 ? head.slice(0, sep) : head).trim() * 1000
    const subject = sep >= 0 ? scrub(head.slice(sep + 1).trim(), 100) : ''
    const files = new Map()
    for (let i = 1; i < lines.length; i++) {
      const l = lines[i]
      if (!l) continue
      const parts = l.split('\t')
      if (parts.length < 3) continue
      const file = parts.slice(2).join('\t').trim()
      if (!file) continue
      const added = parts[0] === '-' ? 0 : (parseInt(parts[0], 10) || 0)
      const deleted = parts[1] === '-' ? 0 : (parseInt(parts[1], 10) || 0)
      const prev = files.get(file)
      files.set(file, prev ? { added: prev.added + added, deleted: prev.deleted + deleted } : { added, deleted })
    }
    return { t, subject, files }
  })
}

const severity = (commits, added, deleted) => {
  const lines = added + deleted
  return commits >= 5 || lines >= 100 ? 'high' : commits >= 2 || lines >= 25 ? 'medium' : 'low'
}

/** Adds p.drift = [{file, commits, added, deleted, severity, subjects?}] to procedures of one project. */
async function drift(root, procs, fresh = false) {
  if (!root || !procs.length || !fs.existsSync(root)) return
  const since = Math.min(...procs.map(p => p.updated)), hit = !fresh ? cache.get(root) : null
  const single = procs.length === 1
  let log = hit && hit.since <= since && Date.now() - hit.at < 60e3 ? hit.log : null
  if (!log) try {
    const only = single ? ['--', ...procs[0].writes.filter(f => !/^[~/:-]/.test(f)).slice(0, 20).map(f => ':(literal)' + f)] : []
    if (only.length === 1) return
    const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-C', root, 'log', '-n', '3000', `--since=${Math.floor(since / 1000)}`, '--relative', '--no-renames', '--numstat', '--format=%x01%ct%x02%s', ...only], { timeout: 1500, maxBuffer: 2e7 })
    log = parseLog(stdout)
    if (!only.length) cache.set(root, { log, since, at: Date.now() })
  } catch { return }

  const curHead = readGitHead(root)
  for (const p of procs) {
    // When gitHead moved since recording, query exact commit range gitHead..HEAD for commits, subjects, and net line deltas.
    let rangeLog = null, diffStats = null
    if (p.gitHead && curHead && p.gitHead !== curHead && SHA.test(p.gitHead)) {
      const files = p.writes.filter(f => !/^[~/:-]/.test(f)).slice(0, 20).map(f => ':(literal)' + f)
      if (files.length) {
        try {
          const [rLog, rDiff] = await Promise.all([
            run('git', ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-C', root, 'log', '-n', '500', '--relative', '--no-renames', '--numstat', '--format=%x01%ct%x02%s', `${p.gitHead}..HEAD`, '--', ...files], { timeout: 800, maxBuffer: 5e6 }),
            run('git', ['-c', 'core.fsmonitor=false', '-C', root, 'diff', '--numstat', `${p.gitHead}..HEAD`, '--', ...files], { timeout: 800, maxBuffer: 5e6 }),
          ])
          rangeLog = parseLog(rLog.stdout)
          diffStats = new Map()
          for (const l of rDiff.stdout.split('\n')) {
            const parts = l.split('\t')
            if (parts.length < 3) continue
            const file = parts.slice(2).join('\t').trim()
            if (file) diffStats.set(file, { added: parts[0] === '-' ? 0 : (parseInt(parts[0], 10) || 0), deleted: parts[1] === '-' ? 0 : (parseInt(parts[1], 10) || 0) })
          }
        } catch {}
      }
    }

    // One minute of room when falling back to timestamp-based drift: the commit of the learned work itself is not a later change.
    const srcLog = rangeLog || log
    const out = []
    for (const file of p.writes) {
      let commits = 0, added = 0, deleted = 0
      const subjects = []
      for (const c of srcLog) {
        if (!rangeLog && c.t <= p.updated + 60e3) continue
        if (!c.files.has(file)) continue
        const st = c.files.get(file)
        commits++
        added += st.added
        deleted += st.deleted
        if (single && c.subject && subjects.length < 3) subjects.push(c.subject)
      }
      const d = diffStats?.get(file)
      if (d) {
        added = d.added
        deleted = d.deleted
        if (!commits && (added || deleted)) commits = 1
      }
      if (commits) {
        const entry = { file, commits, added, deleted, severity: severity(commits, added, deleted) }
        if (single) entry.subjects = subjects
        out.push(entry)
      }
    }
    p.drift = out
  }
}

export async function withDrift(procs, { fresh = false } = {}) {
  await Promise.all([...Map.groupBy(procs, p => p.root)].map(([root, ps]) => drift(root, ps, fresh)))
  return procs
}

/** Fast git working tree context (cached 5s per root): modified tracked files, or last commit's files if clean. */
export async function activeContext(root) {
  if (!root || !fs.existsSync(root)) return { dirty: [], recent: [] }
  const hit = ctxCache.get(root)
  if (hit && Date.now() - hit.at < 5000) return { dirty: hit.dirty, recent: hit.recent }
  try {
    const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', '-C', root, 'status', '--porcelain=v1', '-uno'], { timeout: 300, maxBuffer: 2e6 })
    const dirty = []
    for (const line of stdout.split('\n')) {
      if (line.length < 4) continue
      let f = line.slice(3).trim()
      if (f.includes(' -> ')) f = f.split(' -> ').at(-1).trim()
      if (f.startsWith('"') && f.endsWith('"')) f = f.slice(1, -1)
      if (f) dirty.push(f)
    }
    let recent = []
    if (!dirty.length) {
      try {
        const r = await run('git', ['-c', 'core.fsmonitor=false', '-C', root, 'diff-tree', '--root', '--no-commit-id', '--name-only', '-r', 'HEAD'], { timeout: 300, maxBuffer: 2e6 })
        recent = r.stdout.split('\n').map(l => l.trim()).filter(Boolean)
      } catch {}
    }
    ctxCache.set(root, { dirty, recent, at: Date.now() })
    return { dirty, recent }
  } catch {
    ctxCache.set(root, { dirty: [], recent: [], at: Date.now() })
    return { dirty: [], recent: [] }
  }
}
