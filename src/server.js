import { randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { activeContext, withDrift } from './drift.js'
import { embed, MODEL } from './embed.js'
import { extract } from './extract.js'
import { renderHazard } from './hazard.js'
import { lessons } from './lessons.js'
import { MCP_CATALOG } from './mcp.js'
import { commonFiles, detectPatterns, render, renderChain, RULES, toAgentsBullet, tokens, toSkill } from './recall.js'
import * as sampleMod from './sample.js'
import { plan, recall, record, recover, savings } from './service.js'
import { detectHarnesses, hooksInstalled, mcpSnippets } from './setup.js'
import { firstLine, MIN_USES } from './store.js'
import { share, sync, teamState, trust } from './team.js'

const WEB = fileURLToPath(new URL('../web/', import.meta.url))
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' }
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

const plain = p => {
  const { vector, ...rest } = p
  const text = render(p)
  return { ...rest, hasMeaning: !!vector, text, tokens: tokens(text), skill: toSkill(p), agentsBullet: toAgentsBullet(p) }
}

function edges(procs) {
  const out = []
  for (const project of new Set(procs.map(p => p.project))) {
    const here = procs.filter(p => p.project === project), common = commonFiles(here)
    for (const a of here) for (const b of here) if (a.id !== b.id) {
      const files = b.needs.filter(f => a.makes.includes(f) && !common.has(f))
      if (files.length) out.push({ from: a.id, to: b.id, files })
    }
  }
  return out
}

/** Results of our own benchmark runs, if there are any. */
function bench() {
  const dir = fileURLToPath(new URL('../bench/results/', import.meta.url)), read = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
  if (!fs.existsSync(dir)) return { agent: [] }
  const files = fs.readdirSync(dir)
  const one = f => (files.includes(f) ? read(f) : null)
  return { retrieval: one('retrieval.json'), long: one('longmemeval.json'), words: one('longmemeval-words.json'), agent: files.filter(f => /^agent-.*\.json$/.test(f)).sort().map(f => { const { arms, ...r } = read(f); return r }) }
}

function sampleHarnessStatus(runs) {
  const counts = new Map()
  for (const r of runs) counts.set(r.harness, (counts.get(r.harness) || 0) + 1)
  return [
    { id: 'claude-code', label: 'Claude Code', installed: true, hooked: true, mcpConfigured: true, sessionsFound: counts.get('claude-code') || 0 },
    { id: 'codex', label: 'Codex CLI', installed: (counts.get('codex') || 0) > 0, hooked: (counts.get('codex') || 0) > 0, mcpConfigured: false, sessionsFound: counts.get('codex') || 0 },
    { id: 'cursor', label: 'Cursor', installed: (counts.get('cursor') || 0) > 0, hooked: (counts.get('cursor') || 0) > 0, mcpConfigured: false, sessionsFound: counts.get('cursor') || 0 },
    { id: 'opencode', label: 'OpenCode', installed: (counts.get('opencode') || 0) > 0, hooked: false, mcpConfigured: (counts.get('opencode') || 0) > 0, sessionsFound: counts.get('opencode') || 0 },
  ]
}

async function state(store, sample) {
  const roots = store.roots(); for (const r of roots) sync(store, r.root, r.project)
  const worth = savings(store.runs()), procs = store.procedures(), runs = store.runs().map(({ steps, ...r }) => ({ ...r, cut: steps.filter(s => !s.kept).length }))
  if (sample) sampleMod.sampleDrift(procs); else await withDrift(procs)
  // What each run with memory saved against the middle run without it. Below zero means it cost more.
  for (const r of runs) {
    const pair = r.arm === 'memory' && r.outcome === 'passed' && worth.pairs.find(p => p.id === r.recalled_id)
    if (pair) r.saved = Object.fromEntries(['calls', 'tokens', 'cost'].map(k => [k, pair[k][0] === null || r[k] === null ? null : pair[k][0] - r[k]]))
  }
  const hazards = store.hazards().map(h => ({ ...h, text: renderHazard(h) }))
  const patterns = detectPatterns(procs)
  const harnesses = sample ? sampleHarnessStatus(runs) : detectHarnesses(roots.map(r => r.root))
  return {
    version: store.version(), sample, consent: store.consent, holdout: store.holdout, hooks: hooksInstalled(),
    home: process.env.HOME ? store.dir.replace(process.env.HOME, '~') : store.dir, rules: { ...RULES, minUses: MIN_USES }, model: MODEL,
    policy: store.policy, retention: store.retention, exclude: store.exclude, audit: store.audit(30),
    procedures: procs.map(plain), runs, edges: edges(procs), hazards, patterns, harnesses,
    mcp: MCP_CATALOG, snippets: mcpSnippets(), savings: worth, bench: bench(),
    team: sample ? sampleMod.sampleTeam(roots) : roots.filter(r => fs.existsSync(r.root)).map(r => ({ ...teamState(store, r.root, r.project), inUse: procs.filter(p => p.project === r.project && p.source === 'team').length })),
  }
}

function parseAliases(raw) {
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,\n]/) : null
  if (!arr || arr.some(x => typeof x !== 'string')) throw Object.assign(new Error('"aliases" must be a list of text items.'), { status: 400 })
  const clean = arr.map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
  if (clean.length > 12) throw Object.assign(new Error('Up to 12 aliases are allowed.'), { status: 400 })
  if (clean.some(s => s.length > 160)) throw Object.assign(new Error('Each alias can have up to 160 characters.'), { status: 400 })
  return clean
}

async function api(store, sample, req, pathname, body) {
  const at = req.method + ' ' + pathname
  const need = k => { if (typeof body[k] !== 'string' || !body[k].trim()) throw Object.assign(new Error(`"${k}" must be text.`), { status: 400 }); return body[k] }
  const told = (ok, message, status = 400) => { if (!ok) throw Object.assign(new Error(message), { status }) }

  if (at === 'GET /api/state') return state(store, sample)
  if (at === 'POST /api/run') { const r = store.runs().find(r => r.id === need('id')); if (!r) throw Object.assign(new Error('No run has that id.'), { status: 404 }); return r }
  if (at === 'POST /api/recall') {
    const task = need('task'), project = typeof body.project === 'string' && body.project ? body.project : null
    const root = project ? store.roots().find(r => r.project === project)?.root || null : null
    const files = Array.isArray(body.files) ? body.files.filter(f => typeof f === 'string').map(f => f.trim()).filter(Boolean).slice(0, 50) : null
    const r = await recall(store, task, { project, all: true, meaning: 'always', files: files?.length ? files : null, root, rawTask: task })
    return {
      ...r,
      use: r.use?.proc.id ?? null,
      text: r.use ? render(r.use.proc) : '',
      hits: r.hits.map(({ proc, ...h }) => ({ ...h, id: proc.id, title: proc.title, project: proc.project, matchedFields: h.matchedFields || [], context: h.context || 0 })),
    }
  }
  if (at === 'POST /api/chain') {
    const project = need('project'), root = store.procedures(project)[0]?.root
    const c = await plan(store, firstLine(need('task')), project, root)
    return { ...c, text: renderChain(c), steps: c.steps.map(s => ({ ...s, proc: undefined, id: s.proc.id, title: s.proc.title, verify: s.proc.verify, writes: s.proc.writes })) }
  }
  if (at === 'POST /api/drift') {
    const p = store.procedures().find(p => p.id === need('id'))
    told(p, 'This procedure no longer exists.', 404)
    if (sample) sampleMod.sampleDrift([p]); else await withDrift([p], { fresh: true })
    return { drift: p.drift || [] }
  }
  if (at === 'POST /api/aliases') {
    const id = need('id'), p = store.procedures().find(x => x.id === id)
    told(p, 'This procedure no longer exists.', 404)
    told(p.source !== 'team', 'Your team shares this one. Change its aliases in its file.')
    const list = parseAliases(body.aliases)
    told(store.setAliases(id, list), 'This procedure no longer exists.')
    store.note('Aliases updated')
    const saved = store.procedures().find(x => x.id === id)?.aliases || list
    return { aliases: saved }
  }
  if (at === 'POST /api/hazard-match') {
    const error = need('error')
    const project = typeof body.project === 'string' && body.project ? body.project : null
    const command = typeof body.command === 'string' ? body.command : ''
    const root = project ? store.roots().find(r => r.project === project)?.root || '' : ''
    const r = recover(store, error, { project, command, root })
    return { match: r?.hazard ? { ...r.hazard, score: r.score, reason: r.reason, text: r.text } : null }
  }
  if (at === 'POST /api/hazard-remove') {
    const removed = store.removeHazard(need('id'))
    if (removed) store.note('Hazard removed')
    return { removed }
  }
  if (at === 'POST /api/git-context') {
    const project = typeof body.project === 'string' && body.project ? body.project : null
    if (sample) {
      const target = project || store.roots()[0]?.project || ''
      const raw = sampleMod.sampleGitContext?.(target) || []
      const files = Array.isArray(raw) ? raw : (raw?.dirty?.length ? raw.dirty : raw?.recent || [])
      return { files }
    }
    const roots = store.roots()
    const root = project ? roots.find(r => r.project === project)?.root : roots[0]?.root
    if (!root) return { files: [] }
    const ctx = await activeContext(root)
    return { files: ctx.dirty.length ? ctx.dirty : ctx.recent }
  }
  if (at === 'POST /api/consent') { if (!['on', 'read-only', 'off'].includes(body.consent)) throw Object.assign(new Error('Unknown choice.'), { status: 400 }); store.set('consent', body.consent); store.note('Memory setting', body.consent); return { consent: body.consent } }
  if (at === 'GET /api/version') { for (const r of store.roots()) sync(store, r.root, r.project); return { version: store.version() } }
  if (at === 'GET /api/lessons') return lessons(store.runs())
  if (at === 'POST /api/note') { told(typeof body.text === 'string' && body.text.length <= 300, 'A note can have up to 300 characters.'); told(store.procedures().find(p => p.id === need('id'))?.source !== 'team', 'Your team shares this one. Change the note in its file.'); told(store.setNote(body.id, body.text), 'This procedure no longer exists.'); store.note(body.text.trim() ? 'Note written' : 'Note removed'); return { ok: true } }
  if (at === 'POST /api/share') { told(!sample, 'Sample data cannot be shared.'); const p = store.procedures().find(p => p.id === need('id')); told(p, 'This procedure no longer exists.'); let file; try { file = share(p) } catch (e) { told(false, e.message) } store.note('Procedure shared'); return { file } }
  if (at === 'POST /api/trust') { told(!sample, 'Sample data cannot be changed here.'); const r = store.roots().find(r => r.project === need('project')); told(r, 'This project is not known.'); try { trust(store, r.project, body.trust === true) } catch (e) { told(false, e.message) } sync(store, r.root, r.project); store.note(body.trust === true ? 'Team memory trusted' : 'Team memory no longer trusted', r.project); return { ok: true } }
  if (at === 'POST /api/mark') { if (!['pinned', 'paused', ''].includes(body.mark)) throw Object.assign(new Error('Unknown choice.'), { status: 400 }); store.mark(need('id'), body.mark); store.note(body.mark === 'pinned' ? 'Pinned' : body.mark === 'paused' ? 'Paused' : 'Pin or pause removed'); return { mark: body.mark } }
  if (at === 'POST /api/holdout') { if (!(body.share >= 0 && body.share <= 0.5)) throw Object.assign(new Error('Choose a share from 0 to 0.5.'), { status: 400 }); store.set('holdout', body.share); store.note('Share held back', `${Math.round(body.share * 100)}%`); return { holdout: body.share } }
  if (at === 'POST /api/remove') { if (store.procedures().find(p => p.id === need('id'))?.source === 'team') throw Object.assign(new Error('Your team shares this one. Delete its file in .roadbook/shared, or pause it here.'), { status: 400 }); const removed = store.remove(need('id')); if (removed) store.note('Procedure removed'); return { removed } }
  // The two endpoints other tools can call. "extract" stores nothing, "ingest" stores the run if learning is on.
  if (at === 'POST /v1/extract' || at === 'POST /v1/ingest') {
    need('session_id'); need('task_description')
    if (!Array.isArray(body.tool_calls) || body.tool_calls.length > 2000 || body.tool_calls.some(c => !c || typeof c.name !== 'string')) throw Object.assign(new Error('"tool_calls" must be a list of up to 2000 calls, each with a name.'), { status: 400 })
    if (at.endsWith('extract')) return { title: firstLine(body.task_description), ...extract(body.tool_calls, body.cwd) }
    const { session_id, task_description, harness, cwd, tool_calls } = body
    return record(store, { session_id, task_description, harness, cwd, tool_calls })
  }
  if (at === 'POST /v1/embed') return { model: MODEL, embedding: [...(await embed(need('text')) || [])] }
  throw Object.assign(new Error('Not found.'), { status: 404 })
}

function snapshot(store) {
  try {
    const version = store.version()
    const recallRow = store.db.prepare('SELECT rowid, procedure_id, task, arm, ms FROM recalls ORDER BY rowid DESC LIMIT 1').get() || null
    const runRow = store.db.prepare('SELECT rowid, procedure_id, task, harness FROM runs WHERE procedure_id IS NOT NULL ORDER BY rowid DESC LIMIT 1').get() || null
    const hazardRow = store.db.prepare('SELECT rowid, id, error_sig, updated FROM hazards ORDER BY updated DESC, rowid DESC LIMIT 1').get() || null
    const hazardMeta = store.db.prepare('SELECT count(*) c, coalesce(sum(recalled), 0) n FROM hazards').get() || { c: 0, n: 0 }
    return {
      version,
      recallRowId: recallRow?.rowid || 0,
      recall: recallRow,
      runRowId: runRow?.rowid || 0,
      run: runRow,
      hazardKey: `${hazardMeta.c}:${hazardMeta.n}:${hazardRow?.updated || 0}`,
      hazard: hazardRow,
    }
  } catch { return null }
}

/** One key for each memory folder. Without it, another user of the same computer could read the dashboard. */
export function accessKey(store) { let k = store.get('key'); if (!k) { k = randomBytes(24).toString('hex'); store.set('key', k) } return k }
const same = (a, b) => { const x = Buffer.from(String(a ?? '')), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }

export function serve(store, { port = 4747, sample = false } = {}) {
  const key = sample ? null : accessKey(store) // invented data needs no lock
  const clients = new Set()
  let prev = snapshot(store), debounce = null, watcher = null

  const broadcast = (event, data) => {
    if (!clients.size) return
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of clients) {
      try { res.write(payload) } catch { clients.delete(res) }
    }
  }

  const checkChanges = () => {
    const next = snapshot(store)
    if (!next) return
    if (!prev) { prev = next; return }
    let emittedHazard = false
    if (next.recallRowId > prev.recallRowId && next.recall) {
      if (next.recall.arm === 'hazard') {
        broadcast('hazard', { hazardId: next.recall.procedure_id, errorSig: next.recall.task || '' })
        emittedHazard = true
      } else {
        broadcast('recall', { procedureId: next.recall.procedure_id, task: next.recall.task || '', arm: next.recall.arm || '', ms: next.recall.ms ?? null })
      }
    }
    if (next.runRowId > prev.runRowId && next.run) {
      let title = next.run.task || ''
      try { title = store.db.prepare('SELECT title FROM procedures WHERE id=?').get(next.run.procedure_id)?.title || title } catch {}
      broadcast('learned', { procedureId: next.run.procedure_id, title, harness: next.run.harness || 'unknown' })
    }
    if (!emittedHazard && next.hazardKey !== prev.hazardKey && next.hazard) {
      broadcast('hazard', { hazardId: next.hazard.id, errorSig: next.hazard.error_sig || '' })
    }
    if (next.version !== prev.version) {
      broadcast('state', { version: next.version })
    }
    prev = next
  }

  const scheduleCheck = () => {
    if (!clients.size) return
    clearTimeout(debounce)
    debounce = setTimeout(checkChanges, 150)
    debounce.unref?.()
  }

  try {
    watcher = fs.watch(store.dir, { persistent: false }, scheduleCheck)
    watcher.on('error', () => {})
  } catch {}
  const poll = setInterval(() => { if (clients.size) checkChanges() }, 2500); poll.unref?.()
  const ping = setInterval(() => {
    for (const res of clients) { try { res.write(': ping\n\n') } catch { clients.delete(res) } }
  }, 25000); ping.unref?.()

  const server = http.createServer(async (req, res) => {
    const send = (status, type, data) => { res.writeHead(status, { 'content-type': type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); res.end(data) }
    const json = (status, data) => send(status, 'application/json; charset=utf-8', JSON.stringify(data))
    try {
      // Only this machine may talk to the server, and no other website may use the browser to reach it.
      const own = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`]
      if (!own.includes(req.headers.host)) return json(403, { error: 'Wrong host.' })
      if (req.headers.origin && !own.some(h => req.headers.origin === 'http://' + h)) return json(403, { error: 'Wrong origin.' })
      const cookie = `roadbook-${server.address().port}`, url = new URL(req.url, 'http://x')
      if (key && url.pathname === '/' && url.searchParams.has('key')) {
        if (!same(url.searchParams.get('key'), key)) return send(403, 'text/plain', 'That link is not valid. Run "roadbook dash" and open the link it prints.')
        res.writeHead(303, { location: '/', 'set-cookie': `${cookie}=${key}; HttpOnly; SameSite=Strict; Path=/`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); return res.end()
      }
      if (/^\/(api|v1)\//.test(url.pathname)) {
        const given = req.headers.authorization?.replace(/^Bearer /, '') || req.headers.cookie?.split(/; */).find(c => c.startsWith(cookie + '='))?.slice(cookie.length + 1)
        if (key && !same(given, key)) return json(401, { error: 'This dashboard is locked. Run “roadbook dash” and open the link it prints.' })
        if (req.method === 'GET' && url.pathname === '/api/events') {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
            'content-security-policy': CSP,
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
          })
          res.flushHeaders?.()
          clients.add(res)
          prev = snapshot(store) || prev
          res.write(`event: ready\ndata: ${JSON.stringify({ version: store.version() })}\n\n`)
          const drop = () => clients.delete(res)
          req.on('close', drop)
          res.on('close', drop)
          return
        }
        let body = {}
        if (req.method === 'POST') {
          if (!/^application\/json/.test(req.headers['content-type'] || '')) return json(415, { error: 'Send JSON.' })
          const parts = []; let size = 0
          for await (const c of req) { size += c.length; if (size > 8e6) return json(413, { error: 'The request is larger than 8 MB.' }); parts.push(c) }
          try { body = JSON.parse(Buffer.concat(parts)) } catch { return json(400, { error: 'That is not valid JSON.' }) }
          if (!body || typeof body !== 'object') return json(400, { error: 'Send a JSON object.' })
        }
        const out = await api(store, sample, req, url.pathname, body)
        if (req.method === 'POST') checkChanges()
        return json(200, out)
      }
      const file = path.join(WEB, path.normalize(url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)))
      if (!file.startsWith(WEB) || !TYPES[path.extname(file)] || !fs.existsSync(file)) return send(404, 'text/plain', 'Not found')
      send(200, TYPES[path.extname(file)], fs.readFileSync(file))
    } catch (e) { json(e.status || 500, { error: e.status ? e.message : 'Something went wrong. See the terminal.' }); if (!e.status) console.error(e) }
  })

  server.on('close', () => {
    clearTimeout(debounce)
    clearInterval(poll)
    clearInterval(ping)
    try { watcher?.close() } catch {}
    for (const res of clients) { try { res.end() } catch {} }
    clients.clear()
  })

  return new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', () => done(server)))
}
