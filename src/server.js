import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { embed, MODEL } from './embed.js'
import { extract } from './extract.js'
import { commonFiles, render, renderChain, RULES, tokens, toSkill } from './recall.js'
import { plan, recall, record, savings } from './service.js'
import { hooksInstalled } from './setup.js'
import { firstLine, MIN_USES } from './store.js'

const WEB = fileURLToPath(new URL('../web/', import.meta.url))
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' }
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const plain = p => { const { vector, ...rest } = p; return { ...rest, hasMeaning: !!vector, text: render(p), tokens: tokens(render(p)), skill: toSkill(p) } }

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
  return { retrieval: files.includes('retrieval.json') ? read('retrieval.json') : null, agent: files.filter(f => /^agent-.*\.json$/.test(f)).sort().map(f => { const { arms, ...r } = read(f); return r }) }
}

function state(store, sample) {
  const worth = savings(store.runs()), procs = store.procedures(), runs = store.runs().map(({ steps, ...r }) => ({ ...r, cut: steps.filter(s => !s.kept).length }))
  // What each run with memory saved against the middle run without it. Below zero means it cost more.
  for (const r of runs) {
    const pair = r.arm === 'memory' && r.outcome === 'passed' && worth.pairs.find(p => p.id === r.recalled_id)
    if (pair) r.saved = Object.fromEntries(['calls', 'tokens', 'cost'].map(k => [k, pair[k][0] === null || r[k] === null ? null : pair[k][0] - r[k]]))
  }
  return { version: store.version(), sample, consent: store.consent, holdout: store.holdout, hooks: hooksInstalled(), home: store.dir.replace(process.env.HOME, '~'), rules: { ...RULES, minUses: MIN_USES }, model: MODEL,
    procedures: procs.map(plain), runs, edges: edges(procs), savings: worth, bench: bench() }
}

async function api(store, sample, req, body) {
  const at = req.method + ' ' + req.url
  const need = k => { if (typeof body[k] !== 'string' || !body[k].trim()) throw Object.assign(new Error(`"${k}" must be text.`), { status: 400 }); return body[k] }
  if (at === 'GET /api/state') return state(store, sample)
  if (at === 'POST /api/run') { const r = store.runs().find(r => r.id === need('id')); if (!r) throw Object.assign(new Error('No run has that id.'), { status: 404 }); return r }
  if (at === 'POST /api/recall') {
    const r = await recall(store, need('task'), { project: body.project || null, all: true, meaning: 'always' })
    return { ...r, use: r.use?.proc.id ?? null, text: r.use ? render(r.use.proc) : '', hits: r.hits.map(({ proc, ...h }) => ({ ...h, id: proc.id, title: proc.title, project: proc.project })) }
  }
  if (at === 'POST /api/chain') {
    const project = need('project'), root = store.procedures(project)[0]?.root
    const c = await plan(store, firstLine(need('task')), project, root)
    return { ...c, text: renderChain(c), steps: c.steps.map(s => ({ ...s, proc: undefined, id: s.proc.id, title: s.proc.title, verify: s.proc.verify, writes: s.proc.writes })) }
  }
  if (at === 'POST /api/consent') { if (!['on', 'read-only', 'off'].includes(body.consent)) throw Object.assign(new Error('Unknown choice.'), { status: 400 }); store.set('consent', body.consent); return { consent: body.consent } }
  if (at === 'GET /api/version') return { version: store.version() }
  if (at === 'POST /api/mark') { if (!['pinned', 'paused', ''].includes(body.mark)) throw Object.assign(new Error('Unknown choice.'), { status: 400 }); store.mark(need('id'), body.mark); return { mark: body.mark } }
  if (at === 'POST /api/holdout') { if (!(body.share >= 0 && body.share <= 0.5)) throw Object.assign(new Error('Choose a share from 0 to 0.5.'), { status: 400 }); store.set('holdout', body.share); return { holdout: body.share } }
  if (at === 'POST /api/remove') return { removed: store.remove(need('id')) }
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

export function serve(store, { port = 4747, sample = false } = {}) {
  const server = http.createServer(async (req, res) => {
    const send = (status, type, data) => { res.writeHead(status, { 'content-type': type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); res.end(data) }
    const json = (status, data) => send(status, 'application/json; charset=utf-8', JSON.stringify(data))
    try {
      // Only this machine may talk to the server, and no other website may use the browser to reach it.
      const own = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`]
      if (!own.includes(req.headers.host)) return json(403, { error: 'Wrong host.' })
      if (req.headers.origin && !own.some(h => req.headers.origin === 'http://' + h)) return json(403, { error: 'Wrong origin.' })
      if (/^\/(api|v1)\//.test(req.url)) {
        let body = {}
        if (req.method === 'POST') {
          if (!/^application\/json/.test(req.headers['content-type'] || '')) return json(415, { error: 'Send JSON.' })
          const parts = []; let size = 0
          for await (const c of req) { size += c.length; if (size > 8e6) return json(413, { error: 'The request is larger than 8 MB.' }); parts.push(c) }
          try { body = JSON.parse(Buffer.concat(parts)) } catch { return json(400, { error: 'That is not valid JSON.' }) }
          if (!body || typeof body !== 'object') return json(400, { error: 'Send a JSON object.' })
        }
        return json(200, await api(store, sample, req, body))
      }
      const file = path.join(WEB, path.normalize(new URL(req.url, 'http://x').pathname === '/' ? 'index.html' : decodeURIComponent(new URL(req.url, 'http://x').pathname)))
      if (!file.startsWith(WEB) || !TYPES[path.extname(file)] || !fs.existsSync(file)) return send(404, 'text/plain', 'Not found')
      send(200, TYPES[path.extname(file)], fs.readFileSync(file))
    } catch (e) { json(e.status || 500, { error: e.status ? e.message : 'Something went wrong. See the terminal.' }); if (!e.status) console.error(e) }
  })
  return new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', () => done(server)))
}
