// Multi-harness transcript parsers, live Cursor hook capture, and backfill discovery.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hash, readSummary } from './extract.js'
import { errorFingerprint } from './hazard.js'
import { isVague } from './recall.js'
import { scrub } from './scrub.js'
import { onPrompt, onToolFailure, record } from './service.js'
import { home } from './store.js'
import { machine, readConversation, readTranscript, REFUSED } from './transcript.js'

export const HARNESSES = ['claude', 'codex', 'opencode', 'cursor']
export const HARNESS_LABELS = { 'claude-code': 'Claude Code', codex: 'Codex CLI', opencode: 'OpenCode', cursor: 'Cursor' }

const MAX_BYTES = 50 * 1024 * 1024
const CODEX_SKIP = /^\s*(?:<environment_context>|<INSTRUCTIONS>|# AGENTS\.md|<turn_aborted>)/i
const CODEX_REFUSED = /^(?:Command rejected|User rejected|Approval denied|Action rejected)/i
const OPENCODE_TOOL = {
  bash: 'Bash', shell: 'Bash', read: 'Read', view: 'Read', edit: 'Edit', multiedit: 'Edit',
  write: 'Write', patch: 'apply_patch', apply_patch: 'apply_patch', grep: 'Grep', glob: 'Glob',
  list: 'LS', ls: 'LS', webfetch: 'WebFetch', websearch: 'WebSearch',
}

const claudeProjectsDir = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')
const codexSessionsDir = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions')
const openCodeDataDir = () => process.env.OPENCODE_DATA || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode')
const cursorProjectsDir = () => path.join(process.env.CURSOR_CONFIG_DIR || path.join(os.homedir(), '.cursor'), 'projects')

function readSmall(file) {
  try { return fs.statSync(file).size <= MAX_BYTES ? fs.readFileSync(file, 'utf8') : null } catch { return null }
}
function parseJson(s, fallback = null) {
  if (typeof s !== 'string') return s && typeof s === 'object' ? s : fallback
  try { return JSON.parse(s) } catch { return fallback }
}
function attachOutcome(call, out, ok, exitCode, cwd) {
  if (REFUSED.test(out) || CODEX_REFUSED.test(out)) { call.result = { ok: false, refused: true }; return }
  const res = ok === null ? {} : { ok }
  if (Number.isInteger(exitCode)) res.exit_code = exitCode
  const cmd = typeof call.input?.command === 'string' ? call.input.command : typeof call.input?.cmd === 'string' ? call.input.cmd : ''
  const summary = cmd && out ? readSummary(out) : null
  if (summary !== null) res.summary = summary
  if ((ok === false || summary === false) && out) {
    const fp = errorFingerprint(out, cmd, call.cwd || cwd)
    if (fp) { res.error_sig = fp.sig; res.error_hash = fp.hash; res.error_code = fp.code }
  }
  call.result = res
}

// --- Adapter 2: Codex CLI ---

function normalizeShellCmd(cmd) {
  if (!Array.isArray(cmd)) return cmd
  const xs = cmd.map(String)
  if (xs.length >= 3 && /^(?:\/[\w/.-]*\/)?(?:ba|z|da|k)?sh$/.test(xs[0]) && /^-[a-z]*c$/.test(xs[1])) return xs.slice(2).join(' ')
  return xs.join(' ')
}
const sumCodexTokens = u => !u ? 0 : Number.isFinite(u.total_tokens) ? u.total_tokens : (u.input_tokens || 0) + (u.output_tokens || 0)

export function readCodexTranscript(file) {
  const raw = readSmall(file)
  if (!raw) return []
  const tasks = [], byId = new Map(), running = new Map()
  let session = '', cwd = '', model = null, task = null, prevTotal = null, sawEventUser = false

  const startPrompt = (prompt, at) => {
    if (!prompt.trim() || machine(prompt) || CODEX_SKIP.test(prompt) || (task && isVague(prompt))) return
    tasks.push(task = { prompt, cwd, started: at, ended: at, calls: [], tokens: 0, model })
  }

  for (const line of raw.split('\n')) {
    const l = parseJson(line)
    if (!l || typeof l !== 'object') continue
    const at = Date.parse(l.timestamp) || null, p = l.payload || {}
    if (l.type === 'session_meta') {
      session = p.id || session; cwd = p.cwd || cwd; model = p.model || p.model_provider || model
    } else if (l.type === 'turn_context') {
      cwd = p.cwd || cwd; if (p.model) model = p.model
      if (task && model) task.model = model
    } else if (l.type === 'event_msg') {
      if (p.type === 'user_message') {
        sawEventUser = true
        startPrompt(typeof p.message === 'string' ? p.message : typeof p.text === 'string' ? p.text : '', at)
      } else if (p.type === 'token_count' && task) {
        const info = p.info || p
        if (info.total_token_usage) {
          const tot = sumCodexTokens(info.total_token_usage)
          if (prevTotal === null) task.tokens += info.last_token_usage ? sumCodexTokens(info.last_token_usage) : tot
          else if (tot > prevTotal) task.tokens += tot - prevTotal
          else if (tot < prevTotal) task.tokens += tot
          prevTotal = tot
        } else if (info.last_token_usage) task.tokens += sumCodexTokens(info.last_token_usage)
      }
    } else if (l.type === 'response_item') {
      if (p.type === 'message' && p.role === 'user' && !sawEventUser) {
        const text = typeof p.content === 'string' ? p.content : Array.isArray(p.content) ? p.content.map(c => c?.text || '').join('\n') : ''
        startPrompt(text, at)
      } else if (p.type === 'function_call' && task) {
        const parsed = parseJson(p.arguments, {})
        const input = parsed && typeof parsed === 'object' ? { ...parsed } : {}
        if (Array.isArray(input.command)) input.command = normalizeShellCmd(input.command)
        if (Array.isArray(input.cmd)) input.cmd = normalizeShellCmd(input.cmd)
        if (p.name === 'apply_patch' && typeof input.input === 'string' && !input.patch) input.patch = input.input
        const callCwd = (typeof input.workdir === 'string' && input.workdir) || (typeof input.cwd === 'string' && input.cwd) || cwd
        const call = { name: p.name || 'shell', input, cwd: callCwd }
        if (p.call_id || p.id) byId.set(p.call_id || p.id, call)
        task.calls.push(call)
      } else if (p.type === 'custom_tool_call' && task) {
        let input = {}
        if (p.name === 'apply_patch') input = typeof p.input === 'string' ? { patch: p.input } : { patch: p.input?.patch || p.input?.input || '', ...(p.input || {}) }
        else { const parsed = parseJson(p.input); input = parsed && typeof parsed === 'object' ? parsed : typeof p.input === 'string' ? { input: p.input } : {} }
        const call = { name: p.name || 'custom_tool', input, cwd }
        if (p.call_id || p.id) byId.set(p.call_id || p.id, call)
        task.calls.push(call)
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        let call = byId.get(p.call_id || p.id)
        if (!call) continue
        let out = '', exitCode = null
        const parsed = parseJson(p.output)
        if (parsed && typeof parsed === 'object' && ('output' in parsed || 'metadata' in parsed || 'exit_code' in parsed)) {
          out = typeof parsed.output === 'string' ? parsed.output : String(parsed.output ?? '')
          if (Number.isInteger(parsed.metadata?.exit_code)) exitCode = parsed.metadata.exit_code
          else if (Number.isInteger(parsed.exit_code)) exitCode = parsed.exit_code
        } else {
          out = typeof p.output === 'string' ? p.output : ''
          const header = call.name === 'exec_command' || call.name === 'write_stdin' ? out.split(/^Output:/m, 1)[0] : out
          const m = header.match(/(?:^|\n)\s*(?:Exit code:\s*|Process exited with code:?\s*)(-?\d+)/i)
          if (m) exitCode = Number(m[1])
          // A yielded command can print a passing summary before it finishes.
          const pending = call.name === 'exec_command' && header.match(/^Process running with session ID (\d+)/m)
          if (pending && exitCode === null) {
            running.set(pending[1], call)
            continue
          }
        }
        if (call.name === 'write_stdin' && exitCode !== null) {
          const id = String(call.input.session_id)
          call = running.get(id) || call
          running.delete(id)
        }
        const ok = exitCode !== null ? exitCode === 0 : !/^(?:Error:|Command failed|Patch failed|Failed to apply)/i.test(out.trim())
        attachOutcome(call, out, ok, exitCode, cwd)
      }
    }
    if (task && at) task.ended = at
  }

  const sid = session || path.basename(file, '.jsonl')
  return tasks.map((t, i) => ({
    run_id: `codex:${sid}#${i + 1}`, session_id: sid, harness: 'codex', task_description: t.prompt,
    cwd: t.cwd, tool_calls: t.calls, started: t.started, ended: t.ended,
    tokens: t.tokens || null, cost: null, model: t.model || null,
  })).filter(t => t.tool_calls.length)
}

// --- Adapter 3: OpenCode ---

function openCodeCall(part, cwd) {
  const rawName = String(part.tool || part.name || 'tool')
  const name = OPENCODE_TOOL[rawName.toLowerCase()] || rawName
  const state = part.state && typeof part.state === 'object' ? part.state : {}
  const srcInput = state.input && typeof state.input === 'object' ? state.input : part.input && typeof part.input === 'object' ? part.input : {}
  const input = { ...srcInput }
  if (typeof input.filePath === 'string' && !input.file_path) input.file_path = input.filePath
  if (typeof input.patchText === 'string' && !input.patch) input.patch = input.patchText
  const callCwd = (typeof input.workdir === 'string' && input.workdir) || (typeof input.cwd === 'string' && input.cwd) || cwd
  const call = { name, input, cwd: callCwd }
  const status = state.status || part.status
  const meta = state.metadata && typeof state.metadata === 'object' ? state.metadata : {}
  const exitCode = [meta.exitCode, meta.exit_code, meta.exit].find(Number.isInteger) ?? null
  const out = typeof state.output === 'string' ? state.output : typeof state.error === 'string' ? state.error : ''
  const ok = status === 'error' ? false : exitCode !== null ? exitCode === 0 : status === 'completed' ? true : null
  attachOutcome(call, out, ok, exitCode, callCwd)
  return call
}

function openCodeTokens(t) {
  if (!t || typeof t !== 'object') return 0
  if (Number.isFinite(t.total)) return t.total
  return (t.input || 0) + (t.output || 0) + (t.reasoning || 0) + (t.cache?.read || 0) + (t.cache?.write || 0)
}

function assembleOpenCodeSession(sid, cwd, messages) {
  const tasks = []
  let task = null
  for (const m of messages) {
    const at = m.at || null, role = m.role, parts = m.parts || []
    if (role === 'user') {
      const prompt = parts.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n') || m.text || ''
      if (prompt.trim() && !machine(prompt) && !(task && isVague(prompt))) {
        tasks.push(task = { prompt, cwd, started: at, ended: at, calls: [], tokens: 0, cost: 0, hasCost: false, model: null })
      }
    } else if (role === 'assistant' && task) {
      if (m.tokens) task.tokens += m.tokens
      if (Number.isFinite(m.cost)) { task.cost += m.cost; task.hasCost = true }
      if (m.model) task.model = m.model
      for (const part of parts) {
        if (part?.type === 'tool' || part?.type === 'tool-invocation' || part?.tool) task.calls.push(openCodeCall(part, cwd))
      }
    }
    if (task && at) task.ended = at
  }
  return tasks.map((t, i) => ({
    run_id: `opencode:${sid}#${i + 1}`, session_id: sid, harness: 'opencode', task_description: t.prompt,
    cwd: t.cwd, tool_calls: t.calls, started: t.started, ended: t.ended,
    tokens: t.tokens || null, cost: t.hasCost ? t.cost : null, model: t.model,
  })).filter(t => t.tool_calls.length)
}

function normalizeOpenCodeMsg(row, parts) {
  const data = parseJson(row.data, {}) || {}
  const role = row.role || data.role || ''
  const model = row.model_id || row.model || data.modelID || data.model || null
  const tokens = openCodeTokens(parseJson(row.tokens) || data.tokens)
  const cost = Number.isFinite(row.cost) ? row.cost : Number.isFinite(data.cost) ? data.cost : null
  const rawAt = Number(row.time_created || row.created_at || data.time?.created) || 0
  const at = rawAt ? (rawAt < 1e12 ? rawAt * 1000 : rawAt) : null
  let list = parts
  if (!list.length) {
    const inline = parseJson(row.parts) || parseJson(row.content) || data.parts
    if (Array.isArray(inline)) list = inline
    else if (typeof row.content === 'string' && row.content.trim()) list = [{ type: 'text', text: row.content }]
  }
  return { role, model, tokens, cost, at, parts: list }
}

export function readOpenCodeDb(dbFile) {
  if (!dbFile || !fs.existsSync(dbFile)) return []
  let db
  try {
    db = new DatabaseSync(dbFile, { readOnly: true, timeout: 2000 })
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name))
    const cols = t => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name))
    const traces = []

    if (tables.has('session') && tables.has('message') && tables.has('part')) {
      const projects = new Map()
      if (tables.has('project')) {
        const pc = cols('project'), dirCol = pc.has('worktree') ? 'worktree' : pc.has('directory') ? 'directory' : null
        if (dirCol) for (const r of db.prepare(`SELECT id, ${dirCol} AS dir FROM project`).all()) projects.set(r.id, r.dir)
      }
      const sc = cols('session'), mc = cols('message'), ptc = cols('part')
      const mOrder = mc.has('time_created') ? 'time_created, id' : 'id'
      const pOrder = ptc.has('time_created') ? 'time_created, id' : 'id'
      const msgStmt = db.prepare(`SELECT * FROM message WHERE session_id=? ORDER BY ${mOrder}`)
      const partStmt = ptc.has('session_id') ? db.prepare(`SELECT * FROM part WHERE session_id=? ORDER BY ${pOrder}`) : null
      const msgPartStmt = db.prepare(`SELECT * FROM part WHERE message_id=? ORDER BY ${pOrder}`)
      for (const s of db.prepare('SELECT * FROM session').all()) {
        const cwd = (sc.has('directory') && s.directory) || (sc.has('cwd') && s.cwd) || projects.get(s.project_id) || ''
        const byMsg = new Map()
        if (partStmt) for (const r of partStmt.all(s.id)) { const p = parseJson(r.data, r); if (!byMsg.has(r.message_id)) byMsg.set(r.message_id, []); byMsg.get(r.message_id).push(p) }
        const msgs = msgStmt.all(s.id).map(m => normalizeOpenCodeMsg(m, partStmt ? (byMsg.get(m.id) || []) : msgPartStmt.all(m.id).map(r => parseJson(r.data, r))))
        traces.push(...assembleOpenCodeSession(s.id, cwd, msgs))
      }
    } else if (tables.has('session_v2') && tables.has('session_message')) {
      const sc = cols('session_v2'), mc = cols('session_message')
      const mOrder = mc.has('time_created') ? 'time_created, id' : mc.has('created_at') ? 'created_at, id' : 'id'
      const msgStmt = db.prepare(`SELECT * FROM session_message WHERE session_id=? ORDER BY ${mOrder}`)
      const partStmt = tables.has('session_part') ? db.prepare('SELECT * FROM session_part WHERE message_id=? ORDER BY id') : null
      for (const s of db.prepare('SELECT * FROM session_v2').all()) {
        const cwd = (sc.has('directory') && s.directory) || (sc.has('cwd') && s.cwd) || (sc.has('worktree') && s.worktree) || ''
        const msgs = msgStmt.all(s.id).map(m => normalizeOpenCodeMsg(m, partStmt ? partStmt.all(m.id).map(r => parseJson(r.data, r)) : []))
        traces.push(...assembleOpenCodeSession(s.id, cwd, msgs))
      }
    }
    return traces
  } catch { return [] } finally { try { db?.close() } catch {} }
}

export function readOpenCodeJson(storageDir, seenSessions = new Set()) {
  if (!storageDir || !fs.existsSync(storageDir)) return []
  const projects = new Map()
  try {
    const pDir = path.join(storageDir, 'project')
    if (fs.existsSync(pDir)) for (const f of fs.globSync('*.json', { cwd: pDir })) {
      const p = parseJson(readSmall(path.join(pDir, f)))
      if (p?.id) projects.set(p.id, p.worktree || p.directory || '')
    }
  } catch {}

  const sesDir = path.join(storageDir, 'session')
  if (!fs.existsSync(sesDir)) return []
  const files = [...new Set([...fs.globSync('*/ses_*.json', { cwd: sesDir }), ...fs.globSync('ses_*.json', { cwd: sesDir })])]
  const traces = []
  for (const rel of files) {
    const s = parseJson(readSmall(path.join(sesDir, rel)))
    if (!s?.id || seenSessions.has(s.id)) continue
    const cwd = s.directory || s.cwd || projects.get(s.projectID) || ''
    const mDir = path.join(storageDir, 'message', s.id)
    if (!fs.existsSync(mDir)) continue
    const rawMsgs = fs.globSync('msg_*.json', { cwd: mDir }).map(f => parseJson(readSmall(path.join(mDir, f)))).filter(Boolean)
      .sort((a, b) => (a.time?.created || 0) - (b.time?.created || 0) || String(a.id).localeCompare(String(b.id)))
    const msgs = rawMsgs.map(m => {
      const pDir = path.join(storageDir, 'part', m.id)
      const parts = fs.existsSync(pDir) ? fs.globSync('prt_*.json', { cwd: pDir }).map(f => parseJson(readSmall(path.join(pDir, f)))).filter(Boolean)
        .sort((a, b) => (a.time?.created || 0) - (b.time?.created || 0) || String(a.id).localeCompare(String(b.id))) : []
      return { role: m.role, model: m.modelID || m.model || null, tokens: openCodeTokens(m.tokens), cost: Number.isFinite(m.cost) ? m.cost : null, at: m.time?.created || null, parts }
    })
    traces.push(...assembleOpenCodeSession(s.id, cwd, msgs))
  }
  return traces
}

// --- Adapter 4: Cursor ---

export function readCursorTranscript(file) {
  const raw = readSmall(file)
  if (!raw) return []
  const tasks = [], byId = new Map()
  let session = path.basename(file, '.jsonl'), cwd = '', task = null

  const startPrompt = (prompt, at) => {
    if (!prompt.trim() || machine(prompt) || (task && isVague(prompt))) return
    tasks.push(task = { prompt, cwd, started: at, ended: at, calls: [] })
  }
  const handleResult = (id, content, isErr, exitCode) => {
    const call = byId.get(id)
    if (!call) return
    const out = typeof content === 'string' ? content : Array.isArray(content) ? content.map(c => c?.text || '').join('\n') : ''
    const ok = isErr === true ? false : Number.isInteger(exitCode) ? exitCode === 0 : true
    attachOutcome(call, out, ok, exitCode, cwd)
  }

  for (const line of raw.split('\n')) {
    const l = parseJson(line)
    if (!l || typeof l !== 'object') continue
    session = l.sessionId || l.conversationId || session
    cwd = l.cwd || l.workspace || l.workspaceRoot || cwd
    const at = Date.parse(l.timestamp) || (Number.isFinite(l.timestamp) ? l.timestamp : null)
    const role = l.role || l.type || l.message?.role
    const content = l.message?.content ?? l.content

    if (role === 'user') {
      const blocks = Array.isArray(content) ? content : null
      if (!blocks || !blocks.some(b => b?.type === 'tool_result')) {
        const text = typeof content === 'string' ? content : blocks ? blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n') : ''
        startPrompt(text, at)
      }
      if (blocks) for (const b of blocks) if (b?.type === 'tool_result') handleResult(b.tool_use_id || b.id, b.content, b.is_error, b.exit_code)
    } else if (role === 'assistant' && task && Array.isArray(content)) {
      for (const b of content) {
        if ((b?.type === 'tool_use' || b?.type === 'tool_call') && b.name) {
          const input = b.input && typeof b.input === 'object' ? b.input : parseJson(b.arguments, {}) || {}
          const call = { name: b.name, input, cwd }
          if (b.id) byId.set(b.id, call)
          task.calls.push(call)
        }
      }
    } else if (l.type === 'tool_use' && task && l.name) {
      const call = { name: l.name, input: l.input && typeof l.input === 'object' ? l.input : {}, cwd }
      if (l.id) byId.set(l.id, call)
      task.calls.push(call)
    } else if (l.type === 'tool_result') {
      handleResult(l.tool_use_id || l.id, l.content ?? l.output, l.is_error, l.exit_code)
    }
    if (task && at) task.ended = at
  }

  return tasks.map((t, i) => ({
    run_id: `cursor:${session}#${i + 1}`, session_id: session, harness: 'cursor', task_description: t.prompt,
    cwd: t.cwd, tool_calls: t.calls, started: t.started, ended: t.ended, tokens: null, cost: null, model: null,
  })).filter(t => t.tool_calls.length)
}

const liveDir = () => path.join(home(), 'live')
const liveFile = convId => path.join(liveDir(), `${hash(String(convId || 'default'), 12)}.jsonl`)

function appendLive(convId, entry) {
  const dir = liveDir(), file = liveFile(convId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 })
}

export async function handleCursorHook(store, event) {
  const e = event && typeof event === 'object' ? event : {}
  const name = e.hook_event_name || e.event || ''
  const convId = String(e.conversation_id || e.session_id || 'default')
  const cwd = (Array.isArray(e.workspace_roots) && e.workspace_roots[0]) || e.cwd || process.cwd()
  const canLearn = store.consent === 'on' && !store.excluded(cwd)

  if (name === 'beforeSubmitPrompt') {
    const prompt = String(e.prompt || e.text || '')
    if (canLearn && prompt.trim()) appendLive(convId, { type: 'prompt', prompt: scrub(prompt, 500), cwd, at: Date.now() })
    const hint = await onPrompt(store, { session_id: convId, prompt, cwd })
    return hint ? { continue: true, additionalContext: hint } : { continue: true }
  }
  if (name === 'afterFileEdit') {
    const filePath = scrub(String(e.file_path || e.path || ''), 300)
    if (canLearn && filePath) appendLive(convId, { type: 'call', call: { name: 'Edit', input: { file_path: filePath }, cwd, result: { ok: true } }, at: Date.now() })
    return {}
  }
  if (name === 'beforeShellExecution') return { continue: true }
  if (name === 'afterShellExecution') {
    const cmd = scrub(String(e.command || ''), 400)
    const out = [e.output, e.stdout, e.stderr].filter(v => typeof v === 'string' && v).join('\n')
    const exitCode = Number.isInteger(e.exit_code) ? e.exit_code : Number.isInteger(e.exitCode) ? e.exitCode : null
    const ok = exitCode !== null ? exitCode === 0 : e.ok !== false
    const call = { name: 'Bash', input: { command: cmd }, cwd }
    attachOutcome(call, out, ok, exitCode, cwd)
    if (canLearn && cmd) appendLive(convId, { type: 'call', call, at: Date.now() })
    if ((call.result?.ok === false || call.result?.summary === false) && store.consent !== 'off' && !store.excluded(cwd)) {
      const hz = await onToolFailure(store, { session_id: convId, cwd, error: out, command: cmd })
      if (hz) return { agentMessage: hz }
    }
    return {}
  }
  if (name === 'stop') {
    const file = liveFile(convId)
    if (!fs.existsSync(file)) return {}
    try {
      const raw = readSmall(file) || '', tasks = []
      let task = null
      for (const line of raw.split('\n')) {
        const rec = parseJson(line)
        if (!rec) continue
        if (rec.type === 'prompt') {
          if (rec.prompt && !machine(rec.prompt) && !(task && isVague(rec.prompt))) {
            tasks.push(task = { prompt: rec.prompt, cwd: rec.cwd || cwd, started: rec.at || Date.now(), ended: rec.at || Date.now(), calls: [] })
          }
        } else if (rec.type === 'call' && task && rec.call) {
          task.calls.push(rec.call)
          if (rec.at) task.ended = rec.at
        }
      }
      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i]
        if (!t.calls.length) continue
        await record(store, { run_id: `cursor:${convId}#${i + 1}`, session_id: convId, harness: 'cursor', task_description: t.prompt, cwd: t.cwd, tool_calls: t.calls, started: t.started, ended: t.ended })
      }
    } finally { fs.rmSync(file, { force: true }) }
    return {}
  }
  return {}
}

export function pruneLiveBuffers(maxAgeMs = 864e5) {
  const dir = liveDir()
  if (!fs.existsSync(dir)) return 0
  const cutoff = Date.now() - maxAgeMs
  let removed = 0
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue
    const file = path.join(dir, name)
    try { if (fs.statSync(file).mtimeMs < cutoff) { fs.rmSync(file, { force: true }); removed++ } } catch {}
  }
  return removed
}

// --- Backfill discovery across harnesses ---

const normHarness = h => h === 'claude-code' ? 'claude' : h

/** Past Claude Code conversations that pass `keep`. Read when asked for, never stored. */
export function* conversations(keep) {
  // shortcut: Claude Code only, add the other agents' readers when someone needs to search them
  const base = claudeProjectsDir()
  if (!fs.existsSync(base)) return
  for (const rel of fs.globSync('*/*.jsonl', { cwd: base })) {
    const c = readConversation(path.join(base, rel))
    if (c.turns.length && keep(c)) yield c
  }
}

export function* discoverBackfill(harness = 'all') {
  const wanted = harness === 'all' ? HARNESSES : (Array.isArray(harness) ? harness : [harness]).map(normHarness)
  for (const h of wanted) {
    if (h === 'claude') {
      const base = claudeProjectsDir()
      if (!fs.existsSync(base)) continue
      for (const rel of fs.globSync('*/*.jsonl', { cwd: base })) {
        try { const traces = readTranscript(path.join(base, rel)); if (traces.length) yield { harness: 'claude-code', traces } } catch {}
      }
    } else if (h === 'codex') {
      const base = codexSessionsDir()
      if (!fs.existsSync(base)) continue
      for (const rel of fs.globSync('*/*/*/rollout-*.jsonl', { cwd: base })) {
        try { const traces = readCodexTranscript(path.join(base, rel)); if (traces.length) yield { harness: 'codex', traces } } catch {}
      }
    } else if (h === 'opencode') {
      const base = openCodeDataDir(), seen = new Set()
      const dbTraces = readOpenCodeDb(path.join(base, 'opencode.db'))
      for (const t of dbTraces) seen.add(t.session_id)
      if (dbTraces.length) yield { harness: 'opencode', traces: dbTraces }
      const jsonTraces = readOpenCodeJson(path.join(base, 'storage'), seen)
      if (jsonTraces.length) yield { harness: 'opencode', traces: jsonTraces }
    } else if (h === 'cursor') {
      const base = cursorProjectsDir()
      if (!fs.existsSync(base)) continue
      for (const rel of fs.globSync('*/agent-transcripts/*.jsonl', { cwd: base })) {
        try { const traces = readCursorTranscript(path.join(base, rel)); if (traces.length) yield { harness: 'cursor', traces } } catch {}
      }
    }
  }
}
