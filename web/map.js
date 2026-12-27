// The night map. Each procedure is a place. Places that touch the same files lie close together,
// and the ground is higher where there is more proven work. A recall is a lit road.
const W = 1600, H = 1000, CELL = 10, C = W / CELL + 1, R = H / CELL + 1
const LIMIT = 400 // shortcut: the newest 400 places are drawn, use a spatial index if people need more
const INK = '#E9EFF9', SOFT = '#8FA0BC', AMBER = '#FFB547', BAD = '#F58A7F', DRIFT = '#D99B52', SKY = '#8FB0E6', ROAD = '#C5D7F2'
const still = matchMedia('(prefers-reduced-motion: reduce)')
const ease = t => 1 - (1 - t) ** 3, clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const seed = s => { let n = 2166136261; for (const c of s) n = Math.imul(n ^ c.charCodeAt(0), 16777619); return (n >>> 0) / 4294967295 }
/** The part of the project a procedure works in: the folder of the files it changed. */
export const areaOf = p => { const f = p.writes[0] || p.needs[0] || '', d = f.split('/').slice(0, -1).filter(x => !['src', 'app', 'lib', '~', '.', ''].includes(x)); return d.slice(0, 2).join('/') || (f.includes('/') ? f.split('/')[0] : 'general') }

/** calm: for a page that scrolls. The map then ignores the wheel and dragging. */
export function createMap(canvas, { onPick, onHover, calm = false } = {}) {
  const g = canvas.getContext('2d')
  let nodes = [], links = [], depEdges = [], areas = [], lines = [], ground = null, at = new Map(), old = new Map()
  let cam = { x: W / 2, y: H / 2, z: 0.8 }, fly = null, over = null, picked = null, route = null, born = 0, frame = 0, pad = { l: 0, r: 0, t: 0, b: 0 }, size = [0, 0]
  let elevMode = 'depth', filterFn = null, visibleSet = null, pulses = []

  const isVis = n => !visibleSet || visibleSet.has(n.id)
  function applyFilter() { visibleSet = filterFn ? new Set(nodes.filter(n => filterFn(n.p)).map(n => n.id)) : null }

  function bindEdges(rawEdges) {
    depEdges = (rawEdges || []).map(e => ({ a: at.get(e.from), b: at.get(e.to), files: e.files || [] })).filter(e => e.a && e.b && e.a !== e.b)
  }

  function layout(procs) {
    const names = [...new Set(procs.map(p => p.project + '\n' + areaOf(p)))].sort(), group = new Map()
    // Areas of one project start side by side. A sunflower pattern keeps them apart.
    const size0 = Map.groupBy(procs, p => p.project + '\n' + areaOf(p)), gap = clamp(3400 / Math.sqrt(procs.length || 1) / 5.5, 26, 92)
    names.forEach((k, i) => { const r = Math.sqrt((i + 0.5) / names.length), a = i * 2.39996; group.set(k, { x: W / 2 + r * W * 0.4 * Math.cos(a), y: H / 2 + r * H * 0.38 * Math.sin(a), project: k.split('\n')[0], room: gap * (0.75 + 0.62 * Math.sqrt(size0.get(k).length)) }) })
    // Areas of one project pull together, and no two areas may cover each other.
    const cs = [...group.values()]
    for (let s = 0; s < 300; s++) for (let i = 0; i < cs.length; i++) for (let j = 0; j < i; j++) {
      const a = cs[i], b = cs[j], x = a.x - b.x || 0.1, y = a.y - b.y || 0.1, d = Math.hypot(x, y), need = a.room + b.room, k = d < need ? (need - d) / d * 0.4 : a.project === b.project && s < 200 ? -0.004 : 0
      a.x += x * k; a.y += y * k; b.x -= x * k; b.y -= y * k; for (const c of [a, b]) { const m = Math.min(300, c.room + 95); c.x = clamp(c.x, m, W - m); c.y = clamp(c.y, m, H - m) }
    }
    const files = new Map()
    for (const p of procs) for (const f of new Set([...p.writes, ...p.needs])) { const k = p.project + '\n' + f; files.set(k, [...(files.get(k) || []), p.id]) }
    nodes = procs.map(p => { const c = group.get(p.project + '\n' + areaOf(p)), was = old.get(p.id), a = seed(p.id) * 6.283, d = 26 + seed(p.id + 'd') * 46; return { id: p.id, p, c, x: was?.x ?? c.x + d * Math.cos(a), y: was?.y ?? c.y + d * Math.sin(a), size: 3 + Math.min(4.5, Math.sqrt(p.recalled) * 1.5) } })
    at = new Map(nodes.map(n => [n.id, n]))
    const pairs = new Map()
    for (const [f, ids] of files) if (ids.length > 1 && ids.length <= 12) for (let i = 1; i < ids.length; i++) { const k = ids[i - 1] + '\n' + ids[i]; if (!pairs.has(k)) pairs.set(k, { a: at.get(ids[i - 1]), b: at.get(ids[i]), files: [] }); pairs.get(k).files.push(f.split('\n')[1]) }
    links = [...pairs.values()]
    for (let s = 0; s < 160; s++) {
      const cool = 1 - s / 160
      for (const n of nodes) { n.dx = (n.c.x - n.x) * 0.045; n.dy = (n.c.y - n.y) * 0.045 }
      for (let i = 0; i < nodes.length; i++) for (let j = 0; j < i; j++) { const a = nodes[i], b = nodes[j], x = a.x - b.x || 0.1, y = a.y - b.y || 0.1, d = Math.hypot(x, y); if (d < gap) { const k = (gap - d) / d * 0.3; a.dx += x * k; a.dy += y * k; b.dx -= x * k; b.dy -= y * k } }
      for (const { a, b } of links) { const x = b.x - a.x, y = b.y - a.y, d = Math.hypot(x, y) || 1, k = a.c === b.c ? (d - gap * 1.1) / d * 0.03 : 0; a.dx += x * k; a.dy += y * k; b.dx -= x * k; b.dy -= y * k }
      for (const n of nodes) { n.x = clamp(n.x + n.dx * cool, 60, W - 60); n.y = clamp(n.y + n.dy * cool, 60, H - 60) }
    }
    old = new Map(nodes.map(n => [n.id, { x: n.x, y: n.y }]))
    areas = [...Map.groupBy(nodes, n => n.p.project + '\n' + areaOf(n.p))].map(([k, ns]) => ({ name: k.split('\n')[1], n: ns.length, x: ns.reduce((t, n) => t + n.x, 0) / ns.length, y: Math.min(...ns.map(n => n.y)) - 30 })).sort((a, b) => b.n - a.n)
    terrain()
  }

  function terrain() {
    const z = new Float32Array(C * R), reach = 11, nowMs = Date.now()
    for (const n of nodes) {
      const cx = n.x / CELL, cy = n.y / CELL, s = 13 + n.size * 2
      const h = elevMode === 'heat'
        ? Math.log1p((n.p.recalled || 0) * 3.5) + (nowMs - (n.p.updated || 0) < 7 * 864e5 ? 0.45 : 0)
        : (n.p.proven ? 1 : 0.55) + Math.min(1.2, (n.p.passes || 0) * 0.25)
      for (let y = Math.max(0, Math.floor(cy - reach)); y < Math.min(R, cy + reach); y++) for (let x = Math.max(0, Math.floor(cx - reach)); x < Math.min(C, cx + reach); x++) z[y * C + x] += h * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / s)
    }
    // Low rolling hills, so that empty land still reads as land.
    for (let y = 0; y < R; y++) for (let x = 0; x < C; x++) z[y * C + x] = Math.log1p(z[y * C + x]) + 0.13 * (Math.sin(x * 0.071 + 1.3) * Math.cos(y * 0.093) + Math.sin(x * 0.037 - y * 0.051) + 0.5 * Math.sin(x * 0.13 + y * 0.11))
    ground = document.createElement('canvas'); ground.width = C; ground.height = R
    const gg = ground.getContext('2d'), im = gg.createImageData(C, R)
    for (let y = 0; y < R; y++) for (let x = 0; x < C; x++) {
      const i = y * C + x, v = clamp(z[i], 0, 2), slope = clamp((z[i] - (z[i - C - 1] ?? z[i])) * 95, -16, 22) // light falls from the north-west
      im.data.set([12 + v * 17 + slope * 0.7, 19 + v * 25 + slope * 0.9, 34 + v * 38 + slope * 1.2, 255 * clamp(Math.min(x, C - 1 - x, y, R - 1 - y) / 14, 0, 1)], i * 4)
    }
    gg.putImageData(im, 0, 0)
    lines = []
    for (let l = 0.12; l < 2.2; l += 0.13) {
      const path = new Path2D(); let any = false
      for (let y = 4; y < R - 5; y++) for (let x = 4; x < C - 5; x++) {
        const a = z[y * C + x], b = z[y * C + x + 1], c = z[(y + 1) * C + x + 1], d = z[(y + 1) * C + x], pts = []
        if (a > l !== b > l) pts.push([x + (l - a) / (b - a), y]); if (b > l !== c > l) pts.push([x + 1, y + (l - b) / (c - b)])
        if (c > l !== d > l) pts.push([x + (l - d) / (c - d), y + 1]); if (d > l !== a > l) pts.push([x, y + (l - a) / (d - a)])
        for (let i = 0; i + 1 < pts.length; i += 2) { path.moveTo(pts[i][0] * CELL, pts[i][1] * CELL); path.lineTo(pts[i + 1][0] * CELL, pts[i + 1][1] * CELL); any = true }
      }
      if (any) lines.push({ path, l })
    }
  }

  const mid = () => [pad.l + (size[0] - pad.l - pad.r) / 2, pad.t + (size[1] - pad.t - pad.b) / 2]
  const toScreen = p => { const [mx, my] = mid(); return [(p.x - cam.x) * cam.z + mx, (p.y - cam.y) * cam.z + my] }
  const toWorld = (x, y) => { const [mx, my] = mid(); return { x: (x - mx) / cam.z + cam.x, y: (y - my) / cam.z + cam.y } }
  function fit(points, most = 1.7) {
    if (!points.length) return
    const xs = points.map(p => p.x), ys = points.map(p => p.y), x0 = Math.min(...xs) - 90, x1 = Math.max(...xs) + 90, y0 = Math.min(...ys) - 90, y1 = Math.max(...ys) + 90
    go({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: clamp(Math.min((size[0] - pad.l - pad.r) / (x1 - x0), (size[1] - pad.t - pad.b) / (y1 - y0)), 0.25, most) })
  }
  function go(to) { if (still.matches || !size[0]) { cam = to; fly = null } else fly = { from: { ...cam }, to, t: performance.now() }; paint() }
  /** A road bends a little, always the same way for the same two places. */
  const bend = (a, b) => { const k = (seed(a.id + b.id) - 0.5) * 0.5; return [(a.x + b.x) / 2 - (b.y - a.y) * k, (a.y + b.y) / 2 + (b.x - a.x) * k] }
  const along = (a, b, t) => { const [x, y] = bend(a, b), u = 1 - t; return { x: u * u * a.x + 2 * u * t * x + t * t * b.x, y: u * u * a.y + 2 * u * t * y + t * t * b.y } }
  const tangent = (a, b, t) => { const [cx, cy] = bend(a, b), u = 1 - t; return Math.atan2(2 * u * (cy - a.y) + 2 * t * (b.y - cy), 2 * u * (cx - a.x) + 2 * t * (b.x - cx)) }

  function text(t, x, y, { size: s = 12, color = INK, weight = 500, align = 'left', alpha = 1 } = {}) {
    g.globalAlpha = alpha; g.font = `${weight} ${s}px "Host Grotesk", sans-serif`; g.textAlign = align; g.lineJoin = 'round'
    g.strokeStyle = 'rgba(11,18,32,.85)'; g.lineWidth = 4; g.strokeText(t, x, y); g.fillStyle = color; g.fillText(t, x, y); g.globalAlpha = 1
  }

  function draw(now) {
    frame = 0
    if (!canvas.isConnected) return
    let more = false
    if (fly) { const t = clamp((now - fly.t) / 850, 0, 1), k = ease(t); cam = { x: fly.from.x + (fly.to.x - fly.from.x) * k, y: fly.from.y + (fly.to.y - fly.from.y) * k, z: fly.from.z + (fly.to.z - fly.from.z) * k }; if (t < 1) more = true; else fly = null }
    const rise = still.matches ? 1 : clamp((now - born) / 1400, 0, 1); if (rise < 1) more = true
    pulses = pulses.filter(p => now - p.t0 < 2400)
    if (pulses.length && !still.matches) more = true

    const dpr = devicePixelRatio || 1, [mx, my] = mid(), world = () => g.setTransform(dpr * cam.z, 0, 0, dpr * cam.z, dpr * (mx - cam.x * cam.z), dpr * (my - cam.y * cam.z)), screen = () => g.setTransform(dpr, 0, 0, dpr, 0, 0)
    screen(); g.fillStyle = '#0B1220'; g.fillRect(0, 0, ...size)
    world(); g.imageSmoothingEnabled = true; if (ground) g.drawImage(ground, 0, 0, C * CELL, R * CELL)
    g.lineCap = 'round'
    lines.forEach(({ path }, i) => { const show = clamp(rise * (lines.length + 4) - i, 0, 1); g.globalAlpha = show * (i % 4 === 3 ? 0.34 : 0.17); g.strokeStyle = '#8FB0E6'; g.lineWidth = (i % 4 === 3 ? 1.2 : 0.8) / cam.z; g.stroke(path) })
    const focus = over || picked, dim = route ? 0.35 : 1

    // Shared-file links (calmer so directional dependency roads pop)
    for (const e of links) {
      const bothVis = isVis(e.a) && isVis(e.b)
      const lit = bothVis && focus && (e.a === focus || e.b === focus), [cx, cy] = bend(e.a, e.b)
      g.globalAlpha = rise * (!bothVis ? 0.12 : lit ? 0.9 : 0.22 * dim); g.strokeStyle = lit ? INK : '#A9BCDD'; g.lineWidth = (lit ? 1.7 : 1.05) / Math.sqrt(cam.z)
      g.beginPath(); g.moveTo(e.a.x, e.a.y); g.quadraticCurveTo(cx, cy, e.b.x, e.b.y); g.stroke()
    }

    // Directional dependency roads with subtle chevron at t = 0.56
    for (const e of depEdges) {
      const bothVis = isVis(e.a) && isVis(e.b)
      const outLit = bothVis && focus && e.a === focus, inLit = bothVis && focus && e.b === focus
      const lit = outLit || inLit, [cx, cy] = bend(e.a, e.b)
      g.globalAlpha = rise * (!bothVis ? 0.12 : lit ? 0.96 : 0.55 * dim)
      g.strokeStyle = outLit ? INK : inLit ? SKY : ROAD
      g.lineWidth = (lit ? 2.1 : 1.35) / Math.sqrt(cam.z)
      g.beginPath(); g.moveTo(e.a.x, e.a.y); g.quadraticCurveTo(cx, cy, e.b.x, e.b.y); g.stroke()
      const pt = along(e.a, e.b, 0.56), ang = tangent(e.a, e.b, 0.56), w = 5 / cam.z
      g.beginPath()
      g.moveTo(pt.x - w * Math.cos(ang - 0.58), pt.y - w * Math.sin(ang - 0.58))
      g.lineTo(pt.x, pt.y)
      g.lineTo(pt.x - w * Math.cos(ang + 0.58), pt.y - w * Math.sin(ang + 0.58))
      g.stroke()
    }

    if (route) {
      const t = still.matches ? 1 : clamp((now - route.t - 350) / (900 * Math.max(1, route.legs.length * 0.7)), 0, 1); if (t < 1) more = true
      g.setLineDash([3 / cam.z, 6 / cam.z]); g.strokeStyle = SOFT; g.globalAlpha = 0.55; g.lineWidth = 1.2 / cam.z
      for (const n of route.near) { const [cx, cy] = bend(route.start, n); g.beginPath(); g.moveTo(route.start.x, route.start.y); g.quadraticCurveTo(cx, cy, n.x, n.y); g.stroke() }
      g.setLineDash([])
      const done = ease(t) * route.legs.length
      for (const [w, a] of [[16, 0.1], [9, 0.18], [3.2, 1]]) {
        g.strokeStyle = AMBER; g.globalAlpha = a; g.lineWidth = w / Math.sqrt(cam.z)
        route.legs.forEach(([a1, b1], i) => { const part = clamp(done - i, 0, 1); if (!part) return; g.beginPath(); for (let s = 0; s <= 28; s++) { const p = along(a1, b1, part * s / 28); s ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y) } g.stroke() })
      }
    }

    screen(); g.globalAlpha = 1
    const lit = new Set(route?.ids), boxes = [], free = (x, y, w, h) => { if (boxes.some(b => x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1])) return false; boxes.push([x, y, w, h]); return true }

    // Live pulsing beacons (two expanding concentric rings)
    if (pulses.length && !still.matches) {
      for (const p of pulses) {
        const n = at.get(p.id); if (!n) continue
        const [px, py] = toScreen(n), color = p.kind === 'learned' ? INK : p.kind === 'hazard' ? BAD : AMBER
        for (const offset of [0, 0.24]) {
          const raw = (now - p.t0) / 2400 - offset
          if (raw <= 0) continue
          const prog = clamp(raw / (1 - offset), 0, 1)
          const rad = n.size + 4 + ease(prog) * 34
          g.strokeStyle = color; g.lineWidth = 2 * (1 - prog * 0.45); g.globalAlpha = (1 - prog) * 0.85
          g.beginPath(); g.arc(px, py, rad, 0, Math.PI * 2); g.stroke()
        }
      }
      g.globalAlpha = 1
    }

    for (const n of nodes) {
      const [x, y] = toScreen(n), on = lit.has(n.id), vis = isVis(n), s = n.size * clamp(Math.sqrt(cam.z), 0.75, 1.5) * (on || n === focus ? 1.3 : 1), off = n.p.retired || n.p.missing?.length || n.p.mark === 'paused'
      const alpha = rise * (!vis && !on ? 0.12 : route && !on && n !== focus ? 0.5 : 1)
      n.sx = x; n.sy = y; g.globalAlpha = alpha
      if (on) { g.fillStyle = 'rgba(255,181,71,.2)'; g.beginPath(); g.arc(x, y, s + 9, 0, 7); g.fill() }
      g.beginPath(); g.arc(x, y, s, 0, 7); g.fillStyle = on ? AMBER : off || !n.p.proven ? '#0B1220' : INK; g.fill()
      if (off || !n.p.proven) { g.strokeStyle = off ? BAD : SOFT; g.lineWidth = 1.6; g.stroke() }
      if (n.p.drift?.length > 0) {
        g.setLineDash([3, 3]); g.strokeStyle = DRIFT; g.lineWidth = 1.5; g.globalAlpha = alpha * 0.85
        g.beginPath(); g.arc(x, y, s + 4.5, 0, Math.PI * 2); g.stroke()
        g.setLineDash([]); g.globalAlpha = alpha
      }
      if (n.p.mark === 'pinned') { g.strokeStyle = INK; g.lineWidth = 1.3; g.beginPath(); g.arc(x, y, s + 4, 0, 7); g.stroke() }
      if ((n.p.avoid?.length > 0 || n.p.hasHazard) && (cam.z > 1 || n === focus || on)) {
        const hx = x + (s + 4.5) * 0.707, hy = y - (s + 4.5) * 0.707, r = 3
        g.fillStyle = BAD; g.beginPath(); g.moveTo(hx, hy - r); g.lineTo(hx + r, hy); g.lineTo(hx, hy + r); g.lineTo(hx - r, hy); g.closePath(); g.fill()
      }
      if (n === focus) { g.strokeStyle = on ? AMBER : INK; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, s + 7, 0, 7); g.stroke() }
      if (vis || on) boxes.push([x - s, y - s, s * 2, s * 2])
    }
    g.globalAlpha = 1
    const place = (n, o) => { const t = n.p.title.length > 44 ? n.p.title.slice(0, 43) + '…' : n.p.title, s = o.size || 12.5; g.font = `${o.weight || 500} ${s}px "Host Grotesk", sans-serif`; const w = g.measureText(t).width; for (const [x, y, al] of [[n.sx + 13, n.sy + 4, 'left'], [n.sx - 13, n.sy + 4, 'right'], [n.sx, n.sy + 24, 'center'], [n.sx, n.sy - 15, 'center']]) { let l = al === 'left' ? x : al === 'right' ? x - w : x - w / 2; if (al !== 'center' && (l < 4 || l + w > size[0] - 4)) continue; l = clamp(l, 6, Math.max(6, size[0] - w - 6)); if (o.force || free(l - 3, y - 12, w + 6, 17)) { if (o.force) boxes.push([l - 3, y - 12, w + 6, 17]); text(t, l, y, { ...o, size: s }); return } } }
    if (route) { const [x, y] = toScreen(route.start); g.fillStyle = '#0B1220'; g.strokeStyle = AMBER; g.lineWidth = 2.5; g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill(); g.stroke(); boxes.push([x - 45, y - 30, 90, 40]); text('Your task', x, y - 14, { size: 13, weight: 600, color: AMBER, align: 'center' }) }
    for (const n of nodes) if (lit.has(n.id)) place(n, { weight: 600, size: 14 })
    if (focus && !lit.has(focus.id)) place(focus, { weight: 600, size: 14, force: true })
    for (const a of areas) { const [x, y] = toScreen(a), s = clamp(13 + Math.sqrt(a.n) * 2.4 * cam.z, 13, 24); g.font = `300 ${s}px "Host Grotesk", sans-serif`; const w = g.measureText(a.name).width; if (free(x - w / 2 - 4, y - s, w + 8, s + 6)) text(a.name, x, y, { size: s, weight: 300, color: '#B9C8E2', align: 'center', alpha: rise * (route ? 0.45 : 0.95) }) }
    if (cam.z > 1.15) for (const n of [...nodes].sort((a, b) => b.size - a.size)) if (isVis(n) && n !== focus && !lit.has(n.id) && n.sx > 0 && n.sx < size[0] && n.sy > 0 && n.sy < size[1]) place(n, { size: 12, color: '#C3CFE3', alpha: route ? 0.5 : 0.9 })
    if (more) paint()
  }
  function paint() { frame ||= requestAnimationFrame(draw) }

  function resize() { const r = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1; if (!r.width) return; const first = !size[0]; size = [r.width, r.height]; canvas.width = r.width * dpr; canvas.height = r.height * dpr; if (first && !route) { fit(nodes, 1.3); if (fly) { cam = fly.to; fly = null } } paint() }
  new ResizeObserver(resize).observe(canvas)
  const zoomAt = (x, y, k) => { const p = toWorld(x, y), z = clamp(cam.z * k, 0.25, 5), [mx, my] = mid(); fly = null; cam = { z, x: p.x - (x - mx) / z, y: p.y - (y - my) / z }; paint() }
  const find = e => { const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let best = null, d = 18; for (const n of nodes) { if (!isVis(n)) continue; const k = Math.hypot(n.sx - x, n.sy - y); if (k < d) { d = k; best = n } } return best }
  const hoverOn = n => {
    if (over === n) return
    over = n
    canvas.style.cursor = n ? 'pointer' : ''
    onHover?.(n && {
      p: n.p, x: n.sx, y: n.sy,
      links: links.filter(l => l.a === n || l.b === n),
      deps: depEdges.filter(e => e.a === n || e.b === n).map(e => ({ dir: e.a === n ? 'out' : 'in', other: e.a === n ? e.b.p : e.a.p, files: e.files })),
    })
    paint()
  }
  const fingers = new Map(); let moved = 0
  if (!calm) canvas.addEventListener('wheel', e => { e.preventDefault(); const r = canvas.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-clamp(e.deltaY, -60, 60) * (e.ctrlKey ? 0.012 : 0.0035))) }, { passive: false })
  canvas.addEventListener('pointerdown', e => { if (!calm) canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, [e.clientX, e.clientY]); if (fingers.size === 1) moved = 0 })
  canvas.addEventListener('pointermove', e => {
    const was = fingers.get(e.pointerId); if (!was) return hoverOn(find(e))
    const now = [e.clientX, e.clientY], other = [...fingers].find(([id]) => id !== e.pointerId)?.[1], r = canvas.getBoundingClientRect()
    if (other && !calm) { const a = Math.hypot(was[0] - other[0], was[1] - other[1]), b = Math.hypot(now[0] - other[0], now[1] - other[1]); moved = 99; if (a) zoomAt((now[0] + other[0]) / 2 - r.left, (now[1] + other[1]) / 2 - r.top, b / a) }
    else { moved += Math.abs(now[0] - was[0]) + Math.abs(now[1] - was[1]); if (moved > 5 && !calm) { fly = null; cam = { ...cam, x: cam.x - (now[0] - was[0]) / cam.z, y: cam.y - (now[1] - was[1]) / cam.z }; hoverOn(null); paint() } }
    fingers.set(e.pointerId, now)
  })
  const up = e => { const was = fingers.delete(e.pointerId); if (was && e.type === 'pointerup' && moved <= 5) onPick?.(find(e)?.p || null) }
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('pointerleave', () => hoverOn(null))
  document.fonts?.ready.then(paint)

  return {
    limit: LIMIT,
    data(procs, edges = []) {
      const list = procs.slice(0, LIMIT), same = list.length === nodes.length && list.every(p => at.has(p.id)), first = !nodes.length
      if (same) {
        let elevChanged = false
        for (const p of list) {
          const n = at.get(p.id)
          if (n.p.recalled !== p.recalled || n.p.passes !== p.passes || n.p.proven !== p.proven) elevChanged = true
          Object.assign(n, { p, size: 3 + Math.min(4.5, Math.sqrt(p.recalled) * 1.5) })
        }
        if (elevChanged) terrain()
      } else {
        layout(list); if (first) born = performance.now(); if (size[0]) fit(nodes, 1.3)
      }
      bindEdges(edges)
      applyFilter()
      picked = picked && at.get(picked.id) || null; over = null; paint()
    },
    padding(p) { pad = { ...pad, ...p }; paint() },
    all() { const vis = visibleSet ? nodes.filter(isVis) : nodes; fit(vis.length ? vis : nodes, 1.3) },
    zoom(k) { const [x, y] = mid(); zoomAt(x, y, k) },
    glow(id) { over = at.get(id) || null; paint() },
    pick(id, move = true) { picked = at.get(id) || null; if (picked && move) go({ x: picked.x, y: picked.y, z: Math.max(cam.z, 1.25) }); paint() },
    pulse(id, kind = 'recall') { if (still.matches || !at.has(id)) return; pulses.push({ id, kind, t0: performance.now() }); paint() },
    elevation(mode) { const next = mode === 'heat' ? 'heat' : 'depth'; if (next === elevMode) return; elevMode = next; if (nodes.length) terrain(); paint() },
    filter(fn) { filterFn = typeof fn === 'function' ? fn : null; applyFilter(); if (over && !isVis(over)) hoverOn(null); paint() },
    /** ids: what the agent gets, in order. near: [id, closeness] of everything that was compared. */
    route(ids, near = []) {
      const stops = ids.map(id => at.get(id)).filter(Boolean), others = near.filter(([id]) => !ids.includes(id) && at.has(id)).slice(0, 5).map(([id]) => at.get(id))
      const pull = [...stops.slice(0, 1), ...others]; if (!pull.length) { route = null; return paint() }
      const c = { x: pull.reduce((t, n) => t + n.x, 0) / pull.length, y: pull.reduce((t, n) => t + n.y, 0) / pull.length }, start = { id: 'you', ...c }
      // Keep the starting point clear of every place.
      for (let i = 0; i < 40; i++) { const n = nodes.find(n => Math.hypot(n.x - start.x, n.y - start.y) < 70); if (!n) break; start.x += 24 * Math.cos(i * 0.6 + 1); start.y += 24 * Math.sin(i * 0.6 + 1) }
      const chainOf = stops.length ? [start, ...stops] : []
      route = { ids: stops.map(n => n.id), start, near: others, legs: chainOf.slice(1).map((n, i) => [chainOf[i], n]), t: performance.now() }
      picked = null; fit([start, ...stops, ...others.slice(0, 3)], 1.7)
    },
    clear() { route = null; paint() },
  }
}
