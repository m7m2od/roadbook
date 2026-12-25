import { createMap } from './map.js'
const $ = s => document.querySelector(s), canvas = $('.hero canvas'), tasks = $('.tasks'), answer = $('.answer')
const get = $('#get'); if (get.textContent.includes('/sikka.tgz') && !/https?:/.test(get.textContent)) get.textContent = `npm install -g ${new URL('sikka.tgz', location.href).href}`

const map = createMap(canvas, { calm: true })
const pad = () => { const w = canvas.clientWidth, wide = innerWidth > 960; map.padding(wide ? { l: Math.max(500, w * 0.4), r: 20, t: 70, b: 150 } : { l: 0, r: 0, t: 0, b: 0 }) }
pad(); addEventListener('resize', pad)
try {
  const demo = await (await fetch('demo.json')).json()
  map.data(demo.procedures)
  const strong = t => Object.assign(document.createElement('strong'), { textContent: t })
  const show = i => {
    const x = demo.examples[i]; [...tasks.children].forEach((b, j) => b.setAttribute('aria-pressed', String(j === i))); map.route(x.ids, x.near)
    answer.replaceChildren(...(x.ids.length > 1 ? [strong(`A plan of ${x.ids.length} procedures. `), x.reason] : x.ids.length ? [strong(`Handed over in ${x.tokens} tokens. `), x.reason] : [strong('Silence. '), 'No stored way is close enough, so the agent gets nothing.']))
  }
  tasks.append(...demo.examples.map((x, i) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = x.task; b.addEventListener('click', () => show(i)); return b }))
  setTimeout(() => { if (!tasks.querySelector('[aria-pressed=true]')) show(0) }, 1500)
} catch { $('.try').hidden = true }

for (const b of document.querySelectorAll('[data-cut]')) b.addEventListener('click', () => { document.querySelectorAll('[data-cut]').forEach(o => o.setAttribute('aria-pressed', String(o === b))); $('.trail').classList.toggle('short', b.dataset.cut === 'hide') })
for (const b of document.querySelectorAll('.copy button')) b.addEventListener('click', async () => { try { await navigator.clipboard.writeText(b.previousElementSibling.textContent); b.textContent = 'Copied' } catch { b.textContent = 'Select it' } setTimeout(() => (b.textContent = 'Copy'), 1600) })
