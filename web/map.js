// Two pictures of the memory: which tasks meet at the same files, and the steps of each task as a road.
export function mapTools(h, count) {
  const NS = 'http://www.w3.org/2000/svg'
  const link = (p, cls, ...kids) => { const a = document.createElementNS(NS, 'a'); a.setAttribute('href', `#/procedures/${encodeURIComponent(p.id)}`); a.setAttribute('aria-label', p.title); a.setAttribute('class', cls); a.append(...kids.flat().filter(Boolean)); return a }
  const short = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t)
  const last = f => f.split('/').slice(-2).join('/')

  /** Drag to move, buttons or Ctrl + wheel to zoom. Hovering or focusing a node fades what it does not touch. */
  function frame(svg, w, ht, tip) {
    let v = [0, 0, w, ht], from = null
    const set = () => svg.setAttribute('viewBox', v.join(' ')), zoom = f => { const nw = Math.min(w * 1.5, Math.max(w / 6, v[2] * f)), k = nw / v[2]; v = [v[0] + (v[2] - nw) / 2, v[1] + (v[3] - v[3] * k) / 2, nw, v[3] * k]; set() }
    svg.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(e.deltaY > 0 ? 1.12 : 0.89) } }, { passive: false })
    svg.addEventListener('pointerdown', e => { from = [e.clientX, e.clientY, v[0], v[1], false] })
    svg.addEventListener('pointermove', e => { if (!from) return; const k = v[2] / svg.clientWidth, dx = e.clientX - from[0], dy = e.clientY - from[1]; if (Math.abs(dx) + Math.abs(dy) > 5) { from[4] = true; v[0] = from[2] - dx * k; v[1] = from[3] - dy * k; set() } })
    svg.addEventListener('click', e => { if (svg.dragged) e.preventDefault() }, true)
    addEventListener('pointerup', () => { svg.dragged = !!from?.[4]; from = null })
    set()
    return h('div', { class: 'mapbox' }, svg, tip, h('div', { class: 'zoom' }, h('button', { 'aria-label': 'Zoom in', onclick: () => zoom(0.8) }, '+'), h('button', { 'aria-label': 'Zoom out', onclick: () => zoom(1.25) }, '−'), h('button', { onclick: () => { v = [0, 0, w, ht]; set() } }, 'Reset')))
  }
  const tipFor = () => { const el = h('div', { class: 'tip', role: 'status' }); el.hidden = true; return el }
  function hover(node, tip, lines, on, off) {
    const show = () => { tip.replaceChildren(h('strong', {}, lines[0]), h('div', {}, lines[1])); tip.hidden = false; on?.() }, hide = () => { tip.hidden = true; off?.() }
    for (const [a, b] of [['pointerenter', 'pointerleave'], ['focusin', 'focusout']]) { node.addEventListener(a, show); node.addEventListener(b, hide) }
  }

  function network(procs, chosen) {
    const uses = new Map()
    for (const p of procs) for (const f of new Set([...p.writes, ...p.needs, p.verify])) if (f) uses.set(f, [...(uses.get(f) || []), p.id])
    const shared = [...uses].filter(([, ids]) => ids.length > 1).sort((a, b) => b[1].length - a[1].length).slice(0, 60)
    const W = 720, H = 560, nodes = [...procs.map(p => ({ id: p.id, p })), ...shared.map(([f, ids]) => ({ id: 'f:' + f, f, ids }))], at = new Map(nodes.map(n => [n.id, n]))
    const links = shared.flatMap(([f, ids]) => ids.map(id => [at.get(id), at.get('f:' + f)]))
    nodes.forEach((n, i) => { const r = 24 * Math.sqrt(i + 1), a = i * 2.4; n.x = W / 2 + r * Math.cos(a); n.y = H / 2 + r * Math.sin(a) })
    const spread = Math.min(5200, 70000 / nodes.length), reach = nodes.length < 30 ? 105 : 60 // fewer nodes may use more room
    for (let step = 0; step < 220; step++) {
      const cool = 1 - step / 220
      for (const n of nodes) { n.dx = (W / 2 - n.x) * 0.008; n.dy = (H / 2 - n.y) * 0.011 }
      for (let i = 0; i < nodes.length; i++) for (let j = 0; j < i; j++) { const a = nodes[i], b = nodes[j], x = a.x - b.x || 0.1, y = a.y - b.y || 0.1, d = x * x + y * y, k = Math.min(3, spread / d) / Math.sqrt(d) * 4; a.dx += x * k; a.dy += y * k; b.dx -= x * k; b.dy -= y * k }
      for (const [a, b] of links) { const x = b.x - a.x, y = b.y - a.y, d = Math.hypot(x, y) || 1, k = (d - reach) / d * 0.06; a.dx += x * k; a.dy += y * k; b.dx -= x * k; b.dy -= y * k }
      for (const n of nodes) { n.x = Math.min(W - 24, Math.max(24, n.x + n.dx * cool)); n.y = Math.min(H - 24, Math.max(24, n.y + n.dy * cool)) }
    }
    const tip = tipFor(), svg = h('svg', { class: 'net', role: 'group', 'aria-label': 'Network of tasks and what they share' }), els = new Map()
    const roads = links.map(([a, b]) => { const el = h('path', { d: `M${a.x} ${a.y}L${b.x} ${b.y}` }); svg.append(el); return [a.id, b.id, el] })
    for (const n of nodes) {
      const s = n.p ? 9 + Math.min(9, n.p.kept.length) : 6 + Math.min(12, n.ids.length * 1.6)
      const el = n.p ? link(n.p, `task ${n.p.proven && !n.p.retired && !n.p.missing.length ? '' : 'off'} ${n.id === chosen ? 'chosen' : ''}`, h('rect', { x: n.x - s, y: n.y - s, width: 2 * s, height: 2 * s, rx: 5 })) : h('g', { class: 'item' }, h('path', { d: `M${n.x} ${n.y - s}L${n.x + s} ${n.y}L${n.x} ${n.y + s}L${n.x - s} ${n.y}Z` }))
      els.set(n.id, el); svg.append(el)
      const near = new Set([n.id, ...links.filter(l => l.includes(n)).flat().map(m => m.id)])
      hover(el, tip, n.p ? [n.p.title, count(n.p.kept.length, 'step')] : [n.f, `Used by ${count(n.ids.length, 'procedure')}`],
        () => { els.forEach((e, id) => e.classList.toggle('faded', !near.has(id))); roads.forEach(([a, b, e]) => { e.classList.toggle('faded', a !== n.id && b !== n.id); e.classList.toggle('lit', a === n.id || b === n.id) }) },
        () => { els.forEach(e => e.classList.remove('faded')); roads.forEach(r => r[2].classList.remove('faded', 'lit')) })
    }
    // Name the busiest items, on top of everything, and skip a name that would cover another one.
    const placed = []
    for (const n of nodes.filter(n => n.f && n.ids.length > 2)) {
      const t = short(last(n.f), 24), w = t.length * 7.9, x = n.x + w + 24 > W ? n.x - w - 16 : n.x + 16, y = n.y + 4
      const hits = (ax, ay, aw, ah) => x < ax + aw && x + w > ax && y - 11 < ay + ah && y + 3 > ay
      if (placed.length > 11 || placed.some(b => hits(...b)) || nodes.some(m => m !== n && hits(m.x - 14, m.y - 14, 28, 28))) continue
      placed.push([x, y - 11, w, 14]); svg.append(h('text', { x, y }, t))
    }
    return [frame(svg, W, H, tip), h('p', { class: 'key small' }, h('i', { class: 'k1' }), 'Task ', h('i', { class: 'k2' }), 'File or command that tasks share. Larger means more steps, or more tasks.')]
  }

  function roads(procs, route) {
    const key = s => s.class + '|' + s.target, uses = new Map()
    for (const p of procs) for (const k of new Set(p.kept.map(key))) uses.set(k, (uses.get(k) || 0) + 1)
    const onRoute = route.map(id => procs.find(p => p.id === id)).filter(Boolean)
    const meets = p => p.kept.filter(s => uses.get(key(s)) > 1).length
    const shown = [...onRoute, ...procs.filter(p => !onRoute.includes(p)).sort((a, b) => meets(b) - meets(a))].slice(0, Math.max(7, onRoute.length))
    const MAX = 12, W = 900, GAP = 82, H = shown.length * GAP + 20, tip = tipFor(), svg = h('svg', { class: 'roads', role: 'group', 'aria-label': 'Steps of each task' })
    const lanes = shown.map((p, row) => { const steps = p.kept.length > MAX ? [...p.kept.slice(0, MAX - 1), p.kept.at(-1)] : p.kept, x0 = 20 + (row % 3) * 26, dx = Math.min(130, (W - 110) / Math.max(1, steps.length - 1)); return { p, y: row * GAP + 54, spots: steps.map((s, i) => ({ s, x: x0 + i * dx, y: row * GAP + 54 })) } })
    lanes.forEach((a, i) => a.spots.forEach(m => { if (uses.get(key(m.s)) < 2) return; for (const b of lanes.slice(i + 1)) { const n = b.spots.find(n => key(n.s) === key(m.s)); if (n) { svg.append(h('path', { class: 'cross', d: `M${m.x} ${m.y}L${n.x} ${n.y}` })); break } } }))
    for (const [i, l] of lanes.entries()) {
      const lit = i < onRoute.length, d = `M${l.spots[0].x} ${l.y}H${l.spots.at(-1).x}`
      svg.append(h('path', { class: 'road' + (lit ? ' lit' : ''), d }))
      if (lit) svg.append(h('path', { class: 'dash', d }))
      if (lit && i + 1 < onRoute.length) { const n = lanes[i + 1].spots[0], e = l.spots.at(-1); svg.append(h('path', { class: 'turn', d: `M${e.x} ${e.y}C${e.x + 60} ${e.y + 50} ${n.x - 50} ${n.y - 60} ${n.x} ${n.y}` })) }
      svg.append(link(l.p, 'name', h('text', { x: l.spots[0].x - 6, y: l.y - 18 }, short(l.p.title, 74))))
      l.spots.forEach((m, j) => { const n = uses.get(key(m.s)), dot = h('circle', { cx: m.x, cy: m.y, r: n > 1 ? 9 : 6, class: `${n > 1 ? 'meet' : ''} ${j === l.spots.length - 1 ? 'end' : ''}`, tabindex: 0, 'aria-label': m.s.target }); hover(dot, tip, [m.s.target, n > 1 ? `Used in ${n} procedures` : 'Used here only']); svg.append(dot) })
    }
    return [frame(svg, W, H, tip), h('p', { class: 'key small' }, onRoute.length ? 'The road with yellow markings is what the agent gets for your task. ' : 'Search above, and the matching road lights up. ', 'Large stops are steps that several tasks share.')]
  }
  return { network, roads }
}
