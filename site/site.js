import { createLand } from './land.js'
import { createMap } from './map.js'
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)], clamp = v => Math.min(1, Math.max(0, v))
const get = $('#get'); if (get.textContent.includes('/roadbook.tgz') && !/https?:/.test(get.textContent)) get.textContent = `npm install -g ${new URL('roadbook.tgz', location.href).href}`

// The journey: scrolling moves through the calls of one run, then the dead ends go dark and the road lights up.
const journey = $('.journey'), items = $$('.calls li'), N = items.length
let land = null; try { land = createLand($('#land'), items.map(li => !li.classList.contains('cut'))) } catch (e) { console.warn(e) }
document.body.classList.toggle('flat', !land)
const part = (p, a, b) => clamp((p - a) / (b - a))
function travel() {
  const r = journey.getBoundingClientRect(), p = clamp(-r.top / (r.height - innerHeight)), run = part(p, 0.1, 0.68), now = run * N, keep = part(p, 0.7, 0.86), call = Math.min(N - 1, Math.floor(now))
  // It opens on the known road. The first scroll makes it go out: the agent forgets.
  const known = p < 0.095
  land?.set({ now: known ? N * (1 - part(p, 0.015, 0.09)) : now, at: now, lit: known ? 1 : keep, dim: known ? 0 : 1 - part(p, 0.69, 0.78) * 0.93, high: 1 - part(p, 0.02, 0.17), wide: part(p, 0.68, 0.83) })
  journey.dataset.at = p < 0.085 ? 'open' : p < 0.7 ? 'run' : p < 0.86 ? 'keep' : 'after'
  items.forEach((li, i) => { li.classList.toggle('past', i < call || p >= 0.7); li.classList.toggle('now', i === call && p < 0.7) })
}
if (land) { addEventListener('scroll', travel, { passive: true }); addEventListener('resize', travel); travel() }

// The product's map
const canvas = $('#map'), tasks = $('.tasks'), answer = $('.answer'), make = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text, className: cls || '' })
const map = createMap(canvas, { calm: true }), pad = () => map.padding(innerWidth > 960 ? { l: 0, r: 430, t: 10, b: 10 } : { l: 0, r: 0, t: 0, b: 0 })
pad(); addEventListener('resize', pad)
try {
  const demo = await (await fetch('demo.json')).json(); map.data(demo.procedures, demo.edges)
  const show = i => {
    const x = demo.examples[i]; [...tasks.children].forEach((b, j) => b.setAttribute('aria-pressed', String(j === i))); map.route(x.ids, x.near)
    if (x.kind === 'hazard' && x.ids[0]) map.pulse(x.ids[0], 'hazard')
    const head = x.kind === 'hazard' ? `Earlier fix in ${x.tokens} tokens` : x.ids.length > 1 ? `A plan of ${x.ids.length} procedures` : x.ids.length ? `Handed over in ${x.tokens} tokens` : 'Silence'
    const note = x.kind === 'hazard' ? (x.reason || 'Matched an earlier error and the fix that cleared it.') : x.ids.length ? x.reason : 'No stored way is close enough, so your agent gets nothing and works as normal.'
    answer.replaceChildren(make('h3', head), make('p', note), ...(x.text ? [make('pre', x.text, x.kind === 'hazard' ? 'hazard' : '')] : []))
  }
  tasks.append(...demo.examples.map((x, i) => { const b = make('button', x.task); b.type = 'button'; b.addEventListener('click', () => show(i)); return b }))
  new IntersectionObserver(([e], o) => { if (e.isIntersecting) { o.disconnect(); if (!tasks.querySelector('[aria-pressed=true]')) show(0) } }, { threshold: 0.4 }).observe(canvas)
} catch { $('.ask').hidden = true }

for (const b of $$('.copy button')) b.addEventListener('click', async () => { try { await navigator.clipboard.writeText(b.previousElementSibling.textContent); b.textContent = 'Copied' } catch { b.textContent = 'Select it' } setTimeout(() => (b.textContent = 'Copy'), 1600) })
