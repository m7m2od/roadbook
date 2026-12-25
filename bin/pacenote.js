#!/usr/bin/env node
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { text as readAll } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { embed, load } from '../src/embed.js'
import { render, renderChain } from '../src/recall.js'
import { onPrompt, plan, recall, record } from '../src/service.js'
import { AGENTS, hooks, hooksInstalled } from '../src/setup.js'
import { POLICY_FILE } from '../src/policy.js'
import { withDrift } from '../src/drift.js'
import { lessons } from '../src/lessons.js'
import { FOLDER, share, sync, teamState, trust } from '../src/team.js'
import { home, projectOf, restore, Store, wipe } from '../src/store.js'
import { readTranscript } from '../src/transcript.js'

const HELP = `pacenote - remembers how your coding agent finished a task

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
  note <id> "<text>"     add a sentence that the agent gets with this procedure
  lessons               dead ends that keep coming back, as lines for CLAUDE.md
  list [--all]          list procedures of this project, or of all projects
  prune <id> | --stale | --retired [--dry-run]

Team (through git, no server)
  share <id>            write one procedure into .pacenote/shared, so that you can commit it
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
  mcp                   read-only MCP server over stdio
`
const { values: opt, positionals: [cmd, ...args] } = parseArgs({ allowPositionals: true, options: { all: { type: 'boolean' }, remove: { type: 'boolean' }, stale: { type: 'boolean' }, retired: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, port: { type: 'string' }, help: { type: 'boolean', short: 'h' }, yes: { type: 'boolean' }, version: { type: 'boolean', short: 'v' } } })
const say = console.log, fail = m => { console.error(m); process.exitCode = 1 }

async function openDash(store, sample = false) {
  const { accessKey, serve } = await import('../src/server.js')
  const server = await serve(store, { port: Number(opt.port ?? 4747), sample })
  say(`${sample ? 'Sample data. ' : ''}Dashboard: http://127.0.0.1:${server.address().port}${sample ? '' : `/?key=${accessKey(store)}`}   (Ctrl+C stops it)`)
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { server.closeAllConnections(); server.close(() => { store.close(); process.exit(0) }) })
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
    try { const log = path.join(home(), 'hook-errors.log'); if (fs.existsSync(log) && fs.statSync(log).size > 1e6) fs.rmSync(log); fs.appendFileSync(log, `${new Date().toISOString()} ${err.stack}\n`, { mode: 0o600 }) } catch {}
  }
}

const commands = {
  hook,
  start() { say(`Hooks added to ${hooks(true)}`); setConsent('on'); say('Learning is on. New Claude Code sessions are remembered.\nNext: "pacenote backfill" learns from old sessions, "pacenote dash" opens the map, and "pacenote model" adds matching by meaning.') },
  enable() { setConsent('on'); say('Learning is on. Finished tasks are stored on this machine only.') },
  disable() { setConsent('read-only'); say('Learning is off. Recall still works.') },
  forget() { setConsent('off'); say('Learning and recall are off. Stored data was not deleted.') },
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
    if (s.consent !== 'on') return fail('Learning is off. Run "pacenote enable" first.')
    const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'), here = projectOf(process.cwd()).project
    let runs = 0, stored = 0
    for (const file of fs.globSync('*/*.jsonl', { cwd: base })) for (const t of readTranscript(path.join(base, file))) {
      if (!opt.all && projectOf(t.cwd).project !== here) continue
      runs++; if ((await record(s, t)).stored) stored++
    }
    say(`Read ${runs} tasks. Stored ${stored}. The dashboard shows why each other task was not stored.`)
  },
  async recall() {
    { const h = projectOf(process.cwd()); sync(store(), h.root, h.project) }
    const r = await recall(store(), args.join(' '), { project: opt.all ? null : project })
    if (opt.json) return say(JSON.stringify(r.hits.map(h => ({ id: h.proc.id, words: h.lexical, meaning: h.semantic, exact: h.exact, decision: h.decision, reason: h.reason })), null, 2))
    if (!r.hits.length) return say('No matching procedure.')
    for (const h of r.hits) say(`${{ use: 'MATCH  ', suggest: 'related', skip: 'skipped' }[h.decision]}  ${h.proc.id}\n         words ${h.lexical.toFixed(2)}, meaning ${h.semantic.toFixed(2)}. ${h.reason}`)
    say(`${r.ms.toFixed(0)} ms`)
  },
  async show() { const p = store().procedures().find(p => p.id === args[0]); p ? say(render((await withDrift([p]))[0])) : fail('No procedure has that id.') },
  async chain() { const { project, root } = projectOf(process.cwd()); say(renderChain(await plan(store(), args.join(' '), project, root))) },
  list() { const ps = store().procedures(opt.all ? null : project); if (opt.json) return say(JSON.stringify(ps.map(({ vector, ...p }) => p), null, 2)); for (const p of ps) say(`${p.id}\n  ${p.title}\n  recalled ${p.recalled}, later runs: ${p.passes} passed, ${p.fails} failed${p.retired ? '. ' + p.retired : ''}${p.missing.length ? '. File missing: ' + p.missing[0] : ''}`); if (!ps.length) say('Nothing is stored for this project yet.') },
  prune() {
    const s = store(), ids = s.procedures().filter(p => args.includes(p.id) || (opt.stale && p.missing.length) || (opt.retired && p.retired)).map(p => p.id)
    for (const id of ids) { if (!opt['dry-run']) { s.remove(id); s.note('Procedure removed') } say(`${opt['dry-run'] ? 'Would remove' : 'Removed'} ${id}`) }
    if (!ids.length) say('Nothing to remove.')
  },
  note() { if (!args[0]) return fail('Give the id of a procedure and a text.'); const s = store(); if (s.procedures().find(p => p.id === args[0])?.source === 'team') return fail('Your team shares this one. Change the note in its file.'); s.setNote(args[0], args.slice(1).join(' ')) ? (s.note(args[1] ? 'Note written' : 'Note removed'), say(args[1] ? 'The agent gets this note with the procedure.' : 'The note is removed.')) : fail('No procedure has that id.') },
  lessons() { const { items } = lessons(store().runs().filter(r => opt.all || r.project === project)); say(items.map(i => '- ' + i.line).join('\n') || 'No dead end has come back yet.') },
  share() { const s = store(), p = s.procedures().find(p => p.id === args[0]); if (!p) return fail('No procedure has that id.'); const f = share(p); s.note('Procedure shared'); say(`Written to ${path.join(p.root, f)}\nRead it, then commit it. Your team gets it after "pacenote trust" in this repository.`) },
  trust() { const s = store(), { root, project } = projectOf(process.cwd()); trust(s, project, !opt.remove); sync(s, root, project); s.note(opt.remove ? 'Team memory no longer trusted' : 'Team memory trusted', project); say(opt.remove ? 'Shared procedures of this repository are no longer used.' : `Shared procedures of this repository are used now: ${s.procedures(project).filter(p => p.source === 'team').length}. This includes files that arrive later, so review ${FOLDER} like code.`) },
  backup() { if (!args[0]) return fail('Give a file name.'); store().backup(path.resolve(args[0])); store().note('Copy written'); say(`Copy written to ${args[0]}. It holds everything in the memory, so keep it private.`) },
  restore() { if (!args[0]) return fail('Give a file name.'); const kept = restore(path.resolve(args[0])); store().note('Copy put back'); say(`Done. The earlier memory is in ${kept}`) },
  retention() { const n = Number(args[0]); if (!args[0] || !Number.isInteger(n) || n < 0) return fail('Give a whole number of days, or 0 to keep everything.'); const s = store(); s.set('retention', n); s.note('Days to keep', n || 'no limit'); say(`${s.retention ? `Anything older than ${s.retention} days is removed.` : 'Nothing is removed by age.'} Removed now: ${s.expire()}`) },
  exclude() { const s = store(), now = s.exclude; if (!args[0]) return say([...now, ...s.policy.exclude.map(f => `${f}   (administrator)`)].join('\n') || 'No folder is excluded.'); const f = path.resolve(args[0]), next = now.filter(x => x !== f); if (!opt.remove) next.push(f); s.set('exclude', JSON.stringify(next)); s.note(opt.remove ? 'Folder allowed again' : 'Folder excluded'); say(`${opt.remove ? 'Allowed again' : 'Excluded'}: ${f}${opt.remove ? '' : '\nWhat was stored before stays. Remove it with "pacenote prune <id>".'}`) },
  audit() { const rows = store().audit(1000); say(rows.map(r => `${new Date(r.at).toISOString()}  ${r.action}${r.detail ? ': ' + r.detail : ''}`).join('\n') || 'No changes yet.') },
  wipe() { if (!opt.yes) return fail('This deletes the whole memory and cannot be undone. Run "pacenote wipe --yes" to do it.'); wipe(); say('The memory is deleted. Copies made with "pacenote backup" are not touched.') },
  async key() { const { accessKey } = await import('../src/server.js'); say(accessKey(store())) },
  dash: () => openDash(store()),
  async demo() {
    const { loadSample } = await import('../src/sample.js')
    process.env.PACENOTE_MODELS ||= path.join(home(), 'models')
    const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'pacenote-demo-')))
    loadSample(s, true)
    for (const p of s.procedures()) { const v = await embed(p.title); if (v) s.setVector(p.id, v) }
    await openDash(s, true)
  },
  async status() { const s = store(), here = projectOf(process.cwd()), team = teamState(s, here.root, here.project), ps = s.procedures(); say(`Memory:      ${{ on: 'learning and recalling', 'read-only': 'recall only', off: 'off' }[s.consent]}\nHooks:       ${hooksInstalled() ? 'installed' : 'not installed (pacenote hooks)'}\nMeaning:     ${await embed('test') ? 'ready' : 'no model (pacenote model)'}\nProcedures:  ${ps.length} in ${new Set(ps.map(p => p.project)).size} projects\nKept for:    ${s.retention ? s.retention + ' days' : 'no limit'}${s.policy.managed ? `\nRules:       set by your administrator in ${POLICY_FILE}` : ''}${s.policy.problem ? '\n' + s.policy.problem : ''}${team.files ? `\nTeam:        ${team.files} shared here, ${team.trusted ? 'trusted' : 'not used. Read them, then run "pacenote trust"'}` : ''}\nStored in:   ${s.dir}`); const log = path.join(home(), 'hook-errors.log'); if (fs.existsSync(log)) say(`Hook errors: see ${log}`) },
  async mcp() { const { serveMcp } = await import('../src/mcp.js'); await serveMcp(store()) },
}
let opened
function setConsent(v) { const s = store(); s.set('consent', v); s.note('Memory setting', v); if (s.consent !== v) throw new Error(s.policy.problem || `Your administrator allows “${s.policy.learning}” at most.`) }
const store = () => (opened ??= new Store())
const project = projectOf(process.cwd()).project
if (opt.version) say(createRequire(import.meta.url)('../package.json').version)
else if (!cmd || opt.help || !commands[cmd]) { say(HELP); if (cmd && !opt.help) process.exitCode = 1 } else try { await commands[cmd]() } catch (e) { fail(e.code === 'EADDRINUSE' ? 'That port is in use. Try --port 4848.' : e.message) }
