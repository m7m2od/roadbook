// A small read-only MCP server over stdio. It answers both the 2025 handshake and the 2026-07-28 form.
import readline from 'node:readline'
import { renderChain, render } from './recall.js'
import { plan, recall } from './service.js'
import { withDrift } from './drift.js'
import { projectOf } from './store.js'
import { sync } from './team.js'
import pkg from '../package.json' with { type: 'json' }

const MODERN = '2026-07-28', LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const str = (k, d) => ({ type: 'object', properties: { [k]: { type: 'string', description: d } }, required: [k] })
const none = { type: 'object', properties: {} }
const TOOLS = [
  ['pacenote_recall', 'Find how a similar task was done before in this project.', str('task', "The task, in the user's words")],
  ['pacenote_show', 'Show one stored procedure.', str('id', 'The procedure id from pacenote_recall')],
  ['pacenote_list', 'List the procedures of this project.', none],
  ['pacenote_plan', 'Build an ordered plan from several stored procedures.', str('task', 'A task with several parts')],
  ['pacenote_explain_recall', 'Show the scores and the reason behind each recall decision.', str('task', "The task, in the user's words")],
].map(([name, description, inputSchema]) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } }))

async function call(store, name, a) {
  if (store.consent === 'off' || store.excluded(process.cwd())) return 'Memory is switched off here.'
  const { project, root } = projectOf(process.cwd()); sync(store, root, project)
  if (name === 'pacenote_recall') { const r = await recall(store, a.task, { project }); return r.use ? render((await withDrift([r.use.proc]))[0]) : 'No match is close enough. Work as normal.' }
  if (name === 'pacenote_show') { const p = store.procedures(project).find(p => p.id === a.id); if (!p) throw new Error('No procedure in this project has that id.'); return render((await withDrift([p]))[0]) }
  if (name === 'pacenote_list') return store.procedures(project).map(p => `${p.id}: ${p.title}`).join('\n') || 'Nothing is stored for this project yet.'
  if (name === 'pacenote_plan') return renderChain(await plan(store, a.task, project, root))
  if (name === 'pacenote_explain_recall') { const r = await recall(store, a.task, { project, meaning: 'always' }); return JSON.stringify(r.hits.map(h => ({ id: h.proc.id, exact: h.exact, words: +h.lexical.toFixed(3), meaning: +h.semantic.toFixed(3), fused: +h.fused.toFixed(4), decision: h.decision, reason: h.reason })), null, 1) }
  throw new Error('Unknown tool.')
}

export async function handle(store, m) {
  const p = m.params || {}, version = p._meta?.['io.modelcontextprotocol/protocolVersion'], modern = !!version
  const extra = modern ? { resultType: 'complete' } : {}, cache = modern ? { ttlMs: 3600000, cacheScope: 'public' } : {}
  const ok = result => ({ jsonrpc: '2.0', id: m.id, result }), bad = (code, message, data) => ({ jsonrpc: '2.0', id: m.id, error: { code, message, data } })
  if (m.id === undefined) return null
  if (modern && version !== MODERN) return bad(-32022, 'Unsupported protocol version', { supported: [MODERN], requested: version })
  switch (m.method) {
    case 'initialize': return ok({ protocolVersion: LEGACY.includes(p.protocolVersion) ? p.protocolVersion : LEGACY[0], capabilities: { tools: {} }, serverInfo: { name: 'pacenote', version: pkg.version } })
    case 'server/discover': return ok({ resultType: 'complete', supportedVersions: [MODERN], capabilities: { tools: {} }, ttlMs: 3600000, cacheScope: 'public' })
    case 'ping': return ok({})
    case 'tools/list': return ok({ ...extra, tools: TOOLS, ...cache })
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === p.name)
      const lack = tool?.inputSchema.required?.find(k => typeof p.arguments?.[k] !== 'string')
      if (!tool || lack) return bad(-32602, tool ? `Missing text argument: ${lack}` : 'Unknown tool')
      try { return ok({ ...extra, content: [{ type: 'text', text: await call(store, p.name, p.arguments || {}) }], isError: false }) } catch (e) { return ok({ ...extra, content: [{ type: 'text', text: e.message }], isError: true }) }
    }
    default: return bad(-32601, 'Method not found')
  }
}
export async function serveMcp(store) {
  for await (const text of readline.createInterface({ input: process.stdin })) {
    if (!text.trim()) continue
    let out
    try { out = await handle(store, JSON.parse(text)) } catch { out = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } } }
    if (out) process.stdout.write(JSON.stringify(out) + '\n')
  }
}
