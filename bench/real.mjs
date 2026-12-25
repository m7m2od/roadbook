// Three bugs in a real project (Hono), with the task worded differently the second time, and with a wrong note as a third arm.
// usage: node bench/real.mjs <folder with Hono and its node_modules> [runs per arm] [model]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const source = path.resolve(process.argv[2]), N = Number(process.argv[3] || 12), model = process.argv[4] || 'claude-sonnet-5-6', AT_ONCE = 4
const BIN = fileURLToPath(new URL('../bin/pacenote.js', import.meta.url))
const FIRST = 'Fix three bugs: a search for several words joined with plus signs keeps the plus signs after the first one, a client that sends several ETags never gets a 304, and single quotes are not escaped in HTML templates. Prove it with the tests.'
const AGAIN = 'Customers report that a search query with many words still shows plus signs, that browsers which send a list of ETags always download the page again, and that an apostrophe is not escaped in HTML. Please find the causes in the source code, repair them and run the related tests.'
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pacenote-bench-'))), main = path.join(work, 'main')
fs.mkdirSync(main); fs.cpSync(source, main, { recursive: true, filter: f => !/^(node_modules|\.git|coverage|dist)(\/|$)/.test(path.relative(source, f)) })
const edit = (f, a, b) => { const p = path.join(main, f), s = fs.readFileSync(p, 'utf8'); assert(s.includes(a), `${f} has changed, choose another bug`); fs.writeFileSync(p, s.replace(a, b)) }
edit('src/utils/url.ts', "value.replace(/\\+/g, ' ')", "value.replace('+', ' ')")
edit('src/middleware/etag/index.ts', `match(/"[^"]*"/g)?.some((tag) => tag === expected) ?? false`, `match(/"[^"]*"/)?.[0] === expected`)
edit('src/utils/html.ts', `/[&<>'"]/`, `/[&<>"]/`)
const HIDDEN = `import { Hono } from './hono'
import { etag } from './middleware/etag'
import { html } from './helper/html'
import { expect, it } from 'vitest'
it('hidden', async () => {
  const app = new Hono(); app.use('/e', etag()); app.get('/e', c => c.text('x')); app.get('/q', c => c.text(c.req.query('q')!)); app.get('/h', c => c.html(html\`<p>\${"it's 'ok'"}</p>\`))
  expect(await (await app.request('/q?q=a+b+c+d')).text()).toBe('a b c d')
  expect(await (await app.request('/h')).text()).not.toContain("'")
  const tag = (await app.request('/e')).headers.get('etag')
  expect((await app.request('/e', { headers: { 'If-None-Match': '"a", "b", ' + tag } })).status).toBe(304)
})`
fs.rmSync(path.join(main, 'build/declaration-emit.test.ts')) // It fails on an unchanged copy, because it needs a full build.
const git = (...a) => execFileSync('git', a, { cwd: main, stdio: 'pipe' })
git('init', '-q', '-b', 'main'); git('add', '-A'); git('-c', 'user.name=bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Import')

const env = home => ({ ...process.env, PACENOTE_HOME: path.join(work, home) })
const cli = (home, ...a) => spawnSync(process.execPath, [BIN, ...a], { env: env(home), encoding: 'utf8' })
let count = 0, spent = 0
function run(arm, task, learn = false) {
  const dir = path.join(work, `run-${++count}`); git('worktree', 'add', '-q', '--detach', dir); fs.symlinkSync(path.join(source, 'node_modules'), path.join(dir, 'node_modules'))
  const hook = [{ hooks: [{ type: 'command', command: process.execPath, args: [BIN, 'hook'], timeout: 10 }] }]
  const settings = { hooks: { ...(arm !== 'without' && { UserPromptSubmit: hook }), ...(learn && { Stop: hook }) } }
  return new Promise(done => {
    const allow = ['npx vitest', 'npx vp', 'npm test', 'npm run', 'python3', 'node', 'ls', 'cat', 'find', 'grep', 'rg', 'sed -n', 'head', 'tail', 'cd', 'git diff', 'git status', 'git log'].map(c => `Bash(${c}:*)`)
    const p = spawn('claude', ['-p', '--model', model, '--setting-sources', '', '--settings', JSON.stringify(settings), '--strict-mcp-config', ...(learn ? [] : ['--no-session-persistence']), '--tools', 'Bash,Read,Edit,Write,Grep,Glob', '--allowedTools', 'Read', 'Edit', 'Write', 'Grep', 'Glob', ...allow, '--max-budget-usd', '1', '--output-format', 'stream-json', '--verbose'], { cwd: dir, env: env(arm === 'wrong' ? 'wrong' : 'memory'), stdio: ['pipe', 'pipe', 'inherit'] })
    const kill = setTimeout(() => p.kill(), 400000)
    let s = ''; p.stdout.on('data', d => (s += d)); p.stdin.end(task)
    p.on('close', () => {
      clearTimeout(kill)
      const ls = s.split('\n').flatMap(l => { try { return [JSON.parse(l)] } catch { return [] } }), r = ls.findLast(l => l.type === 'result') || {}, u = r.usage || {}
      fs.writeFileSync(path.join(dir, 'src/hidden.test.ts'), HIDDEN)
      const pass = spawnSync('npx', ['vitest', 'run', 'src/hidden.test.ts', '--coverage.enabled=false'], { cwd: dir }).status === 0; spent += r.total_cost_usd || 0
      done({ pass, turns: r.num_turns ?? null, calls: ls.filter(l => l.type === 'assistant').flatMap(l => l.message.content).filter(b => b.type === 'tool_use').length, cost: r.total_cost_usd ?? null, seconds: (r.duration_ms ?? 0) / 1000, tokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0) })
    })
  })
}
const clean = () => { fs.rmSync(work, { recursive: true }); const saved = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'); for (const d of fs.readdirSync(saved)) if (d.includes(path.basename(work).replace(/[^a-zA-Z0-9]/g, '-'))) fs.rmSync(path.join(saved, d), { recursive: true }) }

cli('memory', 'enable')
const seed = await run('memory', FIRST, true), learned = JSON.parse(cli('memory', 'list', '--all', '--json').stdout || '[]')[0]
if (!learned) { const db = new DatabaseSync(path.join(work, 'memory', 'pacenote.db')); console.error('The first run stored nothing.', seed); for (const r of db.prepare('SELECT * FROM runs').all()) console.error(r.outcome, r.refused, '\n' + JSON.parse(r.steps).map(s => `${s.seq} ${s.class} ok=${s.ok} hidden=${s.hidden} w=${s.writes} | ${s.target}`).join('\n')); db.close(); clean(); process.exit(1) }
cli('memory', 'disable'); fs.cpSync(path.join(work, 'memory'), path.join(work, 'wrong'), { recursive: true })
// Round 1 kept the right commands in this note, and they named the right tests. So only round 2 has a note that is wrong in full.
{ const db = new DatabaseSync(path.join(work, 'wrong', 'pacenote.db')); db.prepare('UPDATE procedures SET kept=?, avoid=?, writes=?, needs=?, verify=?').run('[]', '[]', '["src/jsx/dom/render.ts","src/router/trie-router/node.ts"]', '["src/jsx/base.ts","src/compose.ts"]', 'npx vitest run src/router'); db.close() }
const probe = home => spawnSync(process.execPath, [BIN, 'hook'], { env: env(home), encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'probe', prompt: AGAIN, cwd: main }) }).stdout
console.log('Learned from one run:', seed, '\n' + cli('memory', 'show', learned.id).stdout, '\nHanded over for the new wording:', probe('memory').includes('pacenote-memory'), '\nThe wrong note:', probe('wrong'))
if (!probe('memory').includes('pacenote-memory') || !probe('wrong').includes('trie-router')) { clean(); process.exit(1) }
if (!N) { clean(); process.exit(0) }

const names = ['without', 'with', 'wrong'], queue = Array.from({ length: N * 3 }, (_, i) => names[i % 3]), arms = { without: [], with: [], wrong: [] }
await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (queue.length && spent < 12) { const a = queue.shift(); arms[a].push(await run(a, AGAIN)) } }))
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length
let sd = 11; const rnd = () => (sd = (sd * 48271) % 2147483647) / 2147483647
/** Chance of a difference this large if the note did nothing: shuffle the labels 10,000 times. */
const pValue = (a, b) => { const all = [...a, ...b], real = Math.abs(mean(a) - mean(b)); let n = 0; for (let k = 0; k < 1e4; k++) { for (let i = all.length - 1; i; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]] } if (Math.abs(mean(all.slice(0, a.length)) - mean(all.slice(a.length))) >= real - 1e-9) n++ } return (n + 1) / 10001 }
const result = { date: new Date().toISOString().slice(0, 10), project: 'Hono ' + JSON.parse(fs.readFileSync(path.join(source, 'package.json'))).version, model, runs: N, spent, noReport: Object.fromEntries(names.map(n => [n, arms[n].filter(r => r.turns === null).length])), passed: Object.fromEntries(names.map(n => [n, arms[n].filter(r => r.pass).length])) }
for (const k of ['turns', 'calls', 'tokens', 'cost', 'seconds']) { const v = n => arms[n].map(r => r[k]).filter(Number.isFinite); result[k] = Object.fromEntries(names.map(n => [n, +mean(v(n)).toFixed(3)])); for (const n of ['with', 'wrong']) Object.assign(result[k], { [n + 'Change']: +(mean(v(n)) / mean(v('without')) - 1).toFixed(3), [n + 'Chance']: +pValue(v('without'), v(n)).toFixed(4) }) }
fs.writeFileSync(path.join(import.meta.dirname, 'results', `real-${model}.json`), JSON.stringify({ ...result, arms }, null, 1)); console.log(JSON.stringify(result, null, 1)); clean()
