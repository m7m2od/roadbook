#!/usr/bin/env node
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { text as readAll } from 'node:stream/consumers'
import { parseArgs } from 'node:util'

const HELP = `roadbook - remembers how your coding agent finished a task

Set up
  start                 turn learning on and add the Claude Code hooks
  enable                learn from finished tasks, and recall them
  disable               recall only, learn nothing new
  forget                neither learn nor recall (stored data stays until you prune it)
  connect <target> [--remove] [--project]
                        connect claude, codex, cursor, opencode, or print mcp config
  hooks [--remove]      add or remove the Claude Code hooks
  model                 also match by meaning: gets local models (about 650 MB)
  agents-md             print instructions for an AGENTS.md file

Memory
  ingest <file | ->     store one run from JSON
  backfill [--harness all|claude|codex|opencode|cursor] [--all] [--since <days>] [--dry-run]
                        learn from old sessions of this project, or of all projects
  recall "<task>" [--files f1,f2] [--all] [--json]
                        find how a similar task was done
  search "<question>" [--all]
                        find past conversations that answer a question (read now, not stored)
  show <id>             print one procedure as the agent sees it
  chain "<task>"        build a plan from several procedures
  note <id> "<text>"    add a sentence that the agent gets with this procedure
  aliases <id> [a,b,c | --clear]
                        show, set, or clear alternative task phrasings for recall
  hazards [--all] [--json] [--prune <id>]
                        list learned error-to-fix reflexes, or remove one
  recover "<error>" [--cmd "<command>"] [--all] [--json]
                        look up an earlier fix for a command error
  lessons [--all] [--apply [file]] [--dry-run] [--max <n>] [--json]
                        dead ends that keep coming back, or apply them to CLAUDE.md
  verify [id] [--all] [--json]
                        read-only check for missing files, git drift, and weak proof
  export <id> [--skill | --agents | --json] [--to <dir>] [--force]
                        export a procedure as a skill, AGENTS.md bullet, or JSON
  list [--all] [--json] list procedures of this project, or of all projects
  prune <id> | --stale | --retired [--dry-run]

Team (through git, no server)
  share <id>            write one procedure into .roadbook/shared, so that you can commit it
  trust [--remove]      use the shared procedures of this repository

Your data
  backup <file>         write a copy of the memory
  restore <file>        put a copy back (the current memory is kept beside it)
  retention <days | 0>  remove what is older than this many days (0 keeps everything)
  exclude <folder> [--remove]   never learn or recall in this folder
  audit                 list changes that people made to the memory
  wipe --yes            delete the whole memory

Look inside
  dash [--port 4747]    open the dashboard
  demo                  open the dashboard with invented sample data
  key                   print the key that other programs need to use the dashboard address
  status                show what is on and what is stored
  doctor [--json]       check Node, database, policy, model cache, harnesses, and drift
  mcp                   read-only MCP server over stdio
`

const rawArgs = process.argv.slice(2).flatMap(a => a.startsWith('--apply=') ? ['--apply', a.slice(8)] : [a])
const { values: opt, positionals: [cmd, ...args] } = parseArgs({
  args: rawArgs,
  allowPositionals: true,
  options: {
    all: { type: 'boolean' },
    remove: { type: 'boolean' },
    stale: { type: 'boolean' },
    retired: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    json: { type: 'boolean' },
    port: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    yes: { type: 'boolean' },
    version: { type: 'boolean', short: 'v' },
    cursor: { type: 'string' },
    project: { type: 'boolean' },
    harness: { type: 'string' },
    since: { type: 'string' },
    files: { type: 'string' },
    prune: { type: 'string' },
    cmd: { type: 'string' },
    apply: { type: 'boolean' },
    max: { type: 'string' },
    clear: { type: 'boolean' },
    skill: { type: 'boolean' },
    agents: { type: 'boolean' },
    to: { type: 'string' },
    force: { type: 'boolean' },
  },
})

const say = console.log, fail = m => { console.error(m); process.exitCode = 1 }
const homeDir = () => process.env.ROADBOOK_HOME || path.join(os.homedir(), '.roadbook')
const CURSOR_EVENTS = new Set(['beforeSubmitPrompt', 'afterFileEdit', 'beforeShellExecution', 'afterShellExecution', 'stop'])
const CODEX_TYPES = new Set(['session_meta', 'turn_context', 'event_msg', 'response_item'])

let opened, hereCache
async function getStore() {
  if (!opened) {
    const { Store } = await import('../src/store.js')
    opened = new Store()
  }
  return opened
}
async function hereProject() {
  if (!hereCache) {
    const { projectOf } = await import('../src/store.js')
    hereCache = projectOf(process.cwd())
  }
  return hereCache
}
function resolveProc(s, idOrPrefix) {
  if (!idOrPrefix) return { proc: null, error: 'Give the id of a procedure.' }
  const found = s.findProcedure(idOrPrefix)
  if (found) return { proc: found, error: '' }
  const matches = s.procedures().filter(p => p.id.startsWith(idOrPrefix))
  if (matches.length > 1) return { proc: null, error: `More than one procedure starts with "${idOrPrefix}". Give a longer id.` }
  return { proc: null, error: 'No procedure has that id.' }
}
function resolveHazard(s, idOrPrefix) {
  if (!idOrPrefix) return { hazard: null, error: 'Give the id of a hazard.' }
  const hs = s.hazards()
  const exact = hs.find(h => h.id === idOrPrefix)
  if (exact) return { hazard: exact, error: '' }
  const matches = hs.filter(h => h.id.startsWith(idOrPrefix))
  if (matches.length === 1) return { hazard: matches[0], error: '' }
  if (matches.length > 1) return { hazard: null, error: `More than one hazard starts with "${idOrPrefix}". Give a longer id.` }
  return { hazard: null, error: 'No hazard has that id.' }
}

function isCodexTranscript(file) {
  if (!file) return false
  if (/(?:^|[/\\])\.codex[/\\]/.test(file) || /(?:^|[/\\])rollout-[^/\\]+\.jsonl$/.test(file)) return true
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(4096), n = fs.readSync(fd, buf, 0, 4096, 0)
      const firstLine = buf.subarray(0, n).toString('utf8').split('\n').find(l => l.trim())
      if (firstLine) {
        const obj = JSON.parse(firstLine)
        if (CODEX_TYPES.has(obj?.type)) return true
      }
    } finally { fs.closeSync(fd) }
  } catch {}
  return false
}

async function hook() {
  // A hook must never break a prompt, so every error goes to a log file and the exit code stays 0.
  let store
  try {
    const raw = (await readAll(process.stdin)).replace(/^\uFEFF/, '')
    const e = JSON.parse(raw)
    if (!e || typeof e !== 'object' || e.agent_id) return
    const eventName = e.hook_event_name || e.event || opt.cursor || ''

    if (opt.cursor || CURSOR_EVENTS.has(eventName) || (e.conversation_id && eventName)) {
      const [{ Store }, { handleCursorHook }] = await Promise.all([import('../src/store.js'), import('../src/harnesses.js')])
      store = new Store()
      const payload = e.hook_event_name ? e : { ...e, hook_event_name: eventName }
      const out = await handleCursorHook(store, payload)
      if (out && Object.keys(out).length) say(JSON.stringify(out))
      return
    }

    if (eventName === 'PostToolUseFailure') {
      if (e.is_interrupt) return
      const error = e.error || e.tool_response?.stderr || e.tool_response?.error || (typeof e.tool_response === 'string' ? e.tool_response : '')
      if (!error || /^(?:Permission (?:to use|for this action)|Claude requested permissions|The user doesn't want to|[^\n]{0,300}requires approval)/.test(String(error))) return
      const [{ Store, projectOf }, { matchHazard, renderHazard }] = await Promise.all([import('../src/store.js'), import('../src/hazard.js')])
      store = new Store()
      if (store.consent === 'off' || store.excluded(e.cwd)) return
      const t0 = performance.now(), { project, root } = projectOf(e.cwd)
      const hazards = store.hazards(project)
      if (!hazards.length) return
      const command = e.tool_input?.command || e.tool_input?.cmd || ''
      const hit = matchHazard(hazards, { error, command, root })
      if (!hit) return
      const hzKey = 'hazard:' + hit.hazard.errorHash
      if (e.session_id) {
        if (store.recalledIn(e.session_id).has(hit.hazard.id)) return
        if (store.db.prepare('SELECT 1 FROM recalls WHERE session=? AND task_key=?').get(e.session_id, hzKey)) return
      }
      if (store.consent === 'on' && e.session_id) {
        store.logRecall({ session: e.session_id, project, task_key: hzKey, task: hit.hazard.errorSig, procedure: hit.hazard.id, arm: 'hazard', reason: hit.reason, ms: performance.now() - t0 })
        store.markHazardRecalled(hit.hazard.id)
      }
      const additionalContext = renderHazard(hit.hazard)
      if (additionalContext) say(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext } }))
      return
    }

    if (eventName === 'UserPromptSubmit') {
      const [{ Store }, { onPrompt }] = await Promise.all([import('../src/store.js'), import('../src/service.js')])
      store = new Store()
      const additionalContext = await onPrompt(store, e)
      if (additionalContext) say(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }))
      return
    }

    if (eventName === 'Stop') {
      const { Store } = await import('../src/store.js')
      store = new Store()
      if (store.consent !== 'on' || !e.transcript_path) return
      const codex = isCodexTranscript(e.transcript_path)
      const [{ record }, reader] = await Promise.all([
        import('../src/service.js'),
        codex ? import('../src/harnesses.js') : import('../src/transcript.js'),
      ])
      const traces = codex ? reader.readCodexTranscript(e.transcript_path) : reader.readTranscript(e.transcript_path)
      for (const t of traces) await record(store, t)
    }
  } catch (err) {
    try {
      const dir = homeDir(), log = path.join(dir, 'hook-errors.log')
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (fs.existsSync(log) && fs.statSync(log).size > 1e6) fs.rmSync(log)
      fs.appendFileSync(log, `${new Date().toISOString()} ${err.stack || err}\n`, { mode: 0o600 })
    } catch {}
  } finally {
    try { store?.close() } catch {}
  }
}

async function openDash(store, sample = false) {
  const { accessKey, serve } = await import('../src/server.js')
  const server = await serve(store, { port: Number(opt.port ?? 4747), sample })
  say(`${sample ? 'Sample data. ' : ''}Dashboard: http://127.0.0.1:${server.address().port}${sample ? '' : `/?key=${accessKey(store)}`}   (Ctrl+C stops it)`)
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { server.closeAllConnections(); server.close(() => { store.close(); process.exit(0) }) })
}

async function getModel() {
  const { load, loadSearch } = await import('../src/embed.js')
  say('Getting the engine from npm and the model from huggingface.co, about 650 MB on disk. None of your data is sent.')
  await load(true); await loadSearch(true); say('The models are ready.')
}

async function setConsent(v) {
  const s = await getStore()
  s.set('consent', v)
  s.note('Memory setting', v)
  if (s.consent !== v) throw new Error(s.policy.problem || `Your administrator allows “${s.policy.learning}” at most.`)
}

function assertNoSymlinks(absRoot, absFile) {
  const rel = path.relative(absRoot, absFile)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Target file is outside the destination folder.')
  if (fs.lstatSync(absRoot, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${absRoot} is a link. Roadbook does not write through it.`)
  let cur = absRoot
  for (const seg of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, seg)
    if (fs.lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${seg} is a link. Roadbook does not write through it.`)
  }
  if (fs.lstatSync(absFile + '.roadbook-tmp', { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Temporary file is a link. Roadbook does not write through it.')
}

function checkModelCacheOffline(dir) {
  const modelsDir = process.env.ROADBOOK_MODELS || path.join(dir, 'models')
  const engineDir = path.join(dir, 'engine', 'node_modules', '@huggingface', 'transformers')
  let engineInstalled = fs.existsSync(engineDir)
  if (!engineInstalled) {
    try { createRequire(import.meta.url).resolve('@huggingface/transformers'); engineInstalled = true } catch {}
  }
  let modelFiles = 0
  if (fs.existsSync(modelsDir)) {
    try { modelFiles = fs.globSync('**/*.onnx', { cwd: modelsDir }).length } catch {}
  }
  return { engineInstalled, modelsDir, modelCached: modelFiles > 0, modelFiles, ready: engineInstalled && modelFiles > 0 }
}

const commands = {
  hook,
  async start() {
    const { hooks } = await import('../src/setup.js')
    say(`Hooks added to ${hooks(true)}`)
    await setConsent('on')
    say('Learning is on. New Claude Code sessions are remembered.\nNext: "roadbook backfill" learns from old sessions, "roadbook connect" adds Codex, Cursor or OpenCode, "roadbook dash" opens the map, and "roadbook model" adds matching by meaning.')
  },
  async enable() { await setConsent('on'); say('Learning is on. Finished tasks are stored on this machine only.') },
  async disable() { await setConsent('read-only'); say('Learning is off. Recall still works.') },
  async forget() { await setConsent('off'); say('Learning and recall are off. Stored data was not deleted.') },
  async hooks() {
    const { hooks } = await import('../src/setup.js')
    say(`Hooks ${opt.remove ? 'removed from' : 'added to'} ${hooks(!opt.remove)}`)
  },
  async connect() {
    const target = (args[0] || '').toLowerCase()
    const { hooks, connectCodex, connectCursor, connectOpenCode, mcpSnippets } = await import('../src/setup.js')
    const install = !opt.remove
    if (target === 'mcp') {
      const snippets = mcpSnippets()
      if (opt.json) return say(JSON.stringify(snippets, null, 2))
      say(`Claude Code\n  ${snippets.claude}\n\nCodex CLI (~/.codex/config.toml)\n${snippets.codex}\n\nCursor (~/.cursor/mcp.json)\n${snippets.cursor}\n\nOpenCode (~/.config/opencode/opencode.json)\n${snippets.opencode}`)
      return
    }
    const projectRoot = opt.project ? (await hereProject()).root : null
    if (target === 'claude' || target === 'claude-code') return say(`Claude Code hooks ${install ? 'added to' : 'removed from'} ${hooks(install)}`)
    if (target === 'codex') return say(`Codex CLI hooks ${install ? 'added to' : 'removed from'} ${connectCodex(install, { projectRoot })}`)
    if (target === 'cursor') return say(`Cursor hooks ${install ? 'added to' : 'removed from'} ${connectCursor(install, { projectRoot })}`)
    if (target === 'opencode') return say(`OpenCode MCP ${install ? 'added to' : 'removed from'} ${connectOpenCode(install)}`)
    return fail('Choose one of: claude, codex, cursor, opencode, mcp.')
  },
  model: getModel,
  async 'agents-md'() { const { AGENTS } = await import('../src/setup.js'); say(AGENTS) },
  async ingest() {
    const { record } = await import('../src/service.js')
    const t = JSON.parse(args[0] === '-' ? await readAll(process.stdin) : fs.readFileSync(args[0], 'utf8'))
    if (!t.session_id || !t.task_description || !Array.isArray(t.tool_calls)) return fail('The JSON needs session_id, task_description and tool_calls.')
    const r = await record(await getStore(), { cwd: process.cwd(), ...t })
    r.stored ? say(`Stored ${r.procedure}\n${r.kept.length} of ${r.steps.length} steps kept. Proved by: ${r.verify}${r.proofNote ? `\nWeak proof: ${r.proofNote}` : ''}`) : fail(`Not stored. ${r.refused}`)
  },
  async backfill() {
    const s = await getStore(), dryRun = !!opt['dry-run']
    if (!dryRun && s.consent !== 'on') return fail('Learning is off. Run "roadbook enable" first.')
    const harnessArg = (opt.harness || 'all').toLowerCase()
    const allowed = new Set(['all', 'claude', 'claude-code', 'codex', 'opencode', 'cursor'])
    const selected = harnessArg === 'all' ? 'all' : harnessArg.split(',').map(x => x.trim()).filter(Boolean)
    if (selected !== 'all' && (!selected.length || selected.some(h => !allowed.has(h)))) {
      return fail('Choose --harness from: all, claude, codex, opencode, cursor.')
    }
    let cutoff = 0
    if (opt.since !== undefined) {
      const days = Number(opt.since)
      if (!Number.isFinite(days) || days <= 0) return fail('Give a positive number of days for --since.')
      cutoff = Date.now() - days * 864e5
    }
    const [{ discoverBackfill, HARNESS_LABELS }, { firstLine, projectOf }, { record }, { extract }, { taskKey }] = await Promise.all([
      import('../src/harnesses.js'),
      import('../src/store.js'),
      import('../src/service.js'),
      import('../src/extract.js'),
      import('../src/recall.js'),
    ])
    const here = projectOf(process.cwd()).project
    const byHarness = new Map()
    let runs = 0, stored = 0
    for (const batch of discoverBackfill(selected)) {
      for (const t of batch.traces) {
        if (!opt.all && projectOf(t.cwd).project !== here) continue
        const ts = t.ended || t.started || 0
        if (cutoff && ts && ts < cutoff) continue
        const label = HARNESS_LABELS[batch.harness] || batch.harness
        const stat = byHarness.get(label) || { runs: 0, stored: 0 }
        stat.runs++; runs++
        if (dryRun) {
          if (!s.excluded(t.cwd)) {
            const x = extract(t.tool_calls, projectOf(t.cwd).root)
            if (!x.refused && taskKey(firstLine(t.task_description))) { stat.stored++; stored++ }
          }
        } else if ((await record(s, t)).stored) {
          stat.stored++; stored++
        }
        byHarness.set(label, stat)
      }
    }
    for (const [label, st] of byHarness) say(`  ${label}: ${st.runs} tasks, ${st.stored} ${dryRun ? 'would store' : 'stored'}`)
    if (dryRun) say(`Dry run: read ${runs} tasks. Would store ${stored}. Nothing was written.`)
    else say(`Read ${runs} tasks. Stored ${stored}. The dashboard shows why each other task was not stored.`)
  },
  async recall() {
    const s = await getStore(), here = await hereProject()
    const [{ sync }, { recall }, { activeContext }] = await Promise.all([
      import('../src/team.js'),
      import('../src/service.js'),
      import('../src/drift.js'),
    ])
    sync(s, here.root, here.project)
    const explicitFiles = opt.files ? opt.files.split(',').map(f => f.trim()).filter(Boolean) : null
    const ctx = explicitFiles ? { dirty: explicitFiles, recent: [] } : await activeContext(here.root)
    const r = await recall(s, args.join(' '), { project: opt.all ? null : here.project, files: ctx, root: here.root })
    if (opt.json) {
      return say(JSON.stringify(r.hits.map(h => ({ id: h.proc.id, words: h.lexical, meaning: h.semantic, context: h.context, exact: h.exact, matchedFields: h.matchedFields, decision: h.decision, reason: h.reason })), null, 2))
    }
    if (!r.hits.length) return say('No matching procedure.')
    for (const h of r.hits) {
      const ctxPart = h.context > 0 ? `, context ${h.context.toFixed(2)}` : ''
      const fieldsPart = h.matchedFields?.length ? ` [${h.matchedFields.join(', ')}]` : ''
      say(`${{ use: 'MATCH  ', suggest: 'related', skip: 'skipped' }[h.decision]}  ${h.proc.id}\n         words ${h.lexical.toFixed(2)}, meaning ${h.semantic.toFixed(2)}${ctxPart}${fieldsPart}. ${h.reason}`)
    }
    if (ctx.dirty.length) {
      const list = ctx.dirty.slice(0, 4).join(', ') + (ctx.dirty.length > 4 ? ` and ${ctx.dirty.length - 4} more` : '')
      say(`Context: ${explicitFiles ? 'files' : 'modified in git'} (${list})`)
    }
    say(`${r.ms.toFixed(0)} ms`)
  },
  async search() {
    const question = args.join(' ').trim()
    if (!question) return fail('Give a question, for example: roadbook search "why did we drop the cache?"')
    const s = await getStore()
    if (s.consent === 'off') return fail('Memory is off. Run "roadbook enable" or "roadbook disable" first.')
    const [{ search }, { conversations }, { searchModel }, { projectOf }, { scrub }] = await Promise.all([
      import('../src/search.js'), import('../src/harnesses.js'), import('../src/embed.js'), import('../src/store.js'), import('../src/scrub.js'),
    ])
    const here = (await hereProject()).project
    const found = [...conversations(c => !s.excluded(c.cwd) && (opt.all || projectOf(c.cwd).project === here))]
    if (!found.length) return say('No past conversations here. Try --all.')
    const fresh = await searchModel()
    const model = fresh && { query: fresh.query, passages: texts => s.vectors(texts, fresh.passages) }
    let pool = found
    // shortcut: passages are embedded on every search, store the vectors when a project outgrows this limit
    if (model && found.length > 100) pool = (await search(question, found.map(c => c.turns))).slice(0, 100).map(h => found[h.index])
    const hits = (await search(question, pool.map(c => c.turns), model)).slice(0, 5)
    const oneLine = t => scrub(t, 100000).replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 300)
    for (const h of hits) say(`${pool[h.index].date}  ${pool[h.index].session}\n  ${oneLine(h.passage)}`)
    if (!model) say('Matched by words only. "roadbook model" adds matching by meaning.')
  },
  async show() {
    const s = await getStore(), { proc: p, error } = resolveProc(s, args[0])
    if (!p) return fail(error)
    const [{ render }, { withDrift }] = await Promise.all([import('../src/recall.js'), import('../src/drift.js')])
    say(render((await withDrift([p]))[0]))
  },
  async chain() {
    const s = await getStore(), { project, root } = await hereProject()
    const [{ plan }, { renderChain }] = await Promise.all([import('../src/service.js'), import('../src/recall.js')])
    say(renderChain(await plan(s, args.join(' '), project, root)))
  },
  async list() {
    const s = await getStore(), { project } = await hereProject()
    const ps = s.procedures(opt.all ? null : project)
    if (opt.json) return say(JSON.stringify(ps.map(({ vector, ...p }) => p), null, 2))
    for (const p of ps) say(`${p.id}\n  ${p.title}\n  recalled ${p.recalled}, later runs: ${p.passes} passed, ${p.fails} failed${p.retired ? '. ' + p.retired : ''}${p.missing.length ? '. File missing: ' + p.missing[0] : ''}`)
    if (!ps.length) say('Nothing is stored for this project yet.')
  },
  async prune() {
    const s = await getStore(), dry = !!opt['dry-run']
    const procIds = new Set(), hazardIds = new Set()
    const procs = s.procedures(), hazards = s.hazards()
    if (opt.stale) {
      for (const p of procs) if (p.missing.length) procIds.add(p.id)
      for (const h of hazards) if (h.missing.length) hazardIds.add(h.id)
    }
    if (opt.retired) {
      for (const p of procs) if (p.retired) procIds.add(p.id)
    }
    for (const arg of args) {
      if (arg.startsWith('hz-')) {
        const { hazard, error } = resolveHazard(s, arg)
        if (hazard) hazardIds.add(hazard.id)
        else if (error.startsWith('More than one')) return fail(error)
      } else {
        const { proc, error } = resolveProc(s, arg)
        if (proc) procIds.add(proc.id)
        else if (error.startsWith('More than one')) return fail(error)
      }
    }
    for (const id of procIds) {
      if (!dry) { s.remove(id); s.note('Procedure removed') }
      say(`${dry ? 'Would remove' : 'Removed'} ${id}`)
    }
    for (const id of hazardIds) {
      if (!dry) { s.removeHazard(id); s.note('Hazard removed') }
      say(`${dry ? 'Would remove' : 'Removed'} ${id}`)
    }
    if (!procIds.size && !hazardIds.size) say('Nothing to remove.')
  },
  async note() {
    if (!args[0]) return fail('Give the id of a procedure and a text.')
    const s = await getStore(), { proc: p, error } = resolveProc(s, args[0])
    if (!p) return fail(error)
    if (p.source === 'team') return fail('Your team shares this one. Change the note in its file.')
    const text = args.slice(1).join(' ')
    s.setNote(p.id, text)
    s.note(text ? 'Note written' : 'Note removed')
    say(text ? 'The agent gets this note with the procedure.' : 'The note is removed.')
  },
  async aliases() {
    if (!args[0]) return fail('Give the id of a procedure.')
    const s = await getStore(), { proc: p, error } = resolveProc(s, args[0])
    if (!p) return fail(error)
    if (opt.clear) {
      if (p.source === 'team') return fail('Your team shares this one. Change the aliases in its file.')
      s.setAliases(p.id, [])
      s.note('Aliases cleared', p.id)
      return say(`Aliases cleared for ${p.id}.`)
    }
    if (args.length === 1) {
      if (opt.json) return say(JSON.stringify({ id: p.id, aliases: p.aliases }, null, 2))
      return say(p.aliases.length ? p.aliases.join(', ') : 'No aliases set.')
    }
    if (p.source === 'team') return fail('Your team shares this one. Change the aliases in its file.')
    const list = args.slice(1).join(',').split(',').map(x => x.trim()).filter(Boolean)
    s.setAliases(p.id, list)
    s.note('Aliases updated', p.id)
    const updated = s.findProcedure(p.id)?.aliases || list
    say(`Aliases for ${p.id}: ${updated.join(', ') || '(none)'}`)
  },
  async hazards() {
    const s = await getStore(), { project } = await hereProject()
    if (opt.prune) {
      const { hazard: h, error } = resolveHazard(s, opt.prune)
      if (!h) return fail(error)
      s.removeHazard(h.id)
      s.note('Hazard removed')
      return say(`Removed ${h.id}`)
    }
    const hs = s.hazards(opt.all ? null : project)
    if (opt.json) return say(JSON.stringify(hs, null, 2))
    if (!hs.length) return say(opt.all ? 'No error fixes stored yet.' : 'No error fixes stored for this project yet.')
    for (const h of hs) {
      const fix = h.fixSteps.map(x => `${x.class === 'write' ? 'edit' : 'run'} ${x.target}`).join(' -> ')
      const status = h.missing.length ? `stale (missing ${h.missing[0]})` : h.proven ? 'proven' : 'weak'
      say(`${h.id}  [${status}, seen ${h.seen}${h.recalled ? `, recalled ${h.recalled}` : ''}]\n  Error: ${h.errorSig}${h.failedCmd ? `\n  Command: ${h.failedCmd}` : ''}\n  Fix: ${fix}${h.verify ? `\n  Proved by: ${h.verify}` : ''}`)
    }
  },
  async recover() {
    const query = args.join(' ').trim()
    if (!query) return fail('Give an error message to look up.')
    const [s, here, { recover }] = await Promise.all([getStore(), hereProject(), import('../src/service.js')])
    const r = recover(s, query, { project: opt.all ? null : here.project, command: opt.cmd || '', root: opt.all ? '' : here.root })
    if (opt.json) return say(JSON.stringify(r, null, 2))
    say(r.text || 'No matching hazard in memory.')
  },
  async lessons() {
    const [s, here, { lessons, applyLessons }] = await Promise.all([getStore(), hereProject(), import('../src/lessons.js')])
    const out = lessons(s.runs().filter(r => opt.all || r.project === here.project))
    if (opt.apply) {
      const max = opt.max !== undefined ? Number(opt.max) : 15
      if (!Number.isInteger(max) || max < 1) return fail('Give a whole number of 1 or more for --max.')
      const target = args[0] || (!fs.existsSync(path.join(here.root, 'CLAUDE.md')) && fs.existsSync(path.join(here.root, 'AGENTS.md')) ? 'AGENTS.md' : 'CLAUDE.md')
      const res = applyLessons(target, out.items, { root: here.root, dryRun: !!opt['dry-run'], max })
      if (opt.json) return say(JSON.stringify(res, null, 2))
      const rel = path.relative(here.root, res.file) || res.file
      if (opt['dry-run']) {
        return say(res.changed ? `Dry run for ${rel} (${res.count} lessons):\n${res.diff}` : `No changes for ${rel}.`)
      }
      if (res.changed) {
        s.note('Lessons applied', rel)
        return say(`Applied ${res.count} lessons to ${res.file}`)
      }
      return say(`${res.file} is already up to date (${res.count} lessons).`)
    }
    if (opt.json) return say(JSON.stringify(out, null, 2))
    say(out.items.map(i => '- ' + i.line).join('\n') || 'No dead end has come back yet.')
  },
  async verify() {
    const [s, here, { withDrift }] = await Promise.all([getStore(), hereProject(), import('../src/drift.js')])
    let procs
    if (args[0]) {
      const { proc: p, error } = resolveProc(s, args[0])
      if (!p) return fail(error)
      procs = [p]
    } else {
      procs = s.procedures(opt.all ? null : here.project)
    }
    if (!procs.length) return say(opt.json ? '[]' : 'Nothing is stored for this project yet.')
    await withDrift(procs, { fresh: true })
    const rows = procs.map(p => {
      let status = 'OK', detail = p.verify ? `proved by ${p.verify}` : ''
      if (p.retired) { status = 'RETIRED'; detail = p.retired }
      else if (p.missing.length) { status = 'STALE'; detail = `missing ${p.missing.slice(0, 3).join(', ')}${p.missing.length > 3 ? ` and ${p.missing.length - 3} more` : ''}` }
      else if (p.drift?.length) {
        status = 'DRIFTED'
        detail = p.drift.map(d => `${d.file} (${d.commits} ${d.commits === 1 ? 'commit' : 'commits'}${(d.added || d.deleted) ? `, +${d.added}/-${d.deleted}` : ''}${d.severity ? `, ${d.severity}` : ''})`).join('; ')
      } else if (!p.proven) { status = 'WEAK'; detail = p.proofNote || 'weak proof, seen once' }
      return { id: p.id, title: p.title, status, detail, missing: p.missing, drift: p.drift || [], retired: p.retired, proven: p.proven, proof: p.proof }
    })
    if (opt.json) return say(JSON.stringify(rows, null, 2))
    for (const r of rows) say(`${r.status.padEnd(8)} ${r.id}  ${r.title}${r.detail ? `\n         ${r.detail}` : ''}`)
    const counts = { OK: 0, DRIFTED: 0, STALE: 0, RETIRED: 0, WEAK: 0 }
    for (const r of rows) counts[r.status]++
    say(`\nChecked ${rows.length}: ${counts.OK} ok, ${counts.DRIFTED} drifted, ${counts.STALE} stale, ${counts.WEAK} weak, ${counts.RETIRED} retired.`)
    if (counts.STALE) say('Next: run "roadbook prune --stale" to remove procedures with missing files.')
    if (counts.RETIRED) say('Next: run "roadbook prune --retired" to remove retired procedures.')
  },
  async export() {
    if (!args[0]) return fail('Give the id of a procedure.')
    const [s, { toSkill, toAgentsBullet }, { toFile }] = await Promise.all([getStore(), import('../src/recall.js'), import('../src/team.js')])
    const { proc: p, error } = resolveProc(s, args[0])
    if (!p) return fail(error)
    if ((!p.proven || p.retired) && !opt.force) {
      return fail(`This procedure is ${p.retired ? 'retired' : 'not yet proven'}. Pass --force to export it anyway.`)
    }
    const mode = opt.json ? 'json' : opt.agents ? 'agents' : 'skill'
    const content = mode === 'json' ? JSON.stringify(toFile(p), null, 2) + '\n' : mode === 'agents' ? toAgentsBullet(p) + '\n' : toSkill(p)
    if (!opt.to) return process.stdout.write(content)
    const baseDir = path.resolve(opt.to)
    const skillName = p.id.replace(/[^a-z0-9-]/g, '').replace(/-[0-9a-f]{6}$/, '').replace(/^-+|-+$/g, '') || 'procedure'
    const target = mode === 'skill' ? path.join(baseDir, skillName, 'SKILL.md') : mode === 'json' ? path.join(baseDir, `${p.id}.json`) : path.join(baseDir, `${p.id}.md`)
    assertNoSymlinks(baseDir, target)
    if (fs.existsSync(target) && !opt.force) return fail(`${target} already exists. Pass --force to overwrite it.`)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    assertNoSymlinks(baseDir, target)
    const tmp = target + '.roadbook-tmp'
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, target)
    say(`Exported to ${target}`)
  },
  async share() {
    const [s, { share }] = await Promise.all([getStore(), import('../src/team.js')])
    const { proc: p, error } = resolveProc(s, args[0])
    if (!p) return fail(error)
    const f = share(p)
    s.note('Procedure shared')
    say(`Written to ${path.join(p.root, f)}\nRead it, then commit it. Your team gets it after "roadbook trust" in this repository.`)
  },
  async trust() {
    const [s, { root, project }, { FOLDER, sync, trust }] = await Promise.all([getStore(), hereProject(), import('../src/team.js')])
    trust(s, project, !opt.remove); sync(s, root, project)
    s.note(opt.remove ? 'Team memory no longer trusted' : 'Team memory trusted', project)
    say(opt.remove ? 'Shared procedures of this repository are no longer used.' : `Shared procedures of this repository are used now: ${s.procedures(project).filter(p => p.source === 'team').length}. This includes files that arrive later, so review ${FOLDER} like code.`)
  },
  async backup() { if (!args[0]) return fail('Give a file name.'); const s = await getStore(); s.backup(path.resolve(args[0])); s.note('Copy written'); say(`Copy written to ${args[0]}. It holds everything in the memory, so keep it private.`) },
  async restore() { if (!args[0]) return fail('Give a file name.'); const { restore } = await import('../src/store.js'); const kept = restore(path.resolve(args[0])); (await getStore()).note('Copy put back'); say(`Done. The earlier memory is in ${kept}`) },
  async retention() { const n = Number(args[0]); if (!args[0] || !Number.isInteger(n) || n < 0) return fail('Give a whole number of days, or 0 to keep everything.'); const s = await getStore(); s.set('retention', n); s.note('Days to keep', n || 'no limit'); say(`${s.retention ? `Anything older than ${s.retention} days is removed.` : 'Nothing is removed by age.'} Removed now: ${s.expire()}`) },
  async exclude() { const s = await getStore(), now = s.exclude; if (!args[0]) return say([...now, ...s.policy.exclude.map(f => `${f}   (administrator)`)].join('\n') || 'No folder is excluded.'); const f = path.resolve(args[0]), next = now.filter(x => x !== f); if (!opt.remove) next.push(f); s.set('exclude', JSON.stringify(next)); s.note(opt.remove ? 'Folder allowed again' : 'Folder excluded'); say(`${opt.remove ? 'Allowed again' : 'Excluded'}: ${f}${opt.remove ? '' : '\nWhat was stored before stays. Remove it with "roadbook prune <id>".'}`) },
  async audit() { const rows = (await getStore()).audit(1000); say(rows.map(r => `${new Date(r.at).toISOString()}  ${r.action}${r.detail ? ': ' + r.detail : ''}`).join('\n') || 'No changes yet.') },
  async wipe() { if (!opt.yes) return fail('This deletes the whole memory and cannot be undone. Run "roadbook wipe --yes" to do it.'); const { wipe } = await import('../src/store.js'); wipe(); say('The memory is deleted. Copies made with "roadbook backup" are not touched.') },
  async key() { const { accessKey } = await import('../src/server.js'); say(accessKey(await getStore())) },
  async dash() { await openDash(await getStore()) },
  async demo() {
    const [{ loadSample }, { embed }, { home, Store }] = await Promise.all([
      import('../src/sample.js'),
      import('../src/embed.js'),
      import('../src/store.js'),
    ])
    process.env.ROADBOOK_MODELS ||= path.join(home(), 'models')
    const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'roadbook-demo-')))
    loadSample(s, true)
    for (const p of s.procedures()) { const v = await embed(p.title); if (v) s.setVector(p.id, v) }
    await openDash(s, true)
  },
  async status() {
    const [s, here, { embed }, { hooksInstalled, detectHarnesses }, { POLICY_FILE }, { teamState }, { home }] = await Promise.all([
      getStore(),
      hereProject(),
      import('../src/embed.js'),
      import('../src/setup.js'),
      import('../src/policy.js'),
      import('../src/team.js'),
      import('../src/store.js'),
    ])
    const team = teamState(s, here.root, here.project), ps = s.procedures(), hs = s.hazards()
    const roots = [...new Set([here.root, ...s.roots().map(r => r.root)])]
    const harnesses = detectHarnesses(roots)
    const connected = harnesses.filter(h => h.hooked || h.mcpConfigured).map(h => `${h.label} (${[h.hooked && 'hooks', h.mcpConfigured && 'MCP'].filter(Boolean).join(' + ')})`)
    say(`Memory:      ${{ on: 'learning and recalling', 'read-only': 'recall only', off: 'off' }[s.consent]}
Hooks:       ${hooksInstalled() ? 'installed' : 'not installed (roadbook hooks)'}
Connected:   ${connected.length ? connected.join(', ') : 'none (roadbook connect)'}
Meaning:     ${await embed('test') ? 'ready' : 'no model (roadbook model)'}
Procedures:  ${ps.length} in ${new Set(ps.map(p => p.project)).size} projects
Hazards:     ${hs.length} in ${new Set(hs.map(h => h.project)).size} projects
Kept for:    ${s.retention ? s.retention + ' days' : 'no limit'}${s.policy.managed ? `\nRules:       set by your administrator in ${POLICY_FILE}` : ''}${s.policy.problem ? '\n' + s.policy.problem : ''}${team.files ? `\nTeam:        ${team.files} shared here, ${team.trusted ? 'trusted' : 'not used. Read them, then run "roadbook trust"'}` : ''}
Stored in:   ${s.dir}`)
    const log = path.join(home(), 'hook-errors.log')
    if (fs.existsSync(log)) say(`Hook errors: see ${log}`)
  },
  async doctor() {
    const [{ BIN, detectHarnesses }, { POLICY_FILE, readPolicy }, { withDrift }, { teamState }, { home, projectOf, Store }] = await Promise.all([
      import('../src/setup.js'),
      import('../src/policy.js'),
      import('../src/drift.js'),
      import('../src/team.js'),
      import('../src/store.js'),
    ])
    const nodeVersion = process.versions.node, nodeMajor = Number(nodeVersion.split('.')[0])
    const nodePath = (n => (fs.existsSync(n) ? n : process.execPath))(process.execPath.replace(/\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/, '/opt/$1/bin/node'))
    let sqliteOk = false
    try { await import('node:sqlite'); sqliteOk = true } catch {}

    const dir = home(), dbFile = path.join(dir, 'roadbook.db'), policy = readPolicy(), here = projectOf(process.cwd())
    const errors = [], warnings = []
    if (nodeMajor < 24) errors.push(`Node ${nodeVersion} is too old. Roadbook requires Node 24 or newer.`)
    if (!sqliteOk) errors.push('node:sqlite is not available in this Node build.')
    if (policy.problem) errors.push(policy.problem)

    const dbInfo = { path: dbFile, exists: fs.existsSync(dbFile), size: 0, mode: null, quickCheck: null, userVersion: null, error: null }
    let s = null
    try {
      s = new Store(dir, policy)
      if (fs.existsSync(dbFile)) {
        const st = fs.statSync(dbFile)
        dbInfo.exists = true; dbInfo.size = st.size; dbInfo.mode = '0' + (st.mode & 0o777).toString(8)
        if ((st.mode & 0o077) !== 0) warnings.push(`Database permissions are ${dbInfo.mode} (expected 0600).`)
      }
      dbInfo.quickCheck = s.db.prepare('PRAGMA quick_check').get()?.quick_check || null
      dbInfo.userVersion = s.db.prepare('PRAGMA user_version').get()?.user_version ?? null
      if (dbInfo.quickCheck !== 'ok') errors.push(`Database quick_check failed: ${dbInfo.quickCheck}`)
    } catch (e) {
      dbInfo.error = e.message
      errors.push(e.message)
    }

    const modelCache = checkModelCacheOffline(dir)
    const roots = [...new Set([here.root, ...(s ? s.roots().map(r => r.root) : [])])]
    const harnesses = detectHarnesses(roots)

    let projectStats = null, team = null, consent = null
    if (s) {
      consent = s.consent
      const procs = s.procedures(here.project)
      await withDrift(procs)
      const hazardsHere = s.hazards(here.project), hazardsAll = s.hazards()
      projectStats = {
        project: here.project,
        root: here.root,
        procedures: procs.length,
        proven: procs.filter(p => p.proven && !p.retired && !p.missing.length).length,
        weak: procs.filter(p => !p.proven && !p.retired && !p.missing.length).length,
        drifted: procs.filter(p => p.drift?.length > 0).length,
        stale: procs.filter(p => p.missing.length > 0).length,
        retired: procs.filter(p => !!p.retired).length,
        hazards: hazardsHere.length,
        hazardsTotal: hazardsAll.length,
      }
      team = teamState(s, here.root, here.project)
      s.close()
    }

    const logFile = path.join(dir, 'hook-errors.log')
    const hookLog = fs.existsSync(logFile)
      ? { path: logFile, exists: true, size: fs.statSync(logFile).size, lines: fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length }
      : { path: logFile, exists: false, size: 0, lines: 0 }
    if (hookLog.exists) warnings.push(`Hook error log present: ${logFile} (${hookLog.lines} lines).`)

    const report = {
      ok: errors.length === 0,
      node: { version: nodeVersion, ok: nodeMajor >= 24, path: nodePath },
      sqlite: { ok: sqliteOk },
      bin: BIN,
      database: dbInfo,
      consent,
      policy: { file: POLICY_FILE, managed: policy.managed, learning: policy.learning, problem: policy.problem || null },
      model: modelCache,
      harnesses,
      project: projectStats,
      team,
      hookErrors: hookLog,
      warnings,
      errors,
    }
    if (opt.json) {
      say(JSON.stringify(report, null, 2))
      if (!report.ok) process.exitCode = 1
      return
    }
    say(`Roadbook doctor\n`)
    say(`Node:        v${nodeVersion} (${nodeMajor >= 24 ? 'ok' : 'needs >= 24'})`)
    say(`SQLite:      ${sqliteOk ? 'node:sqlite ok' : 'missing'}`)
    say(`Binary:      ${BIN}`)
    say(`Runtime:     ${nodePath}`)
    say(`Database:    ${dbInfo.path}${dbInfo.error ? ` (error: ${dbInfo.error})` : ` (${(dbInfo.size / 1024).toFixed(1)} KB, mode ${dbInfo.mode || 'n/a'}, v${dbInfo.userVersion}, quick_check ${dbInfo.quickCheck})`}`)
    if (s) say(`Consent:     ${report.consent}`)
    say(`Policy:      ${policy.problem ? policy.problem : policy.managed ? `managed (${POLICY_FILE})` : 'none'}`)
    say(`Model cache: ${modelCache.ready ? `ready (${modelCache.modelsDir})` : `not cached (${modelCache.modelsDir}; run "roadbook model" for meaning search)`}`)
    say(`\nHarnesses`)
    for (const h of harnesses) {
      const state = [h.installed ? 'installed' : 'not found', h.hooked && 'hooks', h.mcpConfigured && 'MCP', h.sessionsFound ? `${h.sessionsFound} sessions` : null].filter(Boolean).join(', ')
      say(`  ${h.label.padEnd(12)} ${state}`)
    }
    if (projectStats) {
      say(`\nProject (${projectStats.project})`)
      say(`  Procedures: ${projectStats.procedures} (${projectStats.proven} proven, ${projectStats.weak} weak, ${projectStats.drifted} drifted, ${projectStats.stale} stale, ${projectStats.retired} retired)`)
      say(`  Hazards:    ${projectStats.hazards} here (${projectStats.hazardsTotal} total)`)
      say(`  Team:       ${team.files ? `${team.files} shared files, ${team.trusted ? 'trusted' : 'not trusted'}` : 'no shared files'}`)
    }
    say(`\nHook log:    ${hookLog.exists ? `${hookLog.path} (${hookLog.lines} lines, ${(hookLog.size / 1024).toFixed(1)} KB)` : 'clean'}`)
    if (warnings.length) say(`\nNotes\n${warnings.map(w => `  - ${w}`).join('\n')}`)
    if (errors.length) {
      say(`\nProblems\n${errors.map(e => `  - ${e}`).join('\n')}`)
      process.exitCode = 1
    }
  },
  async mcp() { const { serveMcp } = await import('../src/mcp.js'); await serveMcp(await getStore()) },
}

if (opt.version) say(createRequire(import.meta.url)('../package.json').version)
else if (!cmd || opt.help || !commands[cmd]) { say(HELP); if (cmd && !opt.help) process.exitCode = 1 }
else try { await commands[cmd]() } catch (e) { fail(e.code === 'EADDRINUSE' ? 'That port is in use. Try --port 4848.' : e.message) }
