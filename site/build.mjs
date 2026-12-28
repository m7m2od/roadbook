// Builds the landing page into dist/. It is static, so any web host can serve it.
// The demo data comes from the real matcher, and the install command points to the package next to the page.
// SITE_URL=https://example.com npm run site   also fills in the address, for the install command and link previews.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { embed } from '../src/embed.js'
import { renderHazard } from '../src/hazard.js'
import { commonFiles, render, renderChain, tokens } from '../src/recall.js'
import { lessons } from '../src/lessons.js'
import { loadSample, sampleDrift } from '../src/sample.js'
import { plan, recall, recover } from '../src/service.js'
import { home, Store } from '../src/store.js'
import { toFile } from '../src/team.js'

const root = fileURLToPath(new URL('..', import.meta.url)), out = path.join(root, 'dist'), read = f => JSON.parse(fs.readFileSync(path.join(root, 'bench/results', f), 'utf8'))
const site = (process.env.SITE_URL || '').replace(/\/$/, ''), esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
function buildEdges(procs) {
  const res = []
  for (const project of new Set(procs.map(p => p.project))) {
    const here = procs.filter(p => p.project === project), common = commonFiles(here)
    for (const a of here) for (const b of here) if (a.id !== b.id) {
      const files = b.needs.filter(f => a.makes.includes(f) && !common.has(f))
      if (files.length) res.push({ from: a.id, to: b.id, files })
    }
  }
  return res
}
process.env.ROADBOOK_MODELS ||= path.join(home(), 'models')
if (!await embed('test')) throw new Error('The model is missing. Run "roadbook model" first, so that the demo shows what users will get.')

fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(path.join(out, 'fonts'), { recursive: true })
for (const f of ['site.css', 'site.js', 'land.js', 'savings.jpg', 'share.jpg']) fs.copyFileSync(path.join(root, 'site', f), path.join(out, f))
fs.copyFileSync(path.join(root, 'web/map.js'), path.join(out, 'map.js')); fs.cpSync(path.join(root, 'web/fonts'), path.join(out, 'fonts'), { recursive: true })
const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', out], { cwd: root, encoding: 'utf8' })); fs.renameSync(path.join(out, filename), path.join(out, 'roadbook.tgz'))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roadbook-site-')), store = new Store(tmp); loadSample(store, true)
for (const p of store.procedures()) store.setVector(p.id, await embed(p.title))
const procs = store.procedures(), shop = procs.find(p => p.title.startsWith('Add the refund model')), examples = []
for (const task of ['The auth session test is failing again', 'Show the discount in the basket total', 'Fix the failing payment test']) {
  const r = await recall(store, task, { all: true, meaning: 'always' })
  examples.push({ task, ids: r.use ? [r.use.proc.id] : [], near: r.hits.slice(0, 6).map(h => [h.proc.id]), reason: r.use?.reason || '', tokens: r.use ? tokens(render(r.use.proc)) : 0, text: r.use ? render(r.use.proc) : '' })
}
const big = 'Add the POST refunds endpoint with validation and then cover the refunds endpoint with tests', c = await plan(store, big, shop.project, shop.root)
examples.splice(2, 0, { task: 'Add the refunds endpoint, then cover it with tests', ids: c.steps.map(s => s.proc.id), near: [], reason: `${c.steps.filter(s => s.bridge).length} of them were added, because a later one needs their files.`, text: renderChain(c) })

const hzHit = recover(store, 'Problem binding to port 80', { command: 'certbot renew' })
if (!hzHit?.hazard) throw new Error('The sample hazards changed. The hazard example did not match.')
const hzProc = procs.find(p => p.sourceRun === hzHit.hazard.sourceRun) || procs.find(p => p.title.startsWith('Rotate the TLS certificate'))
examples.splice(3, 0, {
  kind: 'hazard',
  task: 'Error: certbot renew — Problem binding to port 80',
  ids: hzProc ? [hzProc.id] : [],
  near: [],
  reason: 'Matched an earlier error and the fix that cleared it.',
  tokens: tokens(hzHit.text),
  text: hzHit.text,
})

sampleDrift(procs)
const rawHazards = store.hazards(), hzRuns = new Set(rawHazards.map(h => h.sourceRun).filter(Boolean))
const edges = buildEdges(procs)
const hazards = rawHazards.map(({ id, project, errorCode, errorSig, failedCmd, fixSteps, verify, proof, seen }) => ({
  id, project, errorCode, errorSig, failedCmd, fixSteps, verify, proof, seen, text: renderHazard({ id, errorSig, fixSteps, verify }),
}))
fs.writeFileSync(path.join(out, 'demo.json'), JSON.stringify({
  examples,
  edges,
  hazards,
  procedures: procs.map(({ id, title, project, writes, needs, recalled, passes, proven, retired, missing, mark, drift, avoid, sourceRun }) => ({
    id, title, project, writes, needs, recalled, passes, proven, retired, missing, mark, drift, avoid, hasHazard: hzRuns.has(sourceRun),
  })),
}))

const VERB = { read: 'Read', write: 'Changed', check: 'Checked', execute: 'Ran', search: 'Searched' }, first = procs.find(p => p.title === 'Fix the failing auth session test' && p.passes), run = store.runs().find(r => r.id === first.sourceRun), end = run.steps.findLast(s => s.kept).seq
if (run.steps.length !== 14 || first.kept.length !== 7) throw new Error('The sample run changed. Correct the title "Fourteen calls. Seven mattered."')
const trail = run.steps.map(s => `<li class="${s.kept ? 'kept' : 'cut'}${s.seq === end ? ' end' : ''}"><b>${s.seq === end ? 'Proved by' : VERB[s.class]}</b><code>${esc(s.target)}</code>${s.why ? `<p>${esc(s.why)}</p>` : ''}</li>`).join('\n')

const moved = procs.find(p => p.title === 'Keep the cart after sign in'), given = procs.find(p => p.title === 'Create the refunds database migration'); if (!moved?.drift || !given?.avoid.length) throw new Error('The sample data changed. The warning example needs another procedure.')
const warn = esc(render({ ...given, drift: moved.drift.map(d => ({ ...d, file: given.writes[0] })) })).replace(/^(Failed in|Changed since|Note from).*$/gm, '<mark>$&</mark>')
const hazard = esc(hzHit.text).replace(/^(What fixed it|Proved by):.*$/gm, '<mark>$&</mark>')
const { items } = lessons(store.runs()), picked = ['fails', 'search'].flatMap(k => items.filter(i => i.kind === k).slice(0, 3)), { created, ...file } = toFile(given)

const r = read('retrieval.json'), row = (t, a, b, d) => `<tr><td>${t}</td><td class="n">${a}</td><td class="n">${b}</td><td>${d}</td></tr>`
const agents = [['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-haiku-5-5', 'Haiku 5.5']].flatMap(([id, name]) => ['first/', ''].map((dir, i) => { const { turns: t } = read(`${dir}agent-${id}.json`), pc = Math.abs(Math.round(t.change * 100)); return row(`Turns to fix three bugs, ${name}, round ${i + 1}`, t.without.toFixed(1), t.with.toFixed(1), `${pc}% ${t.change < 0 ? 'fewer' : 'more'}${t.p < 0.01 ? '' : ', could be chance'}`) }))
const real = ['first/', ''].map((dir, i) => { const { cost: c } = read(`${dir}real-claude-sonnet-5-6.json`); return row(`Cost to fix three bugs in Hono, Sonnet 5.6, round ${i + 1}`, '$' + c.without.toFixed(3), '$' + c.with.toFixed(3), `${Math.abs(Math.round(c.withChange * 100))}% ${c.withChange < 0 ? 'less' : 'more'}${c.withChance < 0.01 ? '' : ', could be chance'}`) })
const results = [row('Finding the right earlier run, 1 is perfect', r.map['Baseline: task, state and action text'].toFixed(3), r.map.Roadbook.toFixed(3), `Better on ${r.better} of ${r.queries}, worse on ${r.worse}`), ...agents, ...real].join('\n')

const fill = { og: site ? `<meta property="og:url" content="${esc(site)}/"><meta property="og:image" content="${esc(site)}/share.jpg"><meta name="twitter:card" content="summary_large_image"><link rel="canonical" href="${esc(site)}/">` : '', trail, warn, hazard, lessons: esc(['# CLAUDE.md', '', ...picked.map(i => '- ' + i.line)].join('\n')), file: esc(`$ roadbook share ${given.id}\n\n${path.posix.join('.roadbook', 'shared', given.id)}.json\n${JSON.stringify(file, null, 2).replace(/\{\n\s+("class".*)\n\s+("target".*)\n\s+\}/g, '{ $1 $2 }').replace(/\[\n\s+("[^"]*")\n\s+\]/g, '[$1]')}`), note: esc(render(first)), tokens: tokens(render(first)), results, long: read('longmemeval.json').everyQuestion.any5, longAll: read('longmemeval.json').answerable.all5, package: `${esc(site)}/roadbook.tgz` }
const html = fs.readFileSync(path.join(root, 'site/index.html'), 'utf8').replace(/<!--(\w+)-->/g, (all, k) => { if (!(k in fill)) throw new Error('Nothing to put in ' + all); return fill[k] })
fs.writeFileSync(path.join(out, 'index.html'), html)
store.close(); fs.rmSync(tmp, { recursive: true })
console.log(`Built ${out}\n${examples.map(e => `  ${e.task}: ${e.ids.length || 'nothing'}  ${e.reason}`).join('\n')}`)
