#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { text as readAll } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { embed, load } from '../src/embed.js'
import { render, renderChain } from '../src/recall.js'
import { onPrompt, plan, recall, record } from '../src/service.js'
import { AGENTS, hooks, hooksInstalled } from '../src/setup.js'
import { home, projectOf, Store } from '../src/store.js'
import { readTranscript } from '../src/transcript.js'

const HELP = `sikka - remembers how your coding agent finished a task

Set up
  start                 turn learning on and add the Claude Code hooks
  enable                learn from finished tasks, and recall them
  disable               recall only, learn nothing new
  forget                neither learn nor recall (stored data stays until you prune it)
  hooks [--remove]      add or remove the Claude Code hooks
  model                 also match by meaning: gets a local model (about 500 MB)
  agents-md             print instructions for an AGENTS.md file

Memory
  ingest <file | ->     store one run from JSON
  backfill [--all]      learn from old Claude Code sessions of this project, or of all projects
  recall "<task>"       find how a similar task was done
  show <id>             print one procedure as the agent sees it
  chain "<task>"        build a plan from several procedures
  list [--all]          list procedures of this project, or of all projects
  prune <id> | --stale | --retired [--dry-run]

Look inside
  dash [--port 4747]    open the dashboard
  demo                  open the dashboard with invented sample data
  status                show what is on and what is stored
  mcp                   read-only MCP server over stdio
`
const { values: opt, positionals: [cmd, ...args] } = parseArgs({ allowPositionals: true, options: { all: { type: 'boolean' }, remove: { type: 'boolean' }, stale: { type: 'boolean' }, retired: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, port: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
const say = console.log, fail = m => { console.error(m); process.exitCode = 1 }

async function openDash(store, sample = false) {
  const { serve } = await import('../src/server.js')
  const server = await serve(store, { port: Number(opt.port ?? 4747), sample })
  say(`${sample ? 'Sample data. ' : ''}Dashboard: http://127.0.0.1:${server.address().port}   (Ctrl+C stops it)`)
}
async function getModel() {
  say('Getting the engine from npm and the model from huggingface.co, about 500 MB on disk. None of your data is sent.')
  await load(true); say('The model is ready.')
}

async function hook() {
  // A hook must never break a prompt, so every error goes to a log file and the exit code stays 0.
  try {
    const e = JSON.parse(await readAll(process.stdin))
    if (e.agent_id) return
    const store = new Store()
    if (e.hook_event_name === 'UserPromptSubmit') {
      const additionalContext = await onPrompt(store, e)
      if (additionalContext) say(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }))
    } else if (e.hook_event_name === 'Stop' && store.consent === 'on') for (const t of readTranscript(e.transcript_path)) await record(store, t)
  } catch (err) {
    try { fs.appendFileSync(path.join(home(), 'hook-errors.log'), `${new Date().toISOString()} ${err.stack}\n`, { mode: 0o600 }) } catch {}
  }
}

const commands = {
  hook,
  start() { say(`Hooks added to ${hooks(true)}`); store().set('consent', 'on'); say('Learning is on. New Claude Code sessions are remembered.\nNext: "sikka backfill" learns from old sessions, "sikka dash" opens the map, and "sikka model" adds matching by meaning.') },
  enable() { store().set('consent', 'on'); say('Learning is on. Finished tasks are stored on this machine only.') },
  disable() { store().set('consent', 'read-only'); say('Learning is off. Recall still works.') },
  forget() { store().set('consent', 'off'); say('Learning and recall are off. Stored data was not deleted.') },
  hooks() { say(`Hooks ${opt.remove ? 'removed from' : 'added to'} ${hooks(!opt.remove)}`) },
  model: getModel,
  'agents-md': () => say(AGENTS),
  async ingest() {
    const t = JSON.parse(args[0] === '-' ? await readAll(process.stdin) : fs.readFileSync(args[0], 'utf8'))
    if (!t.session_id || !t.task_description || !Array.isArray(t.tool_calls)) return fail('The JSON needs session_id, task_description and tool_calls.')
    const r = await record(store(), { cwd: process.cwd(), ...t })
    r.stored ? say(`Stored ${r.procedure}\n${r.kept.length} of ${r.steps.length} steps kept. Proved by: ${r.verify}${r.proofNote ? `\nWeak proof: ${r.proofNote}` : ''}`) : fail(`Not stored. ${r.refused}`)
  },
  async backfill() {
    const s = store()
    if (s.consent !== 'on') return fail('Learning is off. Run "sikka enable" first.')
    const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'), here = projectOf(process.cwd()).project
    let runs = 0, stored = 0
    for (const file of fs.globSync('*/*.jsonl', { cwd: base })) for (const t of readTranscript(path.join(base, file))) {
      if (!opt.all && projectOf(t.cwd).project !== here) continue
      runs++; if ((await record(s, t)).stored) stored++
    }
    say(`Read ${runs} tasks. Stored ${stored}. The dashboard shows why each other task was not stored.`)
  },
  async recall() {
    const r = await recall(store(), args.join(' '), { project: opt.all ? null : project })
    if (opt.json) return say(JSON.stringify(r.hits.map(h => ({ id: h.proc.id, words: h.lexical, meaning: h.semantic, exact: h.exact, decision: h.decision, reason: h.reason })), null, 2))
    if (!r.hits.length) return say('No matching procedure.')
    for (const h of r.hits) say(`${{ use: 'MATCH  ', suggest: 'related', skip: 'skipped' }[h.decision]}  ${h.proc.id}\n         words ${h.lexical.toFixed(2)}, meaning ${h.semantic.toFixed(2)}. ${h.reason}`)
    say(`${r.ms.toFixed(0)} ms`)
  },
  show() { const p = store().procedures().find(p => p.id === args[0]); p ? say(render(p)) : fail('No procedure has that id.') },
  async chain() { const { project, root } = projectOf(process.cwd()); say(renderChain(await plan(store(), args.join(' '), project, root))) },
  list() { const ps = store().procedures(opt.all ? null : project); if (opt.json) return say(JSON.stringify(ps.map(({ vector, ...p }) => p), null, 2)); for (const p of ps) say(`${p.id}\n  ${p.title}\n  recalled ${p.recalled}, later runs: ${p.passes} passed, ${p.fails} failed${p.retired ? '. ' + p.retired : ''}${p.missing.length ? '. File missing: ' + p.missing[0] : ''}`); if (!ps.length) say('Nothing is stored for this project yet.') },
  prune() {
    const s = store(), ids = s.procedures().filter(p => args.includes(p.id) || (opt.stale && p.missing.length) || (opt.retired && p.retired)).map(p => p.id)
    for (const id of ids) { if (!opt['dry-run']) s.remove(id); say(`${opt['dry-run'] ? 'Would remove' : 'Removed'} ${id}`) }
    if (!ids.length) say('Nothing to remove.')
  },
  dash: () => openDash(store()),
  async demo() {
    const { loadSample } = await import('../src/sample.js')
    process.env.SIKKA_MODELS ||= path.join(home(), 'models')
    const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'sikka-demo-')))
    loadSample(s, true)
    for (const p of s.procedures()) { const v = await embed(p.title); if (v) s.setVector(p.id, v) }
    await openDash(s, true)
  },
  async status() { const s = store(), ps = s.procedures(); say(`Memory:      ${{ on: 'learning and recalling', 'read-only': 'recall only', off: 'off' }[s.consent]}\nHooks:       ${hooksInstalled() ? 'installed' : 'not installed (sikka hooks)'}\nMeaning:     ${await embed('test') ? 'ready' : 'no model (sikka model)'}\nProcedures:  ${ps.length} in ${new Set(ps.map(p => p.project)).size} projects\nStored in:   ${s.dir}`); const log = path.join(home(), 'hook-errors.log'); if (fs.existsSync(log)) say(`Hook errors: see ${log}`) },
  async mcp() { const { serveMcp } = await import('../src/mcp.js'); await serveMcp(store()) },
}
let opened
const store = () => (opened ??= new Store())
const project = projectOf(process.cwd()).project
if (!cmd || opt.help || !commands[cmd]) { say(HELP); if (cmd && !opt.help) process.exitCode = 1 } else try { await commands[cmd]() } catch (e) { fail(e.code === 'EADDRINUSE' ? 'That port is in use. Try --port 4848.' : e.message) }
