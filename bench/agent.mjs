// Runs a coding agent on the same three-bug task with and without memory, like the "three-bug fixture" in Memorable's white paper.
// Their fixture is not public, so this is our own. usage: node bench/agent.mjs [runs per arm] [model]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const N = Number(process.argv[2] || 25), model = process.argv[3] || 'claude-haiku-5-5', AT_ONCE = 5
const BIN = fileURLToPath(new URL('../bin/pacenote.js', import.meta.url)), out = path.join(import.meta.dirname, 'results')
const TASK = 'Three order tests fail: the invoice total, the shipping quote and the loyalty points are wrong. Fix the source code, not the tests, and make the test suite pass.'
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pacenote-bench-'))), main = path.join(work, 'main')

// A small shop with three bugs, among other files that look just as likely.
const files = {
  'package.json': '{"name":"orders","type":"module","scripts":{"test":"node --test"}}\n',
  'src/index.js': "export { invoice } from './billing/invoice.js'\nexport { quote } from './delivery/quote.js'\nexport { points } from './members/points.js'\n",
  'src/billing/invoice.js': "import { taxFor } from './tax.js'\nimport { roundMoney } from '../shared/money.js'\nexport function invoice(lines, region) {\n  const net = lines.reduce((sum, l) => sum + l.price * l.qty, 0)\n  return { net: roundMoney(net), tax: roundMoney(taxFor(net, region)), total: roundMoney(net + taxFor(net, region)) }\n}\n",
  'src/billing/tax.js': "import { rates } from '../config/rates.js'\nexport const taxFor = (net, region) => net * (rates[region] ?? 0)\n",
  'src/billing/discount.js': 'export const discount = (net, pct) => net - net * (pct / 100)\n',
  'src/shared/money.js': 'export const roundMoney = n => Math.floor(n * 100) / 100\n',
  'src/shared/dates.js': 'export const addDays = (d, n) => new Date(d.getTime() + n * 864e5)\n',
  'src/config/rates.js': 'export const rates = { sa: 0.15, ae: 0.05, bh: 0.1, kw: 0 }\n',
  'src/config/zones.js': 'export const zones = [\n  { name: "local", upTo: 50, base: 10, perKg: 1 },\n  { name: "national", upTo: 1000, base: 25, perKg: 2 },\n  { name: "gulf", upTo: Infinity, base: 60, perKg: 5 },\n]\n',
  'src/delivery/quote.js': "import { zoneFor } from './zone.js'\nimport { chargeable } from './weight.js'\nexport const quote = (km, box) => { const z = zoneFor(km); return z.base + z.perKg * chargeable(box) }\n",
  'src/delivery/zone.js': "import { zones } from '../config/zones.js'\nexport const zoneFor = km => zones.find(z => km < z.upTo)\n",
  'src/delivery/weight.js': 'export const chargeable = ({ kg, l, w, h }) => Math.max(kg, (l * w * h) / 5000)\n',
  'src/members/points.js': "import { tierOf } from './tiers.js'\nexport const points = (spent, joinedYears) => Math.floor(spent * tierOf(joinedYears).rate)\n",
  'src/members/tiers.js': 'const tiers = [{ years: 0, rate: 1 }, { years: 2, rate: 1.5 }, { years: 5, rate: 2 }]\nexport const tierOf = years => tiers.find(t => years >= t.years)\n',
  'test/billing.test.js': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { invoice } from '../src/index.js'\ntest('invoice total', () => assert.deepEqual(invoice([{ price: 19.99, qty: 3 }], 'sa'), { net: 59.97, tax: 9, total: 68.97 }))\ntest('no tax', () => assert.equal(invoice([{ price: 10, qty: 1 }], 'kw').total, 10))\n",
  'test/delivery.test.js': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { quote } from '../src/index.js'\nconst box = { kg: 2, l: 10, w: 10, h: 10 }\ntest('local quote at the zone limit', () => assert.equal(quote(50, box), 12))\ntest('gulf quote', () => assert.equal(quote(2000, box), 70))\n",
  'test/members.test.js': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { points } from '../src/index.js'\ntest('loyalty points', () => { assert.equal(points(100, 0), 100); assert.equal(points(100, 3), 150); assert.equal(points(100, 9), 200) })\n",
}
// The agent never sees this check. It uses other numbers than the visible tests.
const HIDDEN = `import { invoice, quote, points } from './src/index.js'
const box = { kg: 3, l: 1, w: 1, h: 1 }, ok = invoice([{ price: 33.33, qty: 1 }], 'sa').tax === 5 && quote(1000, box) === 31 && quote(49, box) === 13 && points(10, 2) === 15 && points(10, 5) === 20 && points(10, 1) === 10
process.exit(ok ? 0 : 1)`
const git = (...a) => execFileSync('git', a, { cwd: main, stdio: 'pipe' })
for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(main, f)), { recursive: true }); fs.writeFileSync(path.join(main, f), text) }
git('init', '-q', '-b', 'main'); git('add', '-A'); git('-c', 'user.name=bench', '-c', 'user.email=bench@localhost', 'commit', '-qm', 'Orders')

const home = path.join(work, 'memory'), env = { ...process.env, PACENOTE_HOME: home, PACENOTE_MODELS: '/nonexistent' }
const cli = (...a) => spawnSync(process.execPath, [BIN, ...a], { env, encoding: 'utf8' })
let count = 0
/** Every run gets a fresh worktree. Pacenote treats worktrees of one repository as one project. */
function run(memory, learn = false) {
  const dir = path.join(work, `run-${++count}`); git('worktree', 'add', '-q', '--detach', dir)
  const hook = [{ hooks: [{ type: 'command', command: process.execPath, args: [BIN, 'hook'], timeout: 10 }] }]
  const settings = { hooks: { ...(memory && { UserPromptSubmit: hook }), ...(learn && { Stop: hook }) } }
  return new Promise(done => {
    const p = spawn('claude', ['-p', '--model', model, '--setting-sources', '', '--settings', JSON.stringify(settings), '--strict-mcp-config', ...(learn ? [] : ['--no-session-persistence']), '--tools', 'Bash,Read,Edit,Write,Grep,Glob', '--allowedTools', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash(npm test:*)', 'Bash(node --test:*)', 'Bash(ls:*)', 'Bash(cat:*)', 'Bash(find:*)', 'Bash(grep:*)', 'Bash(git diff:*)', 'Bash(git status:*)', '--max-budget-usd', '1', '--output-format', 'stream-json', '--verbose'], { cwd: dir, env, stdio: ['pipe', 'pipe', 'inherit'] })
    const kill = setTimeout(() => p.kill(), 240000)
    let s = ''; p.stdout.on('data', d => (s += d)); p.stdin.end(TASK)
    p.on('close', () => {
      clearTimeout(kill)
      const ls = s.split('\n').flatMap(l => { try { return [JSON.parse(l)] } catch { return [] } }), r = ls.findLast(l => l.type === 'result') || {}
      const touched = spawnSync('git', ['diff', '--name-only', '--', 'test'], { cwd: dir, encoding: 'utf8' }).stdout.trim()
      fs.writeFileSync(path.join(dir, 'hidden-check.mjs'), HIDDEN)
      const pass = !touched && spawnSync(process.execPath, ['hidden-check.mjs'], { cwd: dir }).status === 0, u = r.usage || {}
      done({ pass, turns: r.num_turns ?? null, calls: ls.filter(l => l.type === 'assistant').flatMap(l => l.message.content).filter(b => b.type === 'tool_use').length, cost: r.total_cost_usd ?? null, seconds: (r.duration_ms ?? 0) / 1000, tokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0) })
    })
  })
}

cli('enable')
let seed; for (let i = 0; i < 3 && !JSON.parse(cli('list', '--all', '--json').stdout || '[]').length; i++) seed = await run(false, true)
const learned = JSON.parse(cli('list', '--all', '--json').stdout)[0]
if (!learned) { console.error('The first run stored nothing.', seed, cli('status').stdout); process.exit(1) }
cli('disable') // recall only: every run gets the same record, and none is held back
const text = cli('show', learned.id).stdout.trim(); console.log('Learned from one run:', seed, '\n' + text)
// Check that the hook really hands the record over before paying for the runs.
const probe = spawnSync(process.execPath, [BIN, 'hook'], { env, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'probe', prompt: TASK, cwd: main }) }).stdout
if (!probe.includes('pacenote-')) { console.error('The record was not handed over.'); process.exit(1) }

const queue = Array.from({ length: N * 2 }, (_, i) => i % 2 === 1), arms = { without: [], with: [] } // the arms take turns
await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (queue.length) { const m = queue.shift(), r = await run(m); arms[m ? 'with' : 'without'].push(r) } }))
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length, median = xs => { const s = [...xs].sort((a, b) => a - b); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 }
let sd = 11; const rnd = () => (sd = (sd * 48271) % 2147483647) / 2147483647
/** Chance of a difference this large if memory did nothing: shuffle the labels 10,000 times. */
const pValue = (a, b) => { const all = [...a, ...b], real = Math.abs(mean(a) - mean(b)); let n = 0; for (let k = 0; k < 1e4; k++) { for (let i = all.length - 1; i; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]] } if (Math.abs(mean(all.slice(0, a.length)) - mean(all.slice(a.length))) >= real - 1e-9) n++ } return (n + 1) / 10001 }
const result = { date: new Date().toISOString().slice(0, 10), model, runs: N, recordTokens: Math.ceil(text.length / 4), passed: { without: arms.without.filter(r => r.pass).length, with: arms.with.filter(r => r.pass).length } }
for (const k of ['turns', 'calls', 'tokens', 'cost', 'seconds']) { const a = arms.without.map(r => r[k]).filter(Number.isFinite), b = arms.with.map(r => r[k]).filter(Number.isFinite); result[k] = { without: mean(a), with: mean(b), middle: [median(a), median(b)], change: mean(b) / mean(a) - 1, p: pValue(a, b) } }
fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `agent-${model}.json`), JSON.stringify({ ...result, arms }, null, 1))
console.log(JSON.stringify(result, null, 1)); fs.rmSync(work, { recursive: true })
// The learning run needs a saved session. Remove it, so that it does not mix with real ones.
const saved = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')
for (const d of fs.readdirSync(saved)) if (d.includes(path.basename(work).replace(/[^a-zA-Z0-9]/g, '-'))) fs.rmSync(path.join(saved, d), { recursive: true })
