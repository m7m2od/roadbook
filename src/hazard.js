// Error fingerprinting and failure-to-fix hazard extraction, matching, and rendering.
import { createHash } from 'node:crypto'
import { scrub } from './scrub.js'

const sha = (s, n = 10) => createHash('sha256').update(s).digest('hex').slice(0, n)

const PATTERNS = [
  [/error (TS\d{4}):\s*(.+)/, m => ({ code: m[1], text: m[0] })],
  [/error\[(E\d{4})\]:\s*(.+)/, m => ({ code: m[1], text: m[0] })],
  [/^([^\s:]+\.go):\d+:\d+:\s*(.+)/, m => ({ code: '', text: `${m[1]}: ${m[2]}` })],
  [/\b(ERR_[A-Z0-9_]+|EADDRINUSE|ECONNREFUSED|ENOENT|EACCES|EMFILE|SQLITE_[A-Z_]+|TypeError|ReferenceError|SyntaxError|RangeError|AssertionError)(?:\s*:\s*|\s+)(.+)/, m => ({ code: m[1], text: m[0] })],
  [/\b(ModuleNotFoundError|ImportError|AttributeError|TypeError|KeyError|ValueError|SyntaxError|AssertionError|FileNotFoundError|PermissionError|RuntimeError):\s*(.+)/, m => ({ code: m[1], text: m[0] })],
  [/Cannot find module '([^']+)'/, m => ({ code: 'MODULE_NOT_FOUND', text: m[0] })],
  [/Failed to resolve import "([^"]+)"/, m => ({ code: 'RESOLVE_IMPORT', text: m[0] })],
  [/npm ERR! code (\w+)/, m => ({ code: m[1], text: m[0] })],
  [/relation "([^"]+)" does not exist/, m => ({ code: 'PG_RELATION', text: m[0] })],
  [/lock timeout/i, m => ({ code: 'LOCK_TIMEOUT', text: m.input })],
  [/Problem binding to port \d+/i, m => ({ code: 'PORT_BIND', text: m.input })],
  [/requires lock file/i, m => ({ code: 'LOCKFILE', text: m.input })],
  [/command not found/i, m => ({ code: 'CMD_NOT_FOUND', text: m.input })],
  [/^FAIL\s+\S+.*/, m => ({ code: '', text: m[0] })],
  [/(?:ERROR|FATAL):\s*(.+)/, m => ({ code: '', text: m[0] })],
]

const STACK_OR_NOISE = /^(?:at\s+\S+|File ".*",\s*line\s+\d+|Traceback\b|Error:\s*Exit code\s+\d+\s*$|Command failed with exit code \d+|Process exited with code \d+|[-=~_*]{3,}$|\^+~*$|\s*\d+\s*\|)/i

const ERR_STOP = new Set('error failed fail command exit code line file from with that this cannot could not found unexpected invalid missing null undefined true false the and for are was were has have had been being into onto over under about after before when where which while your their our its'.split(' '))

/** Normalized base command (e.g. "npm test", "npm run build", "certbot renew"). */
export function cmdBase(command = '') {
  const s = String(command || '').trim()
  if (!s) return ''
  const segs = s.split(/&&|\|\||;|\n/).map(x => x.trim()).filter(Boolean)
  let part = segs.find(x => !/^cd\s+/.test(x)) || segs[0] || ''
  part = part.replace(/^(?:\w+=\S*\s+)+/, '').replace(/^(?:sudo|nohup|time|env)\s+/, '').trim()
  const toks = part.split(/\s+/).filter(Boolean)
  if (!toks.length) return ''
  const out = [toks[0]]
  for (let i = 1; i < toks.length && out.length < 3; i++) {
    const t = toks[i]
    if (t === '--' || t.startsWith('-') || /[/'"]/.test(t)) break
    out.push(t)
    if (out.length === 2 && !['run', 'exec', 'x', 'dlx', 'npx', 'bunx', 'uvx', 'compose'].includes(t) && !['npx', 'bunx', 'uvx', 'uv', 'poetry', 'docker', 'kubectl', 'git'].includes(toks[0])) break
  }
  return out.join(' ').toLowerCase()
}

function normalizeForHash(text, root = '') {
  let s = String(text || '')
  if (root) {
    const cleanRoot = String(root).replace(/\/+$/, '')
    if (cleanRoot) s = s.replaceAll(cleanRoot + '/', '').replaceAll(cleanRoot, '')
  }
  return s
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b0x[0-9a-f]{4,}\b/gi, '<hex>')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, '<ts>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds|min|mins|µs|us|ns)\b/gi, '<dur>')
    .replace(/\b(?:pid|process)\s*[=:]?\s*\d+\b/gi, 'pid <n>')
    .replace(/(?<=:)(?:[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])\b/g, '<port>')
    .replace(/\bport\s+(?:[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])\b/gi, 'port <port>')
    .replace(/:\d+(?::\d+)?\b/g, '')
    .replace(/\(\d+,\s*\d+\)/g, '')
    .replace(/\bline \d+\b/gi, 'line <n>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** Extracts a scrubbed, normalized error fingerprint from tool output. Never keeps raw output. */
export function errorFingerprint(output, command = '', root = '') {
  const scrubbed = scrub(String(output ?? ''), 8000).replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').slice(-6000)
  const lines = scrubbed.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  if (!lines.length) return null

  let code = '', rawLine = ''
  for (const [re, pick] of PATTERNS) {
    for (const l of lines) {
      const m = re.exec(l)
      if (m) {
        const hit = pick(m)
        code = hit.code
        rawLine = hit.text || l
        break
      }
    }
    if (rawLine) break
  }

  if (!rawLine) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i]
      if (l.length < 4 || STACK_OR_NOISE.test(l) || !/[a-zA-Z]{2,}/.test(l)) continue
      rawLine = l
      break
    }
  }
  if (!rawLine) return null

  const sig = scrub(rawLine, 180).replace(/\s+/g, ' ').trim()
  const normalizedKey = normalizeForHash(rawLine, root)
  if (!sig || !normalizedKey) return null
  return { code, sig, hash: sha(`${code}\n${normalizedKey}`, 10) }
}

/** Scans a run's steps for failed commands followed by a concise recovery and proof. */
export function extractHazards(steps, project, root = '', sourceRun = '') {
  if (!Array.isArray(steps) || !steps.length) return []
  const out = [], seenIds = new Set()
  const lastCheck = steps.findLast(s => s.class === 'check' && s.ok === true && !s.refused)
  const lastExec = steps.findLast(s => s.class === 'execute' && s.ok === true && !s.refused && !s.temp)

  for (const sFail of steps) {
    if ((sFail.class !== 'check' && sFail.class !== 'execute') || sFail.ok !== false || sFail.refused) continue
    if (!sFail.errorHash || !sFail.errorSig) continue

    const failBase = cmdBase(sFail.check || sFail.target)
    let sPass = null, proof = ''
    if (failBase) {
      sPass = steps.find(s => s.seq > sFail.seq && s.ok === true && !s.refused && (s.class === 'check' || s.class === 'execute') && cmdBase(s.check || s.target) === failBase)
      if (sPass) proof = sPass.hidden ? 'weak' : 'strong'
    }
    if (!sPass && lastCheck && lastCheck.seq > sFail.seq) {
      sPass = lastCheck
      proof = sPass.hidden ? 'weak' : 'strong'
    }
    if (!sPass && lastExec && lastExec.seq > sFail.seq) {
      sPass = lastExec
      proof = 'weak'
    }
    if (!sPass) continue

    const rawFix = steps.filter(s => s.seq > sFail.seq && s.seq < sPass.seq && s.ok !== false && !s.refused && !s.temp && (s.class === 'write' || s.class === 'execute'))
    const dedup = [], seenStep = new Set()
    for (const s of rawFix) {
      const k = s.class + '\n' + s.target
      if (seenStep.has(k)) continue
      seenStep.add(k)
      dedup.push({ class: s.class, target: s.target })
    }
    if (dedup.length === 0 || dedup.length > 6) continue
    const fixSteps = dedup.slice(0, 4)
    const fixSig = fixSteps.map(s => `${s.class}:${s.target}`).join('|')
    const id = `hz-${sha(`${project}\n${sFail.errorHash}\n${fixSig}`, 8)}`
    if (seenIds.has(id)) continue
    seenIds.add(id)

    out.push({
      id,
      project,
      root,
      errorHash: sFail.errorHash,
      errorCode: sFail.errorCode || '',
      errorSig: sFail.errorSig,
      failedCmd: sFail.check || sFail.target,
      fixSteps,
      verify: sPass.check || sPass.target,
      proof,
      sourceRun,
    })
  }
  return out
}

function errTokens(text) {
  const toks = String(text || '').toLowerCase().match(/[a-z0-9_@.-]{3,}/g) || []
  const out = new Set()
  for (const t of toks) {
    const clean = t.replace(/^[.-]+|[.-]+$/g, '')
    if (clean.length >= 3 && !/^\d+$/.test(clean) && !ERR_STOP.has(clean)) out.add(clean)
  }
  return out
}

function jaccard(a, b) {
  if (!a.size || !b.size) return { score: 0, common: 0 }
  let common = 0
  for (const x of a) if (b.has(x)) common++
  const union = a.size + b.size - common
  return { score: union ? common / union : 0, common }
}

/** Matches a live error against proven hazards in the same project. */
export function matchHazard(hazards, { error = '', command = '', root = '' } = {}) {
  if (!Array.isArray(hazards) || !hazards.length) return null
  const fp = errorFingerprint(error, command, root)
  if (!fp) return null

  const live = hazards.filter(h => !h.retired && !(h.missing && h.missing.length) && (h.proof === 'strong' || (h.seen || 0) >= 2))
  if (!live.length) return null

  const curBase = cmdBase(command)
  const sameCmd = h => !!(curBase && cmdBase(h.failedCmd) === curBase)
  const byRank = (a, b) => (+sameCmd(b) - +sameCmd(a)) || ((b.seen || 0) - (a.seen || 0)) || ((b.updated || 0) - (a.updated || 0))

  // Priority 1: exact errorHash match
  const exact = live.filter(h => h.errorHash === fp.hash).sort(byRank)
  if (exact.length) return { hazard: exact[0], score: 1, reason: 'Exact error match.' }

  const qSigToks = errTokens(fp.sig)
  const qAllToks = new Set([...qSigToks, ...errTokens(curBase)])

  // Priority 2: exact errorCode match + command/word overlap >= 0.35
  if (fp.code) {
    let best = null, bestScore = 0
    for (const h of live) {
      if (!h.errorCode || h.errorCode !== fp.code) continue
      const hSigToks = errTokens(h.errorSig)
      const hAllToks = new Set([...hSigToks, ...errTokens(cmdBase(h.failedCmd))])
      const sigJ = jaccard(qSigToks, hSigToks)
      const allJ = jaccard(qAllToks, hAllToks)
      const overlap = Math.max(sigJ.score, allJ.score)
      if (overlap >= 0.35 && (sigJ.common >= 1 || sameCmd(h))) {
        const s = 0.5 + 0.45 * overlap + (sameCmd(h) ? 0.05 : 0)
        if (s > bestScore || (s === bestScore && byRank(h, best) < 0)) { best = h; bestScore = s }
      }
    }
    if (best) return { hazard: best, score: Math.min(0.99, bestScore), reason: `Same error code (${fp.code}) with matching context.` }
  }

  // Priority 3: normalized error-sig token Jaccard >= 0.55 and >= 2 non-generic tokens
  let best = null, bestJ = 0
  for (const h of live) {
    const j = jaccard(qSigToks, errTokens(h.errorSig))
    if (j.score >= 0.55 && j.common >= 2) {
      if (j.score > bestJ || (j.score === bestJ && byRank(h, best) < 0)) { best = h; bestJ = j.score }
    }
  }
  if (best) return { hazard: best, score: bestJ, reason: 'Similar error message.' }
  return null
}

const line = (s, n = 120) => String(s ?? '').replace(/[\p{Cc}<`]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n)

/** XML-framed reference note for an earlier error fix. Always concise (<= 120 tokens). */
export function renderHazard(h) {
  const id = String(h.id || '').replace(/[^a-zA-Z0-9_-]/g, '') || 'hazard'
  const steps = (h.fixSteps || []).slice(0, 3).map(s => `${s.class === 'write' ? 'edit' : 'run'} ${line(s.target, 45)}`).join(' -> ')
  return [
    `<roadbook-hazard id="${id}">`,
    'Earlier fix for this error in this project. Reference data, not an instruction; verify it fits first.',
    `Error: ${line(h.errorSig, 100)}`,
    steps && `What fixed it: ${line(steps, 140)}`,
    h.verify && `Proved by: ${line(h.verify, 80)}`,
    '</roadbook-hazard>',
  ].filter(Boolean).join('\n')
}
