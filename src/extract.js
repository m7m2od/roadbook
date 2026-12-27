// Turns a list of tool calls into a procedure by fixed rules. No model: same trace, same result.
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { cmdBase, errorFingerprint } from './hazard.js'
import { scrub } from './scrub.js'

export const hash = (s, n = 8) => createHash('sha256').update(s).digest('hex').slice(0, n)

const TOOL_CLASS = {
  read: 'read', notebookread: 'read', view: 'read', read_file: 'read', view_file: 'read',
  edit: 'write', write: 'write', multiedit: 'write', notebookedit: 'write', apply_patch: 'write', write_file: 'write', str_replace: 'write', edit_file: 'write', create_file: 'write',
  grep: 'search', glob: 'search', search: 'search', ls: 'search', toolsearch: 'search', list: 'search', lsp: 'search',
  webfetch: 'browse', websearch: 'browse', navigate: 'browse',
  agent: 'other', task: 'other', todowrite: 'other', todoread: 'other', taskcreate: 'other', taskupdate: 'other', askuserquestion: 'other', skill: 'other', slashcommand: 'other', update_plan: 'other',
}
const RUNNER = String.raw`(?:(?:npx|bunx|uvx|pnpm|yarn|bun|npm|uv|poetry|python3?|node|time|env|exec|run|vp|turbo|nx|deno|ng|flutter|dart|mix|rails|rake|bazel|zig|-m|-s|--silent|--)\s+)*`
const CHECK = new RegExp(`^${RUNNER}(?:[\\w-]+:)*(?:test|tests|t|pytest|unittest|tox|nox|jest|vitest|mocha|playwright|tsc|eslint|ruff|mypy|pyright|biome|lint|typecheck|type-check|check|build|verify|ctest|rspec|phpunit|shellcheck|--test)(?=$|[\\s:.])`)
const CHECK_SUB = /^(?:cargo (?:test|build|check|clippy)|go (?:test|build|vet)|make(?: \S*(?:test|check|build|lint)\S*)?$|(?:\.\/)?gradlew? .*(?:test|build|check)|mvn .*(?:test|verify|package)|swift (?:test|build)|dotnet (?:test|build)|nginx -t|terraform (?:validate|plan)|xcodebuild|(?:ba)?sh \S*(?:test|check|verify)\S*|(?:\.\/|\S+\/)\S*(?:test|check|verify)\S*)/
const READ = /^(?:cat|head|tail|less|nl|wc|stat|file|jq|sed -n|awk)\b/
const LOOK = /^(?:grep|rg|find|fd|ls|tree|which|pwd|echo|printf|cd|sleep|true|export|set|source|type|date|du|df|ps|git (?:log|status|diff|show|branch|blame|ls-files|grep|rev-parse|remote|fetch|stash list|worktree list)|gh (?:pr|issue|run) (?:view|list|checks))\b/
const RANK = { search: 0, browse: 0, read: 1, execute: 2, check: 3 }

// Blank out quoted text and heredoc bodies so words inside them are not taken for commands.
const bare = c => c.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?(?:\n\2\b|$)/g, ' ').replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'Q').replace(/\\\n/g, ' ')

const FILE = /^[\w@~/.+-]*[\w@+-]\.[a-z]\w{0,9}$|(?:^|\/)(?:Dockerfile|Makefile)$/i
/** The files that a command reads and writes. It follows "cd", because agents often work as "cd folder && sed -n 1,80p file". */
function filesOf(command, dir) {
  const reads = [], writes = [], at = p => { p = p.replace(/^~(?=\/|$)/, os.homedir()); return dir ? path.resolve(dir, p) : p }
  // Files that a short script writes. shortcut: only names written out in the script, run the script's own parser if many are missed
  if (/\b(?:python3?|node)\b/.test(command)) {
    const names = new Map(); for (const m of command.matchAll(/\b(\w+)\s*=\s*(?:Path\()?(['"])([^'"\n]+)\2/g)) names.set(m[1], [...(names.get(m[1]) || []), m[3]])
    for (const m of command.matchAll(/(?:\bopen|writeFileSync|(Path))\(\s*(?:(['"])([^'"\n]+)\2|(\w+))\s*(\)\.write_text|,\s*['"][wa]b?['"]|,(?!\s*['"]r))/g)) if (m[1] ? m[5].startsWith(')') : /^writeFile/.test(m[0]) || /['"]/.test(m[5])) for (const f of m[3] ? [m[3]] : names.get(m[4]) || []) if (FILE.test(f)) writes.push(f)
    for (const m of command.matchAll(/\b(\w+)\.write_text\(/g)) for (const f of names.get(m[1]) || []) if (FILE.test(f)) writes.push(f)
  }
  const plain = command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?(?:\n\2\b|$)/g, '$3\n').replace(/\\\n/g, ' ').replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, q => (/[\s<>;|&]/.test(q) ? 'Q' : q.slice(1, -1)))
  const start = dir, scripted = writes.splice(0); let first = true
  for (const raw of plain.split(/&&|\|\||[|;\n]|(?<![>&\d])&(?![>&\d])/)) {
    const seg = raw.trim().replace(/^\(\s*/, ''), cd = /^cd\s+(\S+)/.exec(seg)
    if (cd) { dir = /[$Q`]|^-$/.test(cd[1]) ? '' : at(cd[1]); continue }
    if (first) { writes.push(...scripted.map(at)); first = false }
    for (const m of seg.matchAll(/(?<![\d&>=-])>>?\s*([\w./~-]+)|\btee (?:-a )?([\w./~-]+)|\bsed -i(?:\s+(?:''|Q))?\s.*?\s([\w./~-]+\.\w+)(?=\s|$)/g)) { const w = m[1] || m[2] || m[3]; if (w !== 'Q' && !w.startsWith('/dev/')) writes.push(at(w)) }
    if (READ.test(seg) && (dir || !start)) for (const w of seg.replace(/\d?>>?\s*(?:&\d|\S+)/g, '').split(/\s+/).slice(1)) if (FILE.test(w) && !/^-|^jq/.test(w) && !(seg.startsWith('jq') && w.startsWith('.'))) reads.push(at(w))
  }
  return { reads: [...new Set(reads)], writes: [...new Set(writes)], dir }
}

export function readCommand(command, cwd = '', root = '') {
  const parts = bare(command).split(/(&&|\|\||\||;|\n|(?<![>&\d])&(?![>&\d]))/).map(s => s.trim())
  let cls = 'search', at = -1
  parts.forEach((p, i) => {
    if (i % 2 || !p) return
    const cmd = p.replace(/^(?:\w+=\S*\s+)+/, '').replace(/^(?:sudo|nohup)\s+/, '')
    const c = CHECK.test(cmd) || CHECK_SUB.test(cmd) ? 'check' : READ.test(cmd) ? 'read' : LOOK.test(cmd) ? 'search' : 'execute'
    if (RANK[c] >= RANK[cls]) { cls = c; at = i }
  })
  // In "test | tail" or "test; echo" the exit code belongs to the last command, not to the test.
  const rest = parts.slice(at + 1).filter((p, i) => i % 2 === 0 && p)
  const hidden = at >= 0 && rest.some(op => op !== '&&') && !/pipefail/.test(command) && parts.slice(at + 2).some(Boolean)
  // The check on its own, for a clean note. Left out when a quote or a folder change is part of it.
  const alone = cls === 'check' ? parts[at].replace(/\s*\d?>>?\s*(?:&\d|\S+)/g, '').trim() : ''
  const files = filesOf(command, cwd || root)
  const check = alone && !/\bQ\b/.test(alone) && (!/(^|[;&|\n]\s*)cd\s/.test(command) || (root && files.dir === root)) ? alone : ''
  return { cls, hidden, check, reads: files.reads, writes: files.writes }
}

const isTemp = p => /^(\/private)?\/(tmp|var\/folders)\//.test(p) || /^~?\/?\.claude\//.test(p.replace(/^~\//, '~/'))

function relative(p, root) {
  if (!p) return ''
  if (root && path.isAbsolute(p)) {
    const r = path.relative(root, p)
    if (!r.startsWith('..')) p = r || '.'
  }
  return p
}

function patchFiles(patch) {
  const s = String(patch || ''), out = [], seen = new Set()
  for (const m of s.matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)$/gm)) {
    const file = m[2].trim()
    if (file && !seen.has(file)) { seen.add(file); out.push({ file, made: m[1] === 'Add' }) }
  }
  for (const m of s.matchAll(/^\+\+\+ b\/(.+)$/gm)) {
    const file = m[1].trim()
    if (file && file !== '/dev/null' && !seen.has(file)) { seen.add(file); out.push({ file, made: false }) }
  }
  return out
}

const pickFile = obj => (obj && typeof obj === 'object' ? [obj.file_path, obj.filePath, obj.path, obj.target_file, obj.notebook_path].find(v => typeof v === 'string' && v.trim()) : '') || ''

/** One raw call {name, input, result:{ok|exit_code, created?}} to a step. */
export function toStep(call, seq, root) {
  const input = call.input && typeof call.input === 'object' ? call.input : {}
  const name = String(call.name || 'tool').slice(0, 80)
  const r = call.result || {}
  let ok = typeof r.ok === 'boolean' ? r.ok : Number.isInteger(r.exit_code) ? r.exit_code === 0 : null
  const command = typeof input.command === 'string' ? input.command : typeof input.cmd === 'string' ? input.cmd : ''
  const file = pickFile(input)
  let cls = TOOL_CLASS[name.toLowerCase().split('__').at(-1)]
  let writes = [], reads = [], hidden = false, made = [], check = ''
  if (cls === 'write') {
    let files
    if (file) files = [{ file, made: r.created === true }]
    else if (Array.isArray(input.edits)) {
      const seenF = new Set()
      files = input.edits.map(pickFile).filter(f => f && !seenF.has(f) && seenF.add(f)).map(f => ({ file: f, made: false }))
    } else files = patchFiles(command || input.patch)
    writes = files.map(f => f.file); made = files.filter(f => f.made).map(f => f.file)
  } else if (command) {
    const c = readCommand(command, call.cwd, root)
    cls = c.cls; reads = c.reads; hidden = c.hidden; writes = c.writes; check = c.check
    if (writes.length && RANK[cls] < 2) cls = 'write'
  } else if (file && (!cls || cls === 'read')) reads = [file]
  // The exit code is hidden, but the printed summary still shows the result.
  if (cls === 'check' && hidden && typeof r.summary === 'boolean') { ok = r.summary; hidden = false }
  cls ||= input.url ? 'browse' : input.pattern || input.query ? 'search' : file ? 'read' : 'other'
  // Inside the project nothing is temporary, even if the project itself lives in a temp folder.
  const lasting = p => !isTemp(relative(p, root))
  const clean = p => scrub(relative(p, root), 300)
  const target = cls === 'write' && !command
    ? clean(file || writes[0])
    : command
      ? scrub(relative(command, ''), 400)
      : cls === 'search'
        ? scrub(input.pattern || input.query || relative(file, root) || input.description || '', 300)
        : scrub(relative(file, root) || input.url || input.pattern || input.query || input.description || '', 300)
  const step = { seq, tool: name, class: cls, target, ok, hidden, check: scrub(check, 300), reads: reads.filter(lasting).map(clean), writes: writes.filter(lasting).map(clean), made: made.map(clean), refused: r.refused === true, temp: writes.length + (cls === 'read' ? reads.length : 0) > 0 && ![...writes, ...reads].some(lasting), kept: true, why: '', times: 1 }
  if (ok === false && !step.refused) {
    if (typeof r.error_hash === 'string' && r.error_hash && typeof r.error_sig === 'string' && r.error_sig) {
      step.errorSig = scrub(r.error_sig, 180)
      step.errorHash = String(r.error_hash).slice(0, 32)
      step.errorCode = scrub(r.error_code || '', 40)
    } else if ((typeof r.error_sig === 'string' && r.error_sig.trim()) || (typeof r.error === 'string' && r.error.trim())) {
      const fp = errorFingerprint(r.error_sig || r.error, command, root)
      if (fp) { step.errorSig = fp.sig; step.errorHash = fp.hash; step.errorCode = fp.code }
    }
  }
  return step
}

function generalizeFile(f) {
  const p = String(f || '').replace(/\\/g, '/')
  const dir = path.posix.dirname(p), base = path.posix.basename(p)
  const m = base.match(/(\.(?:test|spec)\.[a-z0-9]+|\.[a-z0-9]+)$/i)
  const star = m ? `*${m[1]}` : '*'
  return dir === '.' ? star : `${dir}/${star}`
}

/** Generalizes a procedure's files into directory/extension slots + proving command base. */
export function workflowSkeleton(kept = [], writes = [], makes = [], verify = '') {
  const slots = [...new Set((writes || []).map(generalizeFile))].sort()
  const makesSlots = [...new Set((makes || []).map(generalizeFile))].sort()
  const verifyBase = cmdBase(verify)
  return { slots, makesSlots, verifyBase }
}

/** Deterministic structural hash shared by procedures that follow the same project pattern. */
export function patternKey(kept = [], writes = [], makes = [], verify = '') {
  if (!(writes?.length || makes?.length)) return ''
  const sk = workflowSkeleton(kept, writes, makes, verify)
  return hash(JSON.stringify([sk.slots, sk.makesSlots, sk.verifyBase]), 10)
}

/** Reads a test summary such as "3 passed, 1 failed". Returns true, false, or null when there is no clear summary. */
export function readSummary(output) {
  const t = String(output).replace(/\x1b\[[0-9;]*m/g, '').slice(-6000)
  if (/\b[1-9]\d* (?:tests? )?(?:failed|failures?|failing|errors?)\b|(?:^|\n)\W*fail(?:ed|ures?)?:? [1-9]|(?:failures|errors)=[1-9]|\bFound [1-9]\d* errors?\b|\berror TS\d+|test result: FAILED|(?:^|\n)FAIL\b|BUILD FAILED/i.test(t)) return false
  if (/\b[1-9]\d* (?:tests? )?pass(?:ed|ing)\b|(?:^|\n)\W*pass [1-9]|test result: ok|All checks passed|(?:^|\n)OK\b|(?:^|\n)Success: no issues|BUILD SUCCE|Found 0 errors|(?:^|\n)ok\s+\S+\s+[\d.]+s/i.test(t)) return true
  return null
}

const MAX_STEPS = 60
const HIDDEN = 'The exit code belongs to a later command in the same line, so a failure could be hidden.'

/** Returns { steps, kept, outcome, refused, verify, proof, needs, writes, makes, signature } */
export function extract(calls, root = '') {
  const steps = calls.map((c, i) => toStep(c, i + 1, root))
  const cut = (s, why) => { if (s.kept) { s.kept = false; s.why = why } }
  const checks = steps.filter(s => s.class === 'check' && s.ok !== null && !s.refused)
  const lastCheck = checks.at(-1)
  const wrote = s => s.writes.length > 0 && s.ok !== false
  const changed = steps.some(wrote), ran = steps.some(s => s.class === 'execute' && s.ok === true)
  const firstWrite = steps.find(wrote)?.seq ?? 0

  let refused = '', proofStep = null, proof = ''
  if (!changed && !ran) refused = 'It only read, searched or ran checks. Nothing was changed, so there is no procedure to keep.'
  else if (lastCheck?.ok === false) refused = 'The last check failed.'
  else {
    proofStep = steps.findLast(s => s.class === 'check' && s.ok === true && s.seq > firstWrite)
    if (proofStep) proof = proofStep.hidden ? 'weak' : 'strong'
    else { proofStep = steps.findLast(s => s.class === 'execute' && s.ok === true && !s.temp && s.seq > firstWrite); proof = 'weak' }
    if (!proofStep) { refused = changed ? 'Files were changed, but no command proved the result afterwards.' : 'No command finished cleanly.'; proof = '' }
  }

  if (!refused && !changed && proofStep.hidden) { refused = 'No file was changed, and the exit code of the last command was hidden. Nothing shows what was achieved.'; proofStep = null; proof = '' }

  const seen = new Map()
  for (const s of steps) {
    const key = s.class + '\n' + s.target
    if (s.refused) cut(s, 'It was not allowed, so it never ran.')
    else if (s.ok === false) cut(s, s.class === 'check' ? 'This check failed. It showed the problem but did not solve it.' : 'This call failed.')
    else if (proofStep && s.seq > proofStep.seq) cut(s, 'It came after the final proof, so nothing shows it was needed.')
    else if (s.temp) cut(s, 'It only touched a temporary file.')
    else if (s.class === 'search') cut(s, 'Searching finds the way. The procedure already knows the way.')
    else if (s.class === 'browse') cut(s, 'Reading the web finds the way. The procedure already knows the way.')
    else if (s.class === 'other') cut(s, 'This tool did not touch a file or run a command.')
    else if (s.class === 'check' && s !== proofStep) cut(s, 'A later check proved the final result.')
    else if (seen.has(key)) { seen.get(key).times++; cut(s, `Same as step ${seen.get(key).seq}.`) }
    if (s.kept) seen.set(key, s)
  }
  const done = new Set(), needs = new Set(), makes = new Set()
  for (const s of steps.filter(s => s.kept)) {
    for (const f of s.reads) if (!done.has(f)) needs.add(f)
    for (const w of s.writes) { if (s.made.includes(w) && !needs.has(w)) makes.add(w); done.add(w) }
  }
  const kept = steps.filter(s => s.kept)
  if (!refused && kept.length > MAX_STEPS) refused = `It has ${kept.length} different steps. That is several tasks in one, not one procedure.`
  return {
    steps, kept, refused, proof,
    outcome: !refused ? 'passed' : lastCheck?.ok === false ? 'failed' : 'unknown',
    verify: proofStep?.check || proofStep?.target || '', proofNote: proof === 'weak' ? (proofStep.hidden ? HIDDEN : 'No test or build ran. The last command only finished without an error.') : '',
    // Commands that failed and never worked in this run. A failed check is not one: it shows the problem.
    avoid: [...new Set(steps.filter(s => s.class === 'execute' && s.ok === false && !s.refused && !steps.some(o => o.ok && o.target === s.target)).map(s => s.target.slice(0, 200)))].slice(0, 3),
    needs: [...needs], writes: [...done], makes: [...makes],
    signature: hash(kept.filter(s => s.class !== 'read').map(s => s.class + s.target).join('\n')),
  }
}
