// Reads a Claude Code transcript. The format is internal to Claude Code and can change, so unknown lines are ignored.
import fs from 'node:fs'
import path from 'node:path'
import { readSummary } from './extract.js'
import { errorFingerprint } from './hazard.js'
import { isVague } from './recall.js'

// USD per million tokens: input, 5 minute cache write, 1 hour cache write, cache read, output.
// Source: https://platform.claude.com/docs/en/about-claude/pricing (25 December 2026)
const PRICES = {
  'fable-5-2': [8, 10, 16, 0.2, 40], 'fable-5-1': [10, 12.5, 20, 0.25, 50], 'fable-5': [10, 12.5, 20, 1, 50],
  'opus-5-6': [4, 5, 8, 0.2, 20], 'opus-5-5': [4, 5, 8, 0.2, 20], 'opus-5': [5, 6.25, 10, 0.5, 25], 'opus-4-8': [5, 6.25, 10, 0.5, 25], 'opus-4-7': [5, 6.25, 10, 0.5, 25], 'opus-4-6': [5, 6.25, 10, 0.5, 25], 'opus-4-5': [5, 6.25, 10, 0.5, 25],
  'sonnet-5-6': [2, 2.5, 4, 0.1, 10], 'sonnet-5-5': [2, 2.5, 4, 0.1, 10], 'sonnet-5': [2, 2.5, 4, 0.2, 10], 'sonnet-4-6': [3, 3.75, 6, 0.3, 15], 'sonnet-4-5': [3, 3.75, 6, 0.3, 15],
  'haiku-4-5': [1, 1.25, 2, 0.1, 5],
}
function price(model, u) {
  const key = String(model || '').replace(/^claude-/, '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '')
  const input = u.input_tokens || 0, read = u.cache_read_input_tokens || 0, write = u.cache_creation_input_tokens || 0
  const p = key === 'haiku-5-5' ? (input + read + write > 1e5 ? [0.5, 0.625, 1, 0.05, 2.5] : [0.1, 0.125, 0.2, 0.01, 0.5]) : PRICES[key]
  if (!p) return null
  const hour = u.cache_creation?.ephemeral_1h_input_tokens || 0
  return (input * p[0] + (write - hour) * p[1] + hour * p[2] + read * p[3] + (u.output_tokens || 0) * p[4]) / 1e6
}

const promptText = m => typeof m.content === 'string' ? m.content : Array.isArray(m.content) && !m.content.some(b => b.type === 'tool_result') ? m.content.filter(b => b.type === 'text' && !/^\s*</.test(b.text)).map(b => b.text).join('\n') : ''
// Text that the program added, not something a person asked for.
export const machine = t => /^\s*(<|\[(SYSTEM NOTIFICATION|Request interrupted)|Caveat: |This session is being continued)/.test(t)

// The call never ran, because a person or a rule said no. That says nothing about the work.
export const REFUSED = /^(?:Permission (?:to use|for this action)|Claude requested permissions|The user doesn't want to|[^\n]{0,300}requires approval)/

const MAX_BYTES = 50 * 1024 * 1024, MAX_SUBAGENTS = 20, AGENT_ID = /^[\w-]+$/

function findSidecar(file, session, agentId) {
  if (!AGENT_ID.test(agentId)) return null
  const dir = path.dirname(file), name = `agent-${agentId}.jsonl`
  if (session) {
    const nested = path.join(dir, session, 'subagents', name)
    if (fs.existsSync(nested)) return { file: nested, checkSession: false }
  }
  const flat = path.join(dir, name)
  if (fs.existsSync(flat)) return { file: flat, checkSession: true }
  return null
}

function parseFile(file, { allowSidechain = false, maxDepth = 1, visited = new Set(), requireSession = '' } = {}) {
  let real, raw
  try {
    real = fs.realpathSync(file)
    if (visited.has(real) || fs.statSync(real).size > MAX_BYTES) return { session: '', tasks: [], usage: new Map() }
    visited.add(real)
    raw = fs.readFileSync(real, 'utf8')
  } catch { return { session: '', tasks: [], usage: new Map() } }

  const tasks = [], byId = new Map(), owner = new Map(), usage = new Map()
  let session = '', task = null, cwd = '', subagents = 0
  for (const text of raw.split('\n')) {
    let l
    try { l = JSON.parse(text) } catch { continue }
    if (!l || (!allowSidechain && l.isSidechain) || l.isMeta || l.isCompactSummary) continue
    session ||= l.sessionId || ''; cwd = l.cwd || cwd
    if (requireSession && session && session !== requireSession) return { session, tasks: [], usage: new Map() }
    const at = Date.parse(l.timestamp) || null, m = l.message
    if (!m) continue
    if (l.type === 'user') {
      const prompt = promptText(m)
      if (prompt.trim() && !machine(prompt) && !(task && isVague(prompt))) tasks.push(task = { prompt, cwd, started: at, ended: at, calls: [], messages: new Set(), model: null })
      if (Array.isArray(m.content)) for (const b of m.content) {
        const call = b.type === 'tool_result' && byId.get(b.tool_use_id)
        if (!call) continue
        call.result = { ok: b.is_error !== true }
        if (l.toolUseResult?.type === 'create') call.result.created = true
        // Only pass, fail, or a scrubbed error fingerprint is kept from the output, never the output itself.
        const out = typeof b.content === 'string' ? b.content : (b.content || []).map(c => c.text || '').join('\n')
        if (b.is_error === true && REFUSED.test(out)) { call.result = { ok: false, refused: true }; continue }
        const summary = call.input?.command ? readSummary(out) : null
        if (summary !== null) call.result.summary = summary
        if (b.is_error === true || summary === false) {
          const fp = errorFingerprint(out, call.input?.command || '', call.cwd || cwd)
          if (fp) { call.result.error_sig = fp.sig; call.result.error_hash = fp.hash; call.result.error_code = fp.code }
        }
        // A command moved to the background has no result yet.
        if (l.toolUseResult?.backgroundTaskId) call.result = {}
        // Splice subagent tool calls and usage right after the Agent/Task call that launched it.
        if (maxDepth > 0 && subagents < MAX_SUBAGENTS && (call.name === 'Agent' || call.name === 'Task')) {
          const aid = l.toolUseResult?.agentId || l.toolUseResult?.agent_id || out.match(/agentId:\s*([\w-]+)/)?.[1]
          const found = aid && findSidecar(real, session, String(aid))
          if (found) {
            subagents++
            const sub = parseFile(found.file, { allowSidechain: true, maxDepth: 0, visited, requireSession: found.checkSession ? session : '' })
            const parent = owner.get(b.tool_use_id), subCalls = sub.tasks.flatMap(t => t.calls)
            if (parent && subCalls.length) {
              const atIdx = parent.calls.indexOf(call)
              if (atIdx >= 0) parent.calls.splice(atIdx + 1, 0, ...subCalls)
            }
            if (parent) for (const [id, entry] of sub.usage) { if (!usage.has(id)) usage.set(id, entry); parent.messages.add(id) }
          }
        }
      }
    } else if (l.type === 'assistant' && Array.isArray(m.content)) {
      if (!task && allowSidechain) tasks.push(task = { prompt: '', cwd, started: at, ended: at, calls: [], messages: new Set(), model: null })
      if (!task) continue
      if (m.usage) { usage.set(m.id, { u: m.usage, model: m.model }); task.messages.add(m.id) }
      if (m.model && !m.model.startsWith('<')) task.model = m.model
      for (const b of m.content) if (b.type === 'tool_use' && !byId.has(b.id)) {
        const c = { name: b.name, input: b.input, cwd }
        byId.set(b.id, c); owner.set(b.id, task); task.calls.push(c)
      }
    }
    if (task && at) task.ended = at
  }
  return { session, tasks, usage }
}

/** One session gives one trace per task: a new prompt starts a task, a vague follow-up continues it. */
export function readTranscript(file, opts = {}) {
  const { session, tasks, usage } = parseFile(file, opts)
  return tasks.map((t, i) => {
    let tokens = 0, cost = 0
    for (const id of t.messages) {
      const { u, model } = usage.get(id), c = price(model, u)
      tokens += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0)
      cost = c === null || cost === null ? null : cost + c
    }
    return { run_id: `${session}#${i + 1}`, session_id: session, harness: 'claude-code', task_description: t.prompt, cwd: t.cwd, tool_calls: t.calls, started: t.started, ended: t.ended, tokens: tokens || null, cost: tokens ? cost : null, model: t.model }
  }).filter(t => t.tool_calls.length)
}

/** Only what was said, not what was run: the person's prompts and the agent's replies. */
export function readConversation(file) {
  const out = { session: '', cwd: '', date: '', turns: [] }
  let raw
  try { raw = fs.statSync(file).size <= MAX_BYTES ? fs.readFileSync(file, 'utf8') : '' } catch { return out }
  for (const text of raw.split('\n')) {
    let l
    try { l = JSON.parse(text) } catch { continue }
    if (!l?.message || l.isSidechain || l.isMeta || l.isCompactSummary) continue
    out.session ||= l.sessionId || ''; out.cwd ||= l.cwd || ''; out.date = String(l.timestamp || out.date).slice(0, 10)
    const m = l.message
    const said = l.type === 'user' ? promptText(m) : l.type === 'assistant' && Array.isArray(m.content) ? m.content.filter(b => b.type === 'text').map(b => b.text).join('\n') : ''
    if (said.trim() && !(l.type === 'user' && machine(said))) out.turns.push({ role: l.type, content: said })
  }
  return out
}
