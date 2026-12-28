import { areaOf, createMap } from './map.js'

const $ = s => document.querySelector(s)
const SVG = new Set(['svg', 'path', 'rect', 'text', 'g', 'circle', 'line'])
/** Builds an element. Text always goes in as text, so stored content can never run as code. */
function h(tag, props, ...kids) {
  const el = SVG.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : v)
  el.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false && k !== ''))
  return el
}
async function api(url, body) {
  const r = await fetch(url, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const d = await r.json(); if (!r.ok) throw new Error(d.error); return d
}

let S, project = ''
const PAGES = [['', 'Map'], ['procedures', 'Library'], ['runs', 'Runs'], ['savings', 'Savings'], ['lessons', 'Lessons'], ['team', 'Team'], ['connect', 'Connect'], ['how', 'How it works']]
const MAC = /Mac|iPhone|iPad/.test(navigator.platform)
const mine = xs => (xs || []).filter(x => !project || x.project === project), nice = p => p.replace(/-[0-9a-f]{6}$/, '')
const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`
const date = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }), day = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const ago = t => { const m = Math.max(0, Math.round((Date.now() - t) / 6e4)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago` }
const cmd = t => h('code', {}, t), to = p => `#/procedures/${encodeURIComponent(p.id)}`, toRun = r => `#/runs/${encodeURIComponent(r.id)}`
const link = p => h('a', { href: to(p) }, p.title)
const status = p => p.mark === 'paused' ? ['off', 'Paused'] : p.retired ? ['bad', 'Retired'] : p.missing.length ? ['bad', 'File missing'] : p.proven ? ['good', p.mark === 'pinned' ? 'Pinned' : 'Ready'] : ['weak', 'Weak proof']
const tag = ([c, t]) => h('span', { class: 'tag ' + c }, h('i', { 'aria-hidden': 'true' }), t)
const RESULT = { passed: ['good', 'Passed'], failed: ['bad', 'Failed'], unknown: ['weak', 'No proof'] }
const GIVEN = { memory: 'Used', plan: 'Plan', 'held back': 'Held back', hazard: 'Hazard', pattern: 'Pattern' }
const VERB = { read: 'Read', write: 'Changed', check: 'Checked', execute: 'Ran', search: 'Searched', browse: 'Browsed', other: 'Used' }
const HARNESS = { 'claude-code': 'Claude Code', codex: 'Codex CLI', cursor: 'Cursor', opencode: 'OpenCode', team: 'Team' }
const harnessLabel = id => HARNESS[id] || (id && id !== 'unknown' ? id : '')
const pick = (options, now, choose, label) => h('div', { class: 'pick', role: 'group', 'aria-label': label }, options.map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(k === now), onclick: () => choose(k) }, t)))
const top = (title, ...text) => h('div', { class: 'top' }, h('h1', {}, title), text.length > 0 && h('p', {}, text))
const part = (title, ...kids) => h('section', { class: 'part' }, title && h('h2', {}, title), kids)
const facts = rows => h('dl', { class: 'facts' }, rows.filter(Boolean).flatMap(([a, ...b]) => [h('dt', {}, a), h('dd', {}, b)]))
function toast(text, href) { const el = h('div', { class: 'toast' }, href ? h('a', { href }, text) : text); $('#toasts').append(el); setTimeout(() => el.remove(), 6000) }
async function copy(text, done = 'Copied') { try { await navigator.clipboard.writeText(text); toast(done) } catch { toast('The browser blocked copying. Select the text and copy it.') } }
const copyBox = t => h('div', { class: 'copy' }, h('pre', {}, t), h('button', { type: 'button', onclick: () => copy(t) }, 'Copy'))
async function act(work) { try { await work(); await refresh({ force: true }) } catch (e) { toast(e.message) } }

const formatHazardSteps = steps => (steps || []).map(s => `${s.class === 'write' ? 'edit' : 'run'} ${s.target}`).join(' → ')
const hazardBullet = hz => `- On \`${hz.errorSig}\`: ${formatHazardSteps(hz.fixSteps)}${hz.verify ? `; verify with \`${hz.verify}\`` : ''}`

/* ---------- Map ---------- */
let map, stage, asked = { task: '', mode: 'recall', filesOpen: false, files: '' }, side = 'places', chosen = null, answer = null
let mapFilter = 'all', mapHarness = '', mapElevation = 'depth', lastDrawerFocus = null

const MAP_FILTERS = {
  all: ['All', () => true],
  ready: ['Ready', p => status(p)[0] === 'good'],
  drifted: ['Drifted', p => Boolean(p.drift?.length)],
  weak: ['Weak', p => status(p)[0] === 'weak'],
  team: ['Team', p => p.source === 'team'],
}
const mapPredicate = () => {
  const f = MAP_FILTERS[mapFilter]?.[1] || (() => true)
  return mapFilter === 'all' && !mapHarness ? null : p => f(p) && (!mapHarness || p.harness === mapHarness)
}
const mapProcs = () => {
  const hzRuns = new Set(mine(S.hazards).map(x => x.sourceRun).filter(Boolean))
  return mine(S.procedures).map(p => (hzRuns.has(p.sourceRun) ? { ...p, hasHazard: true } : p))
}
const mapEdges = procs => {
  const ids = new Set(procs.map(p => p.id))
  return (S.edges || []).filter(e => ids.has(e.from) && ids.has(e.to))
}

const ASK_HINT = {
  recall: ['Describe a task to see what your agent would get', 'Ask memory'],
  plan: ['Describe a multi-step task to chain procedures', 'Build plan'],
  error: ['Paste an error or failed command (e.g. EADDRINUSE, lock timeout)', 'Match error'],
}

function buildStage() {
  const canvas = h('canvas', { 'aria-hidden': 'true' }), tip = h('div', { class: 'tip', hidden: true })
  const box = h('input', { id: 'task', type: 'text', autocomplete: 'off', placeholder: ASK_HINT.recall[0] })
  const filesInput = h('input', { id: 'ask-files', type: 'text', autocomplete: 'off', placeholder: 'Active files, comma-separated (e.g. src/auth/session.ts)', oninput: e => { asked.files = e.target.value; drawFilesBtn() } })
  const gitBtn = h('button', { type: 'button', class: 'soft-btn', onclick: loadGitContext }, 'Use git status')
  const filesStrip = h('div', { class: 'files-strip', hidden: true }, h('label', { for: 'ask-files', class: 'hide' }, 'Active files'), filesInput, gitBtn)
  const filesBtn = h('button', { type: 'button', class: 'files-btn', 'aria-expanded': 'false', onclick: () => { asked.filesOpen = !asked.filesOpen; drawMode(); if (asked.filesOpen) filesInput.focus() } }, '+ Files')
  const submitBtn = h('button', { class: 'lamp' }, ASK_HINT.recall[1])
  const left = h('aside', { class: 'panel left', 'aria-label': 'Procedures and activity' })
  const right = h('aside', { class: 'panel right', 'aria-label': 'Details', 'aria-live': 'polite', tabindex: '-1', hidden: true })
  const mode = h('div'), filterBar = h('div', { class: 'map-bar' }), elevBar = h('div', { class: 'elev-wrap' })

  const parseFiles = () => asked.files.split(/[,\n]+/).map(s => s.trim()).filter(Boolean)
  const drawFilesBtn = () => {
    const n = parseFiles().length
    filesBtn.textContent = n ? `Files (${n})` : '+ Files'
    filesBtn.classList.toggle('active', asked.filesOpen || n > 0)
    filesBtn.setAttribute('aria-expanded', String(asked.filesOpen))
  }
  const drawMode = () => {
    mode.replaceChildren(pick([['recall', 'Recall'], ['plan', 'Plan'], ['error', 'Error']], asked.mode, k => { asked.mode = k; drawMode(); box.focus() }, 'What to ask for'))
    const [placeholder, label] = ASK_HINT[asked.mode] || ASK_HINT.recall
    box.placeholder = placeholder
    submitBtn.textContent = label
    const showFiles = asked.mode === 'recall'
    filesBtn.hidden = !showFiles
    filesStrip.hidden = !showFiles || !asked.filesOpen
    drawFilesBtn()
  }
  const drawOverlay = () => {
    const ps = mine(S?.procedures || [])
    const harnesses = [...new Set(ps.map(p => p.harness).filter(x => x && x !== 'unknown'))].sort()
    if (mapHarness && !harnesses.includes(mapHarness)) mapHarness = ''
    const hSelect = harnesses.length > 1 && h('select', { 'aria-label': 'Filter by harness', onchange: e => { mapHarness = e.target.value; applyMapFilter() } },
      h('option', { value: '' }, 'All harnesses'),
      ...harnesses.map(id => h('option', { value: id, selected: id === mapHarness }, harnessLabel(id))))
    filterBar.replaceChildren(
      pick(Object.entries(MAP_FILTERS).map(([k, [t]]) => [k, t]), mapFilter, k => { mapFilter = k; applyMapFilter() }, 'Filter map'),
      hSelect,
    )
    elevBar.replaceChildren(pick([['depth', 'Depth'], ['heat', 'Recall heat']], mapElevation, k => { mapElevation = k; map.elevation(k); drawOverlay() }, 'Map elevation'))
  }
  const applyMapFilter = () => { map.filter(mapPredicate()); drawOverlay(); drawLeft() }

  drawMode()
  const askRow = h('div', { class: 'ask-row' }, mode, h('label', { for: 'task', class: 'hide' }, 'Task'), box, filesBtn, submitBtn)
  const form = h('form', { class: 'ask', onsubmit: e => { e.preventDefault(); ask() } }, filesStrip, askRow)
  const key = h('p', { class: 'key' },
    h('i', { class: 'dot' }), 'Ready',
    h('i', { class: 'dot weak' }), 'Weak proof',
    h('i', { class: 'dot drift' }), 'Drifted',
    h('i', { class: 'dot bad' }), 'Not in use',
    h('i', { class: 'dot lit' }), 'Recalled',
    h('span', { class: 'road-cue', 'aria-hidden': 'true' }, '→'), 'Depends on',
  )
  const zoom = h('div', { class: 'zoom' },
    h('button', { type: 'button', 'aria-label': 'Zoom in', onclick: () => map.zoom(1.4) }, '+'),
    h('button', { type: 'button', 'aria-label': 'Zoom out', onclick: () => map.zoom(0.7) }, '−'),
    h('button', { type: 'button', onclick: () => map.all() }, 'Fit'),
  )
  const mapTools = h('div', { class: 'map-tools' }, elevBar, zoom)
  stage = {
    el: h('div', { class: 'stage' }, h('h1', { class: 'hide' }, 'Map of what your agent knows'), h('div', { class: 'land' }, canvas, tip, filterBar, mapTools, key), form, left, right),
    left, right, box, filesInput, drawMode, drawOverlay, applyMapFilter, parseFiles,
  }
  map = createMap(canvas, {
    onPick: p => { if (p) choose(p); else if (chosen) close() },
    onHover: x => {
      tip.hidden = !x
      if (!x) return
      const outDep = x.deps?.find(d => d.dir === 'out')
      const inDep = x.deps?.find(d => d.dir === 'in')
      const files = [...new Set((x.links || []).flatMap(l => l.files))]
      tip.replaceChildren(
        h('strong', {}, x.p.title),
        h('div', {}, `${count(x.p.kept.length, 'step')}. ${status(x.p)[1]}.${x.p.drift?.length ? ` ${count(x.p.drift.length, 'file')} changed.` : ''}`),
        outDep ? h('div', {}, 'Creates ', cmd(outDep.files[0]), ' for → ', outDep.other.title)
          : inDep ? h('div', {}, 'Needs ', cmd(inDep.files[0]), ' from ← ', inDep.other.title)
          : files.length > 0 && h('div', {}, 'Shares ', cmd(files[0]), files.length > 1 && ` and ${files.length - 1} more`),
      )
      const land = canvas.clientWidth
      tip.style.left = Math.min(land - 290, Math.max(10, x.x + 16)) + 'px'
      tip.style.top = x.y + 18 + 'px'
    },
  })
}

async function loadGitContext() {
  try {
    const { files } = await api('/api/git-context', { project })
    if (!files?.length) return toast('No modified or recent git files found.')
    asked.files = files.slice(0, 12).join(', ')
    stage.filesInput.value = asked.files
    asked.filesOpen = true
    stage.drawMode()
    toast(`Loaded ${count(files.length, 'file')} from git`)
  } catch (e) { toast(e.message) }
}

function pad() { const wide = innerWidth > 900; map.padding(wide ? { l: 350, r: stage.right.hidden ? 0 : 400, t: 62, b: 96 } : { l: 0, r: 0, t: 0, b: 0 }) }
function close() {
  const wasOpen = !stage.right.hidden
  chosen = null; answer = null; map.clear(); map.pick(null); stage.right.hidden = true; pad(); drawLeft()
  if (wasOpen && lastDrawerFocus?.isConnected) { lastDrawerFocus.focus({ preventScroll: true }); lastDrawerFocus = null }
}
function openRight(...kids) {
  if (stage.right.hidden && document.activeElement && !stage.right.contains(document.activeElement)) lastDrawerFocus = document.activeElement
  stage.right.hidden = false
  stage.right.replaceChildren(h('button', { class: 'shut', type: 'button', 'aria-label': 'Close', onclick: close }, '×'), ...kids.flat(9).filter(Boolean))
  stage.right.scrollTop = 0
  pad()
  stage.right.focus({ preventScroll: true })
}
function choose(p, move = true) {
  chosen = p.id
  const hl = harnessLabel(p.harness)
  openRight(
    h('div', { class: 'row' }, tag(status(p)), hl && h('span', { class: 'badge' }, hl), h('span', { class: 'soft' }, areaOf(p) + (p.source === 'team' ? ', from your team' : ''))),
    h('h2', {}, p.title),
    h('p', { class: 'soft' }, p.retired || (p.missing.length ? `${p.missing[0]} no longer exists.` : p.recalled ? `Handed over ${count(p.recalled, 'time')}. ${p.passes} passed, ${p.fails} failed.` : 'Not handed over yet.')),
    p.drift?.length > 0 && h('p', { class: 'drift-note' }, `${count(p.drift.length, 'file')} changed since this was proved.`),
    p.note && h('p', { class: 'said' }, p.note),
    way(p.kept),
    h('div', { class: 'row' }, h('a', { class: 'button main', href: to(p) }, 'Open'), marks(p)),
  )
  map.pick(p.id, move); drawLeft()
}
const way = steps => h('ol', { class: 'way' }, steps.slice(0, 12).map((s, i) => h('li', { class: i === steps.length - 1 ? 'end' : '' }, h('span', {}, i === steps.length - 1 ? 'Proved by' : VERB[s.class]), cmd(s.target || s.tool))), steps.length > 12 && h('li', {}, h('span', {}, `and ${steps.length - 12} more`)))
const marks = p => [['pinned', 'Pin', 'Unpin'], ['paused', 'Pause', 'Resume']].map(([m, on, off]) => h('button', { type: 'button', title: m === 'pinned' ? 'Prefer this way over other ways to do the same task' : 'Never hand this to an agent', onclick: () => act(() => api('/api/mark', { id: p.id, mark: p.mark === m ? '' : m })) }, p.mark === m ? off : on))

async function ask() {
  const task = stage.box.value.trim(); asked.task = task
  if (!task) return stage.box.focus()
  if (asked.mode === 'plan' && !project) {
    map.clear()
    return openRight(h('h2', {}, 'Choose a project'), h('p', {}, 'A plan joins procedures of one project. Pick one, then ask again.'), h('div', { class: 'row' }, projects().map(n => h('button', { type: 'button', onclick: () => { setProject(n); ask() } }, nice(n)))))
  }
  try {
    if (asked.mode === 'plan') {
      const r = await api('/api/chain', { task, project }); answer = r; chosen = null
      openRight(planView(r)); map.route(r.steps.map(s => s.id))
    } else if (asked.mode === 'error') {
      const r = await api('/api/hazard-match', { error: task, project }); answer = r; chosen = null
      if (r.match) {
        const rel = mine(S.procedures).find(p => p.sourceRun === r.match.sourceRun || r.match.fixSteps?.some(s => p.writes.includes(s.target)))
        if (rel) { map.route([rel.id]); map.pulse(rel.id, 'hazard') } else map.clear()
        openRight(hazardMatchView(r.match))
      } else {
        map.clear()
        openRight(h('h2', {}, 'No matching hazard'), h('p', {}, 'No proven recovery in memory matches this error.'))
      }
    } else {
      const files = stage.parseFiles()
      const r = await api('/api/recall', { task, project, ...(files.length ? { files } : {}) }); answer = r; chosen = null
      openRight(recallView(r)); map.route(r.use ? [r.use] : [], r.hits.map(x => [x.id]))
      if (r.use) map.pulse(r.use, 'recall')
    }
  } catch (e) { map.clear(); openRight(h('h2', {}, 'That did not work'), h('p', {}, e.message)) }
  drawLeft()
}

function recallView(r) {
  const meter = (name, v, need, cls = '') => h('div', { class: 'meter ' + cls }, h('span', {}, name), h('div', {}, h('i', { style: `width:${Math.max(0, Math.min(1, v)) * 100}%` }), need !== null && h('u', { style: `left:${need * 100}%` })), h('span', { class: 'n' }, v.toFixed(2)))
  const best = r.hits.find(x => x.id === r.use), rest = r.hits.filter(x => x.id !== r.use).slice(0, 5)
  const hit = x => h('li', { class: (x === best ? 'won' : '') + (x.context > 0 ? ' ctx-hit' : '') },
    h('div', { class: 'row' },
      h('a', { href: to(x), onmouseenter: () => map.glow(x.id), onmouseleave: () => map.glow(null) }, x.title),
      x.context > 0 && h('span', { class: 'badge git' }, 'Git context'),
    ),
    h('p', { class: 'soft' }, x.reason),
    x.matchedFields?.length > 0 && h('p', { class: 'soft fields' }, 'Matched: ', x.matchedFields.join(', ')),
    meter('Words', x.lexical, S.rules.lexicalUse),
    meter('Meaning', x.semantic, S.rules.semanticWithWord),
    x.context > 0 && meter('Files', x.context, null, 'ctx'),
  )
  return [
    h('p', { class: 'soft' }, `Compared with ${count(r.searched, 'procedure')} in ${Math.max(1, Math.round(r.ms))} ms`),
    h('h2', {}, best ? best.title : 'Your agent gets nothing'),
    best ? [h('p', {}, best.reason), h('h3', {}, 'Your agent gets this'), h('pre', { class: 'lit' }, r.text)] : h('p', {}, 'No stored way is close enough. Silence is safer than the wrong road.'),
    r.hits.length > 0 && [h('h3', {}, best ? 'How it scored' : 'The closest ones'), h('ul', { class: 'hits' }, best && hit(best), rest.map(hit)), h('p', { class: 'soft' }, 'The upright mark is the score needed to hand it over.')],
    !r.meaningUsed && h('p', { class: 'soft' }, 'The meaning model is not installed, so only words were compared. Run “roadbook model”.'),
  ]
}

const planView = c => [
  h('h2', {}, c.steps.length ? `A plan of ${count(c.steps.length, 'procedure')}` : 'No plan'),
  c.steps.length ? h('ol', { class: 'plan' }, c.steps.map(s => h('li', {}, link(s), s.bridge && h('p', {}, 'Added, because a later step needs ', cmd(s.makes), '.'), h('p', { class: 'soft' }, 'Proved by ', cmd(s.verify))))) : h('p', {}, 'No part of this task is in memory.'),
  c.gaps.map(t => h('p', {}, h('strong', {}, 'Not in memory: '), t)),
  c.steps.length > 0 && [h('h3', {}, 'Your agent gets this'), h('pre', { class: 'lit' }, c.text)],
]

function hazardMatchView(m) {
  return [
    h('div', { class: 'row' }, tag(['bad', m.errorCode || 'Hazard']), h('span', { class: 'soft' }, `Score ${m.score.toFixed(2)}`)),
    h('h2', {}, 'Known recovery found'),
    h('p', {}, m.reason),
    facts([
      ['Error', cmd(m.errorSig)],
      m.failedCmd && ['Failed', cmd(m.failedCmd)],
      ['Fix', formatHazardSteps(m.fixSteps)],
      m.verify && ['Proved by', cmd(m.verify)],
    ]),
    h('h3', {}, 'Your agent gets this'),
    h('pre', { class: 'lit' }, m.text),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => copy(m.text) }, 'Copy note'), h('a', { class: 'button', href: '#/lessons' }, 'All hazards')),
  ]
}

function drawLeft() {
  const pred = mapPredicate(), allPs = mine(S.procedures), ps = pred ? allPs.filter(pred) : allPs, rs = mine(S.runs)
  const lit = new Set(answer ? answer.use ? [answer.use] : (answer.steps || []).map(s => s.id) : [])
  const at = stage.left.querySelector('ul')?.scrollTop
  const list = side === 'places'
    ? ps.slice(0, 60).map(p => h('li', {}, h('button', { type: 'button', class: lit.has(p.id) ? 'lit' : '', 'aria-current': p.id === chosen ? 'true' : null, onclick: () => { map.clear(); answer = null; choose(p) }, onmouseenter: () => map.glow(p.id), onmouseleave: () => map.glow(null) }, h('i', { class: 'dot ' + (lit.has(p.id) ? 'lit' : p.drift?.length ? 'drift' : status(p)[0]), title: status(p)[1] }), h('span', {}, p.title), h('small', {}, `${count(p.kept.length, 'step')}, ${ago(p.updated)}`))))
    : rs.slice(0, 60).map(r => h('li', {}, h('a', { href: toRun(r) }, h('i', { class: 'dot ' + (r.arm === 'memory' ? 'lit' : RESULT[r.outcome][0]) }), h('span', {}, r.task), h('small', {}, `${r.arm === 'memory' ? 'Used memory, ' : r.arm === 'held back' ? 'Memory held back, ' : ''}${RESULT[r.outcome][1].toLowerCase()} in ${count(r.calls, 'call')}, ${ago(r.ended)}`))))
  stage.left.replaceChildren(
    h('div', { class: 'head' },
      h('p', { class: 'big' }, ps.length.toLocaleString(), h('span', {}, ps.length === 1 ? 'procedure' : 'procedures')),
      h('p', { class: 'soft' }, `${ps.reduce((n, p) => n + p.kept.length, 0).toLocaleString()} steps, learned from ${count(rs.length, 'run')}`),
      pick([['places', 'Newest'], ['runs', 'Activity']], side, k => { side = k; drawLeft() }, 'List'),
    ),
    h('ul', {}, list),
    h('a', { class: 'more', href: side === 'places' ? '#/procedures' : '#/runs' }, side === 'places' ? `Open the library${allPs.length > map.limit ? `. The map shows the newest ${map.limit}.` : ''}` : 'See all runs'),
  )
  if (at) stage.left.querySelector('ul').scrollTop = at
}

function mapPage() {
  if (!S.runs.length) return [h('div', { class: 'empty' }, top('Uncharted', 'Your agent has not finished a task yet. Connect it, and each task that is proved becomes a place on the map.'), copyBox('roadbook start      # learn from new Claude Code sessions\nroadbook backfill   # learn from old sessions of this project'), h('a', { class: 'button main', href: '#/connect' }, 'Connect an agent'))]
  if (!stage) buildStage()
  const ps = mapProcs()
  map.data(ps, mapEdges(ps))
  map.elevation(mapElevation)
  map.filter(mapPredicate())
  stage.drawOverlay()
  drawLeft(); pad()
  if (chosen) { const p = S.procedures.find(p => p.id === chosen); if (p) choose(p, false); else close() }
  return [stage.el]
}

/* ---------- Replay ---------- */
let playing = null, replayCtrl = null
function replay(run, whole = true) {
  const box = h('div', { class: 'replay' }), all = run.steps, end = all.findLast(s => s.kept)?.seq
  const build = () => {
    clearInterval(playing); playing = null
    const steps = all.filter(s => whole || s.kept); let now = steps.length - 1
    const strip = h('div', { class: 'strip', 'aria-hidden': 'true' }, steps.map((s, i) => h('i', { class: `${s.kept ? 'kept' : 'cut'} ${s.ok === false ? 'bad' : ''}`, onclick: () => { stop(); show(i, true) } })))
    const slide = h('input', { type: 'range', min: 0, max: Math.max(0, steps.length - 1), value: now, 'aria-label': 'Step', oninput: e => { stop(); show(+e.target.value, true) } }), told = h('span', { class: 'soft n' }), play = h('button', { type: 'button', class: 'main', onclick: () => playing ? stop() : start() }, 'Replay')
    const rows = steps.map(s => h('li', { class: `${s.kept ? 'kept' : 'cut'} ${s.seq === end ? 'end' : ''}` }, h('div', {}, h('b', {}, s.seq === end ? 'Proved by' : VERB[s.class]), ' ', cmd(s.target || s.tool), s.times > 1 && h('small', {}, `${s.times} times`), h('small', { class: s.ok === false ? 'bad' : '' }, s.ok === false ? 'failed' : s.ok ? '' : 'result not known')), s.why && h('p', { class: 'soft' }, s.why)))
    const show = (i, follow) => { now = Math.max(0, Math.min(steps.length - 1, i)); slide.value = now; slide.setAttribute('aria-valuetext', `${VERB[steps[now]?.class] || ''} ${steps[now]?.target || ''}`); told.textContent = `${now + 1} of ${steps.length}`; [...strip.children].forEach((e, j) => e.classList.toggle('ahead', j > now)); rows.forEach((e, j) => { e.classList.toggle('ahead', j > now); e.classList.toggle('now', follow && j === now) }); if (follow && rows[now]) { const r = rows[now].getBoundingClientRect(); if (r.top < 140 || r.bottom > innerHeight - 40) rows[now].scrollIntoView({ block: 'center' }) } }
    const stop = () => { clearInterval(playing); playing = null; play.textContent = 'Replay' }
    const start = () => { if (!steps.length) return; play.textContent = 'Stop'; if (now >= steps.length - 1) show(0, true); playing = setInterval(() => { if (!box.isConnected || now >= steps.length - 1) return stop(); show(now + 1, true) }, Math.max(140, Math.min(600, 9000 / steps.length))) }
    replayCtrl = { el: box, toggle: () => (playing ? stop() : start()), prev: () => { stop(); if (steps.length) show(now - 1, true) }, next: () => { stop(); if (steps.length) show(now + 1, true) } }
    box.replaceChildren(h('div', { class: 'deck' }, play, h('div', { class: 'reel' }, strip, slide), told, pick([[true, `Whole run (${all.length})`], [false, `Kept steps (${all.filter(s => s.kept).length})`]], whole, k => { whole = k; build() }, 'Steps to show')), h('ol', { class: 'trail' }, rows))
    if (steps.length) show(now, false)
  }
  build(); return box
}
/** Lines up two ways of doing a task: shared steps side by side, the others where they happen. */
function compare(a, b) {
  const k = s => s.class + '|' + s.target, A = a.kept, B = b.kept, n = A.length, m = B.length, t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = k(A[i]) === k(B[j]) ? 1 + t[i + 1][j + 1] : Math.max(t[i + 1][j], t[i][j + 1])
  const rows = []; let i = 0, j = 0
  while (i < n || j < m) { if (i < n && j < m && k(A[i]) === k(B[j])) rows.push([A[i++], B[j++]]); else if (j >= m || (i < n && t[i + 1][j] >= t[i][j + 1])) rows.push([A[i++], null]); else rows.push([null, B[j++]]) }
  const cell = (s, other) => h('td', { class: s ? other ? '' : 'only' : 'none' }, s ? [h('b', {}, VERB[s.class]), ' ', cmd(s.target)] : h('span', { class: 'hide' }, 'No step'))
  const head = p => h('th', {}, p === a ? 'This one' : h('a', { href: to(p) }, 'The other one'), h('small', {}, `${count(p.kept.length, 'step')}, ${p.passes} passed, ${p.fails} failed`))
  return h('div', { class: 'wide' }, h('table', { class: 'diff' }, h('thead', {}, h('tr', {}, head(a), head(b))), h('tbody', {}, rows.map(([x, y]) => h('tr', {}, cell(x, y), cell(y, x))))))
}

/* ---------- Savings ---------- */
const MEASURES = { tokens: ['Tokens', n => Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : Math.abs(n) >= 1e4 ? Math.round(n / 1e3) + 'k' : Math.round(n).toLocaleString(), 'tokens'], calls: ['Tool calls', n => (Math.round(n * 10) / 10).toLocaleString(), 'tool calls'], cost: ['Cost', n => (n < 0 ? '−$' : '$') + Math.abs(n).toFixed(2), ''] }
let measure = 'tokens'
/** The running total. It goes down when a run with memory cost more than the usual run without it. */
function chart(points, show) {
  const W = 1000, H = 300, L = 8, R = 70, T = 18, B = 30, ys = points.map(p => p.sum), lo = Math.min(0, ...ys), hi = Math.max(1e-9, ...ys), t0 = points[0].t, t1 = points.at(-1).t
  const x = t => L + (t1 > t0 ? (t - t0) / (t1 - t0) : 1) * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B)
  const line = points.map((p, i) => i ? `H${x(p.t).toFixed(1)}V${y(p.sum).toFixed(1)}` : `M${x(p.t).toFixed(1)} ${y(p.sum).toFixed(1)}`).join('')
  const cross = h('line', { class: 'cross', y1: T, y2: H - B }), dot = h('circle', { class: 'spot', r: 5 }), tip = h('div', { class: 'tip', hidden: true })
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `Running total, from ${day(t0)} to ${day(t1)}. It ends at ${show(ys.at(-1))}.` },
    [hi, (hi + lo) / 2, ...(lo < 0 ? [] : [0])].map(v => [h('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }), h('text', { x: W - R + 10, y: y(v) + 4 }, show(v))]), lo < 0 && h('line', { class: 'grid', x1: L, x2: W - R, y1: y(0), y2: y(0) }),
    h('path', { class: 'area', d: `${line}V${y(0)}H${x(t0)}Z` }), h('path', { class: 'line', d: line }), h('text', { x: L, y: H - 6 }, day(t0)), h('text', { x: W - R, y: H - 6, 'text-anchor': 'end' }, day(t1)), cross, dot)
  const wrap = h('div', { class: 'plot', onpointermove: e => { const r = svg.getBoundingClientRect(), at = (e.clientX - r.left) / r.width * W, p = points.reduce((a, b) => Math.abs(x(b.t) - at) < Math.abs(x(a.t) - at) ? b : a); wrap.classList.add('on'); cross.setAttribute('x1', x(p.t)); cross.setAttribute('x2', x(p.t)); dot.setAttribute('cx', x(p.t)); dot.setAttribute('cy', y(p.sum)); tip.hidden = false; tip.replaceChildren(h('strong', {}, show(p.sum)), h('div', {}, p.r.task), h('div', { class: 'soft' }, `${p.d < 0 ? 'Cost' : 'Saved'} ${show(Math.abs(p.d))}${p.d < 0 ? ' more' : ''}, ${day(p.t)}`)); tip.style.left = Math.min(r.width - 280, Math.max(0, x(p.t) / W * r.width + 14)) + 'px'; tip.style.top = '10px' }, onpointerleave: () => { tip.hidden = true; wrap.classList.remove('on') } }, svg, tip)
  return wrap
}
function savingsPage() {
  const [, show, unit] = MEASURES[measure], rs = mine(S.runs), known = rs.filter(r => r.saved && r.saved[measure] !== null).sort((a, b) => a.ended - b.ended); let sum = 0
  const points = known.map(r => ({ r, t: r.ended, d: r.saved[measure], sum: sum += r.saved[measure] })), worse = known.filter(r => r.saved[measure] < 0).length
  const pairs = S.savings.pairs.filter(p => (!project || S.procedures.find(q => q.id === p.id)?.project === project) && p[measure][0] !== null && p[measure][1] !== null).sort((a, b) => (b[measure][0] - b[measure][1]) - (a[measure][0] - a[measure][1])), max = Math.max(1e-9, ...pairs.flatMap(p => p[measure]))
  // Tasks that came back, but never ended with a proof. These are the ones worth a test.
  const again = [...Map.groupBy(rs.filter(r => r.task_key), r => r.project + '\n' + r.task_key).values()].filter(g => g.length > 1 && !g.some(r => r.outcome === 'passed')).sort((a, b) => b.length - a.length).slice(0, 6)
  return [h('div', { class: 'top split' }, h('div', {}, h('h1', {}, points.length ? `Memory ${sum >= 0 ? 'saved' : 'cost'} ${show(Math.abs(sum))}${unit && ' ' + unit}` : 'Nothing to compare yet'), h('p', {}, points.length ? `Over ${count(points.length, 'run')}, against the usual run of the same task without memory. ${worse ? `${count(worse, 'run')} cost more, and ${worse === 1 ? 'is' : 'are'} counted.` : 'No run cost more.'}` : 'A comparison appears when the same task has passed both with and without memory.')), pick(Object.entries(MEASURES).map(([k, [t]]) => [k, t]), measure, k => { measure = k; draw() }, 'Measure')),
    points.length > 1 && chart(points, show),
    pairs.length > 0 && part('Task by task', h('p', { class: 'legend soft' }, h('i', { class: 'without' }), 'Without memory', h('i', { class: 'with' }), 'With memory', h('span', {}, 'Middle value of the runs that passed')), h('div', { class: 'wide' }, h('table', { class: 'pairs' }, h('thead', {}, h('tr', {}, ['Task', 'Difference', 'Without', 'With', 'Runs'].map((t, i) => h('th', { class: i > 1 ? 'n' : '' }, t)))), h('tbody', {}, pairs.slice(0, 15).map(p => { const [a, b] = p[measure], l = Math.min(a, b) / max * 100, w = Math.abs(a - b) / max * 100; return h('tr', {}, h('td', {}, h('a', { href: to(p) }, p.task)), h('td', { class: 'span', 'aria-hidden': 'true' }, h('div', {}, h('u', { style: `left:${l}%;width:${w}%` }), h('i', { class: 'without', style: `left:${a / max * 100}%` }), h('i', { class: 'with', style: `left:${b / max * 100}%` }))), h('td', { class: 'n' }, show(a)), h('td', { class: 'n' }, show(b)), h('td', { class: 'n soft' }, `${p.withoutRuns} and ${p.withRuns}`)) }))))),
    h('div', { class: 'two' }, part('Done again, never proved', again.length ? [h('p', { class: 'soft' }, 'Your agent repeats these tasks, but no check ever passed at the end. Add a test, and the way can be kept.'), h('ul', { class: 'list' }, again.map(g => h('li', {}, h('a', { href: toRun(g[0]) }, g[0].task), h('small', {}, `${count(g.length, 'time')}, ${count(g.reduce((n, r) => n + r.calls, 0), 'call')} spent`))))] : h('p', { class: 'soft' }, 'None. Every task that came back has been proved at least once.')),
      part('Held back for comparison', h('p', { class: 'soft' }, 'Some matches are kept from the agent on purpose. They show how the task goes without help, so the savings stay honest.'), pick([[0, 'None'], [0.1, '10%'], [0.2, '20%'], [0.3, '30%']], S.holdout, k => act(() => api('/api/holdout', { share: k })), 'Share of matches held back'))),
    part('Benchmarks', benchBox())]
}
function benchBox() {
  const b = S.bench, pc = x => `${Math.abs(Math.round(x * 100))}% ${x > 0 ? 'more' : 'fewer'}`, rows = []
  if (b.retrieval) rows.push(['Finding the right run, Proced-Mem score out of 1', b.retrieval.map['Baseline: task, state and action text'].toFixed(3), b.retrieval.map.Roadbook.toFixed(3), '', '0.959, from 0.795'])
  for (const a of b.agent) rows.push([`Turns to fix three bugs, ${a.model.replace('claude-', '')}, ${a.runs} runs each`, a.turns.without.toFixed(1), a.turns.with.toFixed(1), `${pc(a.turns.change)}${a.turns.p < 0.01 ? '' : ', could be chance'}`, '13, from 16'])
  const long = b.long && [h('h3', {}, `LongMemEval: a right past chat is in the top 5 for ${b.long.everyQuestion.any5}% of questions`),
    h('div', { class: 'wide', tabindex: 0, role: 'region', 'aria-label': 'LongMemEval results' }, h('table', {}, h('thead', {}, h('tr', {}, ['All the right chats in the top 5', 'Score'].map((t, i) => h('th', { class: i ? 'n' : '' }, t)))),
      h('tbody', {}, [['gbrain, older build, paid models', 95.96], ['gbrain, current build, paid models', 94.89], ['Roadbook, free local model', b.long.answerable.all5], ['Roadbook, no model', b.words?.answerable.all5], ['agentmemory, free', 84.7]].filter(r => r[1]).map(([name, v]) => h('tr', {}, h('td', {}, name), h('td', { class: 'n' }, v.toFixed(1) + '%')))))),
    h('p', { class: 'soft' }, 'Scores of other systems are as their authors published them. This measures finding past chats, not coding work.')]
  return rows.length ? [long, h('p', { class: 'soft' }, 'Real results, measured with Roadbook on this machine, also when the rest of the page shows sample data.'), h('div', { class: 'wide', tabindex: 0, role: 'region', 'aria-label': 'Benchmark results' }, h('table', {}, h('thead', {}, h('tr', {}, ['Test', 'Without', 'With Roadbook', 'Change', 'Memorable reports'].map((t, i) => h('th', { class: i === 1 || i === 2 ? 'n' : '' }, t)))), h('tbody', {}, rows.map(r => h('tr', {}, r.map((c, i) => h('td', { class: i === 1 || i === 2 ? 'n' : '' }, c))))))), h('p', { class: 'soft' }, 'Do not compare the last column directly. Memorable used another judge, other models and its own bug task, which is not public. docs/BENCHMARKS.md lists every round, including the first one.')] : h('p', { class: 'soft' }, 'No benchmark has been run. See the bench folder.')
}

/* ---------- Library and runs ---------- */
let filter = { lib: 'all', run: 'all', text: '', lesson: 'all' }
function libraryPage() {
  const kinds = { all: ['All', () => true], ready: ['Ready', p => ['good'].includes(status(p)[0])], drifted: ['Drifted', p => Boolean(p.drift?.length)], weak: ['Weak proof', p => status(p)[0] === 'weak'], off: ['Not in use', p => ['bad', 'off'].includes(status(p)[0])] }, body = h('tbody'), bar = h('div'), none = h('p', { class: 'soft' })
  const drawRows = () => {
    const q = filter.text.toLowerCase(), all = mine(S.procedures)
    const hits = all.filter(kinds[filter.lib][1]).filter(p => (p.title + ' ' + p.writes.join(' ') + ' ' + p.verify + ' ' + (p.aliases || []).join(' ')).toLowerCase().includes(q))
    bar.replaceChildren(pick(Object.entries(kinds).map(([k, [t, f]]) => [k, `${t} ${all.filter(f).length}`]), filter.lib, k => { filter.lib = k; drawRows() }, 'State'))
    body.replaceChildren(...hits.slice(0, 200).map(p => h('tr', {}, h('td', {}, link(p), h('small', {}, `${nice(p.project)}, ${areaOf(p)}${p.source === 'team' ? '. From your team' : ''}${p.drift?.length ? '. Files changed since' : ''}`)), h('td', {}, tag(status(p))), h('td', {}, cmd(p.verify)), h('td', { class: 'n' }, p.kept.length), h('td', { class: 'n' }, p.recalled ? `${p.passes} of ${p.recalled}` : ''), h('td', { class: 'n soft' }, ago(p.updated)))))
    none.textContent = hits.length ? hits.length > 200 ? 'The newest 200 are shown. Search to find the others.' : '' : 'No procedure matches. Try a file name, or fewer words.'
  }
  drawRows()
  return [top('Library', 'Each one is a way that worked, with the command that proved it.'), h('div', { class: 'tools' }, h('input', { type: 'search', 'aria-label': 'Search by task, alias, file or command', placeholder: 'Search by task, alias, file or command', value: filter.text, oninput: e => { filter.text = e.target.value; drawRows() } }), bar), h('div', { class: 'wide' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Task'), h('th', {}, 'State'), h('th', {}, 'Proof'), h('th', { class: 'n' }, 'Steps'), h('th', { class: 'n' }, 'Passed again'), h('th', { class: 'n' }, 'Last used'))), body)), none]
}
function runsPage() {
  const kinds = { all: ['All', () => true], memory: ['Used memory', r => r.arm === 'memory' || r.arm === 'plan'], passed: ['Passed', r => r.outcome === 'passed'], failed: ['Failed', r => r.outcome === 'failed'], unknown: ['No proof', r => r.outcome === 'unknown'] }, body = h('tbody'), bar = h('div'), all = mine(S.runs)
  const drawRows = () => {
    bar.replaceChildren(pick(Object.entries(kinds).map(([k, [t, f]]) => [k, `${t} ${all.filter(f).length}`]), filter.run, k => { filter.run = k; drawRows() }, 'Result'))
    body.replaceChildren(...all.filter(kinds[filter.run][1]).slice(0, 300).map(r => { const s = r.saved?.calls; return h('tr', {}, h('td', {}, h('a', { href: toRun(r) }, r.task), h('small', {}, r.refused ? `Not stored. ${r.refused}` : nice(r.project))), h('td', {}, tag(RESULT[r.outcome])), h('td', {}, r.arm && h('span', { class: r.arm === 'held back' ? 'soft' : 'glow' }, GIVEN[r.arm] || r.arm)), h('td', { class: 'n' }, r.calls), h('td', { class: 'n' + (s < 0 ? ' bad' : '') }, s ? `${Math.abs(Math.round(s * 10) / 10)} ${s > 0 ? 'fewer' : 'more'}` : ''), h('td', { class: 'n' }, r.tokens ? MEASURES.tokens[1](r.tokens) : ''), h('td', { class: 'n' }, r.cost !== null ? '$' + r.cost.toFixed(2) : ''), h('td', { class: 'n soft' }, ago(r.ended))) }))
  }
  drawRows()
  return [top('Runs', 'Every recorded task, also those that were not worth keeping.', all.length > 300 && ' The newest 300 are listed.'), h('div', { class: 'tools' }, bar), h('div', { class: 'wide' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Task'), h('th', {}, 'Result'), h('th', {}, 'Memory'), h('th', { class: 'n' }, 'Calls'), h('th', { class: 'n' }, 'Against usual'), h('th', { class: 'n' }, 'Tokens'), h('th', { class: 'n' }, 'Cost'), h('th', { class: 'n' }, 'When'))), body))]
}
async function runPage(id) {
  const r = await api('/api/run', { id }), p = S.procedures.find(p => p.id === r.procedure_id), from = S.procedures.find(p => p.id === r.recalled_id)
  return [h('a', { class: 'back', href: '#/runs' }, 'All runs'), top(r.task, r.refused ? `Not stored. ${r.refused}` : 'The way this run found was stored.'), h('div', { class: 'two wideleft' }, replay(r), h('div', {}, facts([['Result', tag(RESULT[r.outcome])], ['Stored as', p ? link(p) : 'Not stored'], ['Memory', from ? [r.arm === 'held back' ? 'Held back: ' : 'Used: ', link(from), h('p', { class: 'soft' }, r.recall_reason)] : 'No match'], ['Harness', harnessLabel(r.harness) || 'Not known'], ['Tool calls', String(r.calls)], r.tokens && ['Tokens', r.tokens.toLocaleString()], r.cost !== null && ['Cost', '$' + r.cost.toFixed(3)], r.started && ['Time', `${Math.max(1, Math.round((r.ended - r.started) / 6e4))} min`], ['Model', r.model || 'Not known'], ['Project', nice(r.project)], ['Date', date(r.ended)]])))]
}

async function procedurePage(id) {
  const p = S.procedures.find(p => p.id === id)
  if (!p) return [top('This procedure no longer exists', 'It was removed, or its task was recorded again in a better way.'), h('a', { class: 'button', href: '#/procedures' }, 'Open the library')]
  const run = await api('/api/run', { id: p.sourceRun }).catch(() => ({ steps: p.kept })), later = S.runs.filter(r => r.recalled_id === id), others = S.procedures.filter(q => q.id !== id && q.taskKey === p.taskKey && q.project === p.project), clean = run.steps.filter(s => s.ok === true).length, cut = run.steps.filter(s => !s.kept).length
  const stat = (n, t) => h('div', {}, h('dt', {}, t), h('dd', {}, n)), file = (p.skill.match(/^name: (.+)$/m) || [])[1] || 'procedure'
  const box = h('dialog', { class: 'ask-first' }, h('h2', {}, 'Remove this procedure?'), h('p', {}, 'Your agent will no longer get it. The runs stay in the list. This cannot be undone.'), h('div', { class: 'row' }, h('button', { class: 'danger', onclick: async () => { try { await api('/api/remove', { id }); box.close(); toast('Removed'); location.hash = '#/procedures'; await refresh({ force: true }) } catch (e) { toast(e.message) } } }, 'Remove'), h('button', { onclick: () => box.close() }, 'Keep')))
  const save = () => { const a = h('a', { href: URL.createObjectURL(new Blob([p.skill], { type: 'text/markdown' })), download: 'SKILL.md' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); toast(`Saved. Put it in .claude/skills/${file}/SKILL.md`) }
  const text = h('textarea', { id: 'note', maxlength: 300, rows: 3, placeholder: 'For example: stop the worker first.' }); text.value = p.note
  const noteBox = p.source === 'team' ? h('p', p.note ? { class: 'said' } : { class: 'soft' }, p.note || 'Your team shares this one. Add a note in its file.') : h('form', { class: 'noting', onsubmit: e => { e.preventDefault(); act(async () => { await api('/api/note', { id, text: text.value }); toast(text.value.trim() ? 'Note saved' : 'Note removed') }) } }, h('label', { for: 'note', class: 'soft' }, 'One sentence that your agent gets with this procedure.'), text, h('button', {}, 'Save note'))

  // Aliases & tags editor
  let curAliases = [...(p.aliases || [])]
  const aliasWrap = h('div', { class: 'alias-box' })
  const saveAliases = async list => {
    try {
      const r = await api('/api/aliases', { id, aliases: list })
      curAliases = r.aliases || []
      p.aliases = curAliases
      drawAliases()
      toast(curAliases.length ? 'Aliases saved' : 'Aliases cleared')
    } catch (e) { toast(e.message) }
  }
  const drawAliases = () => {
    const chips = curAliases.length > 0 && h('div', { class: 'chips' }, curAliases.map(a => h('span', { class: 'chip' }, a, p.source !== 'team' && h('button', { type: 'button', 'aria-label': `Remove alias ${a}`, onclick: () => saveAliases(curAliases.filter(x => x !== a)) }, '×'))))
    if (p.source === 'team') {
      aliasWrap.replaceChildren(chips || h('p', { class: 'soft' }, 'Your team shares this one. Add aliases in its file.'))
      return
    }
    const inp = h('input', { id: 'aliases-input', type: 'text', placeholder: 'Add search synonyms, comma-separated' })
    const addForm = h('form', { class: 'alias-form', onsubmit: e => {
      e.preventDefault()
      const extra = inp.value.split(/[,\n]+/).map(s => s.trim()).filter(Boolean)
      if (!extra.length) return
      const merged = [...new Set([...curAliases, ...extra])]
      saveAliases(merged)
    } }, h('label', { for: 'aliases-input', class: 'hide' }, 'Aliases'), inp, h('button', {}, 'Add'))
    aliasWrap.replaceChildren(h('p', { class: 'soft' }, 'Extra phrases that help recall find this procedure.'), chips, addForm)
  }
  drawAliases()

  // Drift banner with line deltas, expandable commit subjects, and inline Re-check button
  const driftWrap = h('div')
  const recheckDrift = async () => {
    try {
      const { drift } = await api('/api/drift', { id })
      p.drift = drift
      drawDrift()
      toast(drift.length ? `Drift checked: ${count(drift.length, 'file')} changed` : 'No file changes since proof')
    } catch (e) { toast(e.message) }
  }
  const drawDrift = () => {
    const ds = p.drift || []
    if (!ds.length) { driftWrap.replaceChildren(); return }
    const subjects = ds.flatMap(d => (d.subjects || []).map(s => ({ file: d.file, subject: s })))
    driftWrap.replaceChildren(h('div', { class: 'warn' },
      h('div', { class: 'warn-head' },
        h('p', {},
          h('strong', {}, 'The code has moved on. '),
          ds.map((d, i) => [
            i ? ', ' : '',
            cmd(d.file),
            ` changed in ${count(d.commits, 'commit')}`,
            (d.added || d.deleted) ? h('span', { class: 'delta n' }, ` (+${d.added || 0}/−${d.deleted || 0} lines)`) : '',
          ]),
          ' since this was proved. Your agent is told to read it again first.',
        ),
        h('button', { type: 'button', onclick: recheckDrift }, 'Re-check drift'),
      ),
      subjects.length > 0 && h('details', { class: 'drift-commits' },
        h('summary', {}, `Recent commits (${subjects.length})`),
        h('ul', {}, subjects.map(s => h('li', {}, cmd(s.file), ' ', s.subject))),
      ),
    ))
  }
  drawDrift()

  const give = () => act(async () => { const { file } = await api('/api/share', { id }); toast(`Written to ${file}. Read it, then commit it.`) })
  const versus = h('div'), against = q => versus.replaceChildren(others.length > 1 ? pick(others.map((o, i) => [o.id, `Way ${i + 2}`]), q.id, k => against(others.find(o => o.id === k)), 'Compare with') : '', compare(p, q))
  if (others.length) against(others[0])
  const hl = harnessLabel(p.harness)
  return [
    h('a', { class: 'back', href: '#/procedures' }, 'Library'),
    h('div', { class: 'top split' },
      h('div', {},
        h('div', { class: 'row' }, tag(status(p)), hl && h('span', { class: 'badge' }, hl), h('span', { class: 'soft' }, `${nice(p.project)}, ${areaOf(p)}`)),
        h('h1', {}, p.title),
      ),
      h('div', { class: 'row' },
        marks(p),
        p.source !== 'team' && h('button', { onclick: give }, 'Share with team'),
        h('button', { onclick: save }, 'Export as skill'),
        p.agentsBullet && h('button', { onclick: () => copy(p.agentsBullet, 'Copied for AGENTS.md') }, 'Copy for AGENTS.md'),
        h('button', { onclick: () => { chosen = id; answer = null; location.hash = '#/' } }, 'Show on map'),
        p.source !== 'team' && h('button', { onclick: () => box.showModal() }, 'Remove'),
      ),
    ),
    driftWrap,
    h('dl', { class: 'stats' }, stat(p.recalled, 'Handed over'), stat(p.recalled ? `${p.passes} of ${p.recalled}` : 'None yet', 'Passed again'), stat(`${clean} of ${run.steps.length}`, 'Calls that worked'), stat(cut, 'Calls cut'), stat(p.tokens, 'Tokens to hand over')),
    h('div', { class: 'two wideleft' },
      h('div', {}, part('How it was done', replay(run)), others.length > 0 && part('Compared with another way', h('p', { class: 'soft' }, 'Only one way is handed over: a pinned one first, then the most trusted, then the shortest.'), versus)),
      h('div', {},
        part('Your agent gets this', h('pre', { class: 'lit' }, p.text), h('button', { onclick: () => copy(p.text) }, 'Copy')),
        part('Your note', noteBox),
        part('Aliases and tags', aliasWrap),
        part('Why it was kept',
          h('p', {}, p.retired || (p.proof === 'strong' ? 'A check passed after the change.' : p.proven ? 'The proof was weak, but it has worked again since.' : 'It is waiting. The proof is weak, and it has worked only once.')),
          p.proofNote && h('p', { class: 'soft' }, p.proofNote),
          facts([
            ['Proof', cmd(p.verify)],
            ['Changes', p.writes.length ? p.writes.map(f => h('div', {}, cmd(f), p.missing.includes(f) && h('small', { class: 'bad' }, 'missing'))) : 'No files'],
            p.avoid.length > 0 && ['Never worked', p.avoid.map(c => h('div', {}, cmd(c)))],
            ['Needs first', p.needs.length ? p.needs.map(f => h('div', {}, cmd(f))) : 'Nothing'],
            ['Learned', date(p.created), ' ', h('button', { type: 'button', class: 'inline-btn', onclick: recheckDrift }, 'Check drift')],
          ]),
        ),
        part('How a task can find it', facts([['Name', `By ${count(new Set([...p.writes, ...p.needs]).size, 'file name')} or the proving command`], ['Words', curAliases.length ? `By title and ${count(curAliases.length, 'alias', 'aliases')}` : 'By the words in its title'], ['Meaning', p.hasMeaning ? 'By similar meaning, with at least one shared word' : 'Not yet. Run “roadbook model”.']])),
        part('Later runs', later.length ? h('ul', { class: 'list' }, later.slice(0, 10).map(r => h('li', {}, h('a', { href: toRun(r) }, `${RESULT[r.outcome][1]} in ${count(r.calls, 'call')}`), h('small', {}, `${r.arm === 'held back' ? 'Memory held back' : 'Used memory'}, ${ago(r.ended)}`)))) : h('p', { class: 'soft' }, 'It has not been used yet.')),
      ),
    ),
    box,
  ]
}

/* ---------- Lessons and team ---------- */
async function lessonsPage() {
  const d = await api('/api/lessons'), items = mine(d.items), hazards = mine(S.hazards), patterns = mine(S.patterns)
  const cut = d.causes.reduce((n, c) => n + c[1], 0), max = Math.max(1, ...d.causes.map(c => c[1]))
  const kinds = { fails: ['Never works', 'These commands failed in several runs, and never worked.'], search: ['Searched again and again', 'Different runs searched for the same thing, and mostly opened the same file next.'], open: ['Read for many tasks', 'Many different tasks open these files, and never change them.'] }
  const block = xs => xs.map(i => '- ' + i.line).join('\n')
  const totalCount = hazards.length + items.length
  const leftCol = h('div'), bar = h('div')

  const drawContent = () => {
    bar.replaceChildren(pick([['all', `All ${totalCount}`], ['hazards', `Hazards ${hazards.length}`], ['dead', `Dead ends ${items.length}`]], filter.lesson, k => { filter.lesson = k; drawContent() }, 'Show'))
    const sections = []
    if (filter.lesson !== 'dead') {
      sections.push(part('Hazards (Error → Verified fix)',
        hazards.length ? [
          h('p', { class: 'soft' }, 'When a command fails with a known error, Roadbook hands the proven fix straight to your agent.'),
          h('ul', { class: 'hazards' }, hazards.map(hz => h('li', { class: 'hazard-card' },
            h('div', { class: 'hazard-head' },
              hz.errorCode && h('span', { class: 'badge bad' }, hz.errorCode),
              cmd(hz.errorSig),
            ),
            hz.failedCmd && h('p', { class: 'soft' }, 'Failed command: ', cmd(hz.failedCmd)),
            h('p', { class: 'hazard-fix' }, h('strong', {}, 'Fix: '), formatHazardSteps(hz.fixSteps)),
            hz.verify && h('p', { class: 'soft' }, 'Proved by ', cmd(hz.verify)),
            h('div', { class: 'hazard-foot' },
              h('small', {}, `${nice(hz.project)} · seen ${count(hz.seen, 'time')} · recalled ${count(hz.recalled, 'time')} · ${ago(hz.updated)}`),
              h('div', { class: 'row' },
                h('button', { type: 'button', onclick: () => copy(hazardBullet(hz), 'Copied for CLAUDE.md') }, 'Copy for CLAUDE.md'),
                h('button', { type: 'button', onclick: () => act(async () => { await api('/api/hazard-remove', { id: hz.id }); toast('Hazard removed') }) }, 'Remove'),
              ),
            ),
          ))),
        ] : h('p', { class: 'soft' }, 'No error recoveries recorded yet. When an agent hits a failure, fixes it, and passes the check, the recovery appears here.'),
      ))
    }
    if (filter.lesson !== 'hazards') {
      const deadParts = Object.entries(kinds).map(([k, [t, about]]) => {
        const xs = items.filter(i => i.kind === k)
        return xs.length > 0 && part(t, h('p', { class: 'soft' }, about), h('ul', { class: 'lines' }, xs.slice(0, 12).map(i => h('li', {}, h('code', {}, i.line), h('small', {}, `${nice(i.project)}. ${count(i.runs, 'run')}, ${count(i.calls, 'call')}${i.kind === 'open' ? `, ${count(i.tasks, 'different task')}` : ''}`), h('button', { onclick: () => copy(i.line) }, 'Copy')))))
      }).filter(Boolean)
      sections.push(...(deadParts.length ? deadParts : [part('Dead ends', h('p', { class: 'soft' }, 'No dead end has come back yet.'))]))
    }
    leftCol.replaceChildren(...sections)
  }
  drawContent()

  const copyAllText = [
    ...hazards.map(hazardBullet),
    ...items.map(i => '- ' + i.line),
  ].join('\n')

  return [
    h('div', { class: 'top split' },
      h('div', {},
        h('h1', {}, hazards.length && items.length ? `${count(hazards.length, 'hazard')} and ${count(items.length, 'dead end')}` : hazards.length ? `${count(hazards.length, 'hazard')} worth keeping` : items.length ? `${count(items.length, 'dead end')} worth writing down` : 'No hazards or dead ends yet'),
        h('p', {}, totalCount ? 'Errors your agents already solved, and dead ends they hit more than once. Put the lines in CLAUDE.md or AGENTS.md, or let hooks surface hazards automatically.' : 'When runs recover from an error or repeat a failed command or search, they appear here.'),
      ),
      totalCount > 0 && h('button', { class: 'main', onclick: () => copy(copyAllText || block(items), 'Copied. Paste it into CLAUDE.md') }, 'Copy all lines'),
    ),
    h('div', { class: 'tools' }, bar),
    h('div', { class: 'two wideleft' },
      leftCol,
      h('div', {},
        patterns.length > 0 && part('Crystallized patterns',
          h('p', { class: 'soft' }, 'Recurring workflow shapes shared across multiple proven procedures.'),
          h('ul', { class: 'list patterns' }, patterns.slice(0, 8).map(pt => h('li', {},
            h('div', {}, cmd(pt.slots.join(', '))),
            h('small', {}, `${nice(pt.project)} · ${count(pt.count, 'procedure')} · proved by `, cmd(pt.verify)),
            pt.examples?.length > 0 && h('div', { class: 'pattern-ex' }, pt.examples.map((ex, i) => [i ? ' · ' : '', h('a', { href: to(ex) }, ex.title)])),
          ))),
        ),
        part('Where calls go',
          h('p', {}, `${Math.round(cut / Math.max(1, d.calls) * 100)}% of ${d.calls.toLocaleString()} calls were not needed for the result.`),
          h('dl', { class: 'causes' }, d.causes.map(([n, c]) => [h('dt', {}, n), h('dd', {}, h('i', { style: `width:${c / max * 100}%` }), h('span', { class: 'n' }, c.toLocaleString()))])),
          h('p', { class: 'soft' }, 'All projects together. Searching is normal in a first run. It is waste when the same task comes back.'),
        ),
      ),
    ),
  ]
}

function teamPage() {
  const shared = S.procedures.filter(p => p.source === 'team'), rows = S.team.filter(t => !project || t.project === project).sort((a, b) => b.files - a.files)
  const change = (t, yes) => act(async () => { await api('/api/trust', { project: t.project, trust: yes }); toast(yes ? 'Trusted. Shared procedures are in use.' : 'No longer used.') })
  return [top('Team', 'Share a procedure as a file in the repository. It is reviewed like code, and your team gets it with the next pull. There is no server.'),
    h('div', { class: 'two wideleft' }, h('div', {}, part('Projects', rows.length ? h('div', { class: 'wide', tabindex: 0, role: 'region', 'aria-label': 'Projects' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Project'), h('th', { class: 'n' }, 'Shared files'), h('th', { class: 'n' }, 'In use'), h('th', {}, 'Trust'))), h('tbody', {}, rows.map(t => h('tr', {}, h('td', {}, nice(t.project), h('small', {}, t.root)), h('td', { class: 'n' }, t.files), h('td', { class: 'n' }, t.inUse), h('td', {}, !t.allowed ? 'Off by your administrator' : h('button', { onclick: () => change(t, !t.trusted) }, t.trusted ? 'Stop trusting' : 'Trust'))))))) : h('p', { class: 'soft' }, 'No project folder is on this computer yet.')),
      part('From your team', shared.length ? h('ul', { class: 'list' }, shared.map(p => h('li', {}, link(p), h('small', {}, `${nice(p.project)}. ${p.recalled ? `${p.passes} of ${p.recalled} passed here` : 'Not used here yet'}`)))) : h('p', { class: 'soft' }, 'Nothing yet. Open a procedure and choose “Share with team”.'))),
      h('div', {}, part('How it works', h('ol', { class: 'way' }, [['Share', 'writes .roadbook/shared/<name>.json'], ['Commit', 'and let someone review it'], ['Pull', 'on another computer'], ['Trust', 'once for each project']].map(([a, b], i) => h('li', { class: i === 3 ? 'end' : '' }, h('span', {}, a), b)))), part('Before you trust', h('p', {}, 'A shared file puts text in front of your agent. Trust a project only if you know who can change it. New files that arrive later are used too, so review them like code.'), h('p', { class: 'soft' }, 'Each computer keeps its own results. A shared way that fails for you is retired for you.'))))]
}

/* ---------- Connect and guide ---------- */
let mcpTab = 'tools'
const HARNESS_META = {
  'claude-code': { cmd: 'roadbook start', snippetKey: 'claude', about: 'Records each finished turn, recalls before each prompt, and catches command failures via PostToolUseFailure.' },
  codex: { cmd: 'roadbook connect codex', snippetKey: 'codex', about: 'Installs Codex CLI hooks for prompt recall, failure recovery, and session learning.' },
  cursor: { cmd: 'roadbook connect cursor', snippetKey: 'cursor', about: 'Installs Cursor hooks for beforeSubmitPrompt, file edits, shell checks, and stop.' },
  opencode: { cmd: 'roadbook connect opencode', snippetKey: 'opencode', about: 'Registers Roadbook as a local MCP server in OpenCode, with session backfill support.' },
}

function tryMcpTool(name) {
  if (name === 'roadbook_lessons') { location.hash = '#/lessons'; return }
  if (name === 'roadbook_list' || name === 'roadbook_show') { location.hash = '#/procedures'; return }
  asked.mode = name === 'roadbook_plan' ? 'plan' : name === 'roadbook_recover' ? 'error' : 'recall'
  if (name === 'roadbook_context') asked.filesOpen = true
  location.hash = '#/'
  draw().then(() => { if (stage) { stage.drawMode(); stage.box.focus() } })
}

function connectPage() {
  const text = { on: 'Learns from finished tasks, and hands them back.', 'read-only': 'Hands back what it knows, but learns nothing new.', off: 'Neither learns nor recalls. Stored data is kept.' }
  const runCounts = new Map()
  for (const r of S.runs) runCounts.set(r.harness, (runCounts.get(r.harness) || 0) + 1)
  const harnesses = S.harnesses || [
    { id: 'claude-code', label: 'Claude Code', installed: true, hooked: S.hooks, mcpConfigured: false, sessionsFound: 0 },
    { id: 'codex', label: 'Codex CLI', installed: false, hooked: false, mcpConfigured: false, sessionsFound: 0 },
    { id: 'cursor', label: 'Cursor', installed: false, hooked: false, mcpConfigured: false, sessionsFound: 0 },
    { id: 'opencode', label: 'OpenCode', installed: false, hooked: false, mcpConfigured: false, sessionsFound: 0 },
  ]
  const harnessState = hr => {
    if (hr.hooked && hr.mcpConfigured) return tag(['good', 'Hooks and MCP'])
    if (hr.hooked) return tag(['good', 'Connected'])
    if (hr.mcpConfigured) return tag(['good', 'MCP connected'])
    if (hr.installed) return tag(['weak', 'Not connected'])
    return tag(['off', 'Not installed'])
  }
  const harnessCard = hr => {
    const meta = HARNESS_META[hr.id] || { cmd: 'roadbook agents-md >> AGENTS.md', snippetKey: '', about: 'Connect with CLI or MCP.' }
    const runs = runCounts.get(hr.id) || 0
    const snippet = meta.snippetKey && S.snippets?.[meta.snippetKey]
    return h('section', { class: 'agent' },
      h('div', {},
        h('div', { class: 'row' }, h('h2', {}, hr.label), harnessState(hr)),
        h('p', { class: 'soft' }, meta.about),
        h('small', {}, `${count(runs, 'run')} recorded${hr.sessionsFound ? ` · ${count(hr.sessionsFound, 'session')} on disk` : ''}`),
      ),
      h('div', { class: 'agent-code' },
        copyBox(meta.cmd),
        snippet && h('details', { class: 'snippet' }, h('summary', {}, 'MCP config'), copyBox(snippet)),
      ),
    )
  }

  // Interactive MCP Inspector
  const mcp = S.mcp || { tools: [], resources: [], resourceTemplates: [], prompts: [] }
  const allResources = [...(mcp.resources || []), ...(mcp.resourceTemplates || [])]
  const mcpWrap = h('div', { class: 'mcp-inspector' })
  const drawMcp = () => {
    const bar = pick([
      ['tools', `Tools (${mcp.tools.length})`],
      ['resources', `Resources (${allResources.length})`],
      ['prompts', `Prompts (${mcp.prompts.length})`],
    ], mcpTab, k => { mcpTab = k; drawMcp() }, 'MCP capabilities')
    let list
    if (mcpTab === 'tools') {
      list = h('ul', { class: 'mcp-list' }, mcp.tools.map(t => {
        const req = t.inputSchema?.required || [], props = Object.keys(t.inputSchema?.properties || {})
        return h('li', {},
          h('div', {},
            h('div', { class: 'row' }, cmd(t.name), props.length > 0 && h('small', {}, props.map(k => (req.includes(k) ? k : `${k}?`)).join(', '))),
            h('p', { class: 'soft' }, t.description),
          ),
          h('button', { type: 'button', onclick: () => tryMcpTool(t.name) }, 'Try'),
        )
      }))
    } else if (mcpTab === 'resources') {
      list = h('ul', { class: 'mcp-list' }, allResources.map(r => h('li', {},
        h('div', {},
          h('div', { class: 'row' }, cmd(r.uri || r.uriTemplate), h('span', { class: 'badge' }, r.mimeType || 'text/plain')),
          h('p', { class: 'soft' }, r.description),
        ),
      )))
    } else {
      list = h('ul', { class: 'mcp-list' }, mcp.prompts.map(pr => h('li', {},
        h('div', {},
          h('div', { class: 'row' }, cmd(pr.name), (pr.arguments || []).length > 0 && h('small', {}, pr.arguments.map(a => (a.required ? a.name : `${a.name}?`)).join(', '))),
          h('p', { class: 'soft' }, pr.description),
        ),
      )))
    }
    mcpWrap.replaceChildren(bar, list)
  }
  drawMcp()

  const seen = [...Map.groupBy(S.runs, r => r.harness)].map(([n, rs]) => [harnessLabel(n) || n, `${count(rs.length, 'run')}, last ${ago(rs[0].ended)}`])
  return [
    top('Connect', 'Any agent that can run a command or speak MCP can use this memory. There is no account.'),
    h('div', { class: 'two wideleft' },
      h('div', {},
        harnesses.map(harnessCard),
        h('section', { class: 'agent' },
          h('div', {}, h('h2', {}, 'Your own agent'), h('p', { class: 'soft' }, 'Send one finished run while the dashboard is open, or append instructions to AGENTS.md.')),
          h('div', { class: 'agent-code' },
            copyBox(`curl ${location.origin}/v1/ingest \\\n  -H "Authorization: Bearer $(roadbook key)" \\\n  -H 'content-type: application/json' -d '{\n  "session_id": "run-1",\n  "task_description": "Rotate the TLS certificate",\n  "cwd": "/path/to/project",\n  "tool_calls": [{"name": "shell",\n    "input": {"command": "certbot renew"},\n    "result": {"ok": true}}]}'`),
          ),
        ),
        part('MCP inspector', h('p', { class: 'soft' }, 'Read-only stdio server (', cmd('roadbook mcp'), '). Tools, resources, and prompts exposed to connected MCP clients.'), mcpWrap),
      ),
      h('div', {},
        part('Memory', pick([['on', 'Learn and recall'], ['read-only', 'Recall only'], ['off', 'Off']], S.consent, k => act(() => api('/api/consent', { consent: k })), 'Memory'), h('p', { class: 'soft' }, text[S.consent]), S.policy.managed && h('p', {}, S.policy.problem || `Your administrator set rules. “${{ on: 'Learn and recall', 'read-only': 'Recall only', off: 'Off' }[S.policy.learning]}” is the most you can choose.`)),
        part('Agents seen', seen.length ? facts(seen) : h('p', { class: 'soft' }, 'None yet.')),
        part('What is stored', h('p', {}, 'The first line of the task, tool names, file paths, commands, and whether each call worked.'), h('p', {}, 'File contents, command output and the conversation are never stored. Nothing is sent anywhere.'), facts([['Stored in', cmd(S.home)], ['Kept for', S.retention ? count(S.retention, 'day') : 'No limit'], ['Excluded', [...S.exclude, ...S.policy.exclude].length ? [...S.exclude, ...S.policy.exclude].map(f => h('div', {}, cmd(f))) : 'No folder']])),
        part('Recent changes', S.audit.length ? h('ul', { class: 'list' }, S.audit.slice(0, 8).map(a => h('li', {}, a.detail ? `${a.action}: ${a.detail}` : a.action, h('small', {}, ago(a.at))))) : h('p', { class: 'soft' }, 'None yet.')),
      ),
    ),
  ]
}

function howPage() {
  const li = (t, ...k) => h('li', {}, h('h2', {}, t), k.map(x => h('p', {}, x))), ref = (t, u, d) => h('li', {}, h('a', { href: u, rel: 'noreferrer', target: '_blank' }, t), h('small', {}, d))
  return [top('How it works', 'Agents forget how they did things, so they search for the same files and make the same mistakes. Roadbook keeps the way that worked.'), h('div', { class: 'two wideleft' }, h('ol', { class: 'stages' },
    li('Record', 'When a turn ends, Roadbook reads the tool calls from the session file. It keeps the tool, the file or command, and whether it worked.'), li('Clean', 'Passwords, keys, email addresses and your home folder name are removed before anything is saved.'), li('Cut the dead ends', 'Fixed rules remove failed calls, searches, repeats, and everything after the final proof. No AI model is used, so the same run always gives the same result.'), li('Ask for proof', 'A run is kept only if something changed and a command then succeeded. A test or build is strong proof. Anything else must work a second time.'), li('Match', 'A new task is compared by exact name, by shared words, by aliases, by active git files, and by meaning. Meaning alone is never enough, because “fix the auth test” and “fix the payment test” look alike to a model.'), li('Hand over, or stay silent', 'The agent gets at most one procedure, marked as reference data. If nothing is close enough, it gets nothing.'), li('Learn from the result', `After ${S.rules.minUses} later runs, a procedure that failed more than it passed is retired.`), li('Compare honestly', `${Math.round(S.holdout * 100)}% of matches are held back on purpose, to show how the task goes without help.`)),
    h('div', {}, part('Reading the map', h('p', {}, 'Each point is one procedure. Points in the same folder form an area, a soft line joins two that touch the same file, and a road with a chevron shows that one creates a file another needs. Dashed rings mark drifted code.'), h('p', {}, 'When you ask for a task, an amber road leads to what your agent would get. Dotted lines lead to places that were compared but not chosen.')),
      part('Limits in use', facts([['Shared words', String(S.rules.lexicalUse)], ['Meaning, with a shared word', String(S.rules.semanticWithWord)], ['Runs before retiring', String(S.rules.minUses)]])),
      part('Where the ideas come from', h('ul', { class: 'list' }, ref('Memorable', 'https://www.memorable.sh/whitepaper', 'The product that inspired this one. Roadbook is separate and not connected to it.'), ref('Agent Workflow Memory', 'https://arxiv.org/abs/2409.07429', 'Rules can extract workflows as well as a model.'), ref('Reciprocal Rank Fusion', 'https://research.google/pubs/pub36196/', 'How the rankings are combined.'), ref('Memory management in LLM agents', 'https://arxiv.org/abs/2505.16067', 'Storing everything hurts.'), ref('More Skills, Worse Agents?', 'https://arxiv.org/abs/2605.24050', 'Silence is a valid answer.'), ref('MINJA', 'https://arxiv.org/abs/2503.03704', 'Memory can be attacked, so it is treated as data.')))))]
}

/* ---------- Find anything & keyboard shortcuts ---------- */
function runAsk(mode, text) {
  asked.mode = mode
  location.hash = '#/'
  draw().then(() => { if (stage) { stage.drawMode(); stage.box.value = text; ask() } })
}

function openMenu() {
  const menu = $('#menu'); if (menu.open) return menu.close()
  const list = h('ul', { id: 'found', role: 'listbox', 'aria-label': 'Results' }); let rows = [], at = 0
  const go = r => { menu.close(); if (r) r.run() }
  const mark = () => [...list.children].forEach((e, i) => { e.setAttribute('aria-selected', String(i === at)); if (i === at) { e.scrollIntoView({ block: 'nearest' }); box.setAttribute('aria-activedescendant', e.id) } })
  const search = () => {
    const raw = box.value.trim(), q = raw.toLowerCase(), has = t => !q || q.split(/\s+/).every(w => t.toLowerCase().includes(w)), move = href => () => { location.hash = href }
    rows = [
      raw && ['Ask memory', raw, () => runAsk('recall', raw)],
      raw && ['Build plan', raw, () => runAsk('plan', raw)],
      raw && ['Match error', raw, () => runAsk('error', raw)],
      has('toggle recall heat elevation depth map') && ['Action', mapElevation === 'heat' ? 'Switch map to depth elevation' : 'Toggle recall heat on map', () => { mapElevation = mapElevation === 'heat' ? 'depth' : 'heat'; location.hash = '#/'; draw() }],
      ...PAGES.filter(([, t]) => has(t)).map(([k, t]) => ['Page', t, move('#/' + k)]),
      ...mine(S.procedures).filter(p => has(p.title + ' ' + p.writes.join(' ') + ' ' + p.verify + ' ' + (p.aliases || []).join(' '))).slice(0, q ? 12 : 5).map(p => ['Procedure', p.title, move(to(p))]),
      ...mine(S.hazards).filter(hz => has(`${hz.errorCode} ${hz.errorSig} ${hz.failedCmd} ${hz.verify}`)).slice(0, q ? 6 : 2).map(hz => ['Hazard', hz.errorSig, () => runAsk('error', hz.errorSig)]),
      ...(q ? mine(S.runs).filter(r => has(r.task)).slice(0, 6).map(r => ['Run', `${r.task}, ${ago(r.ended)}`, move(toRun(r))]) : []),
      ...projects().filter(n => n !== project && has('project ' + nice(n))).map(n => ['Project', nice(n), () => setProject(n)]),
    ].filter(Boolean).map(([kind, title, run]) => ({ kind, title, run }))
    at = 0
    list.replaceChildren(...rows.map((r, i) => h('li', { role: 'option', id: 'found-' + i, onclick: () => go(r), onpointermove: () => { if (at !== i) { at = i; mark() } } }, h('span', {}, r.title), h('small', {}, r.kind))))
    mark()
  }
  const box = h('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'found', 'aria-label': 'Find a procedure, hazard, alias, run or page', placeholder: 'Find a procedure, hazard, alias, run or page', autocomplete: 'off', oninput: () => search(), onkeydown: e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % Math.max(1, rows.length); mark() } else if (e.key === 'Enter') { e.preventDefault(); go(rows[at]) } } })
  menu.replaceChildren(box, list); search(); menu.showModal(); box.focus()
}

function openKeys() {
  const dlg = $('#keys'); if (dlg.open) return dlg.close()
  const row = (k, label) => h('div', { class: 'key-row' }, h('kbd', {}, k), h('span', {}, label))
  const group = (title, items) => h('div', { class: 'key-group' }, h('h3', {}, title), items.map(([k, l]) => row(k, l)))
  dlg.replaceChildren(
    h('div', { class: 'keys-head' }, h('h2', {}, 'Keyboard shortcuts'), h('button', { type: 'button', class: 'shut', 'aria-label': 'Close', onclick: () => dlg.close() }, '×')),
    h('div', { class: 'keys-grid' },
      group('General', [[MAC ? '⌘K' : 'Ctrl K', 'Find anything'], ['?', 'Toggle this list'], ['Esc', 'Close drawer or dialog']]),
      group('Map', [['/', 'Ask memory'], ['f', 'Fit map to view']]),
      group('Replay', [['Space', 'Play or stop'], ['← / →', 'Previous or next step']]),
      group('Navigation', [['g m', 'Map'], ['g l', 'Library'], ['g r', 'Runs'], ['g s', 'Savings'], ['g e', 'Lessons'], ['g c', 'Connect']]),
    ),
  )
  dlg.showModal()
}

/* ---------- Shell & Live SSE ---------- */
const views = { '': () => mapPage(), procedures: id => id ? procedurePage(id) : libraryPage(), runs: id => id ? runPage(id) : runsPage(), savings: savingsPage, lessons: lessonsPage, team: teamPage, connect: connectPage, how: howPage }
const projects = () => [...new Set(S.runs.map(r => r.project))].sort()
const where = () => { const [page, id] = location.hash.slice(2).split('/'); return [views[page] ? page : '', id && decodeURIComponent(id)] }
let turn = 0, pendingDraw = false, blurBound = new WeakSet()

async function draw() {
  const [page, id] = where(), mineTurn = ++turn
  $('nav').replaceChildren(...PAGES.map(([k, t]) => h('a', { href: '#/' + k, 'aria-current': k === page ? 'page' : null }, t)))
  document.title = `${PAGES.find(p => p[0] === page)[1]} | Roadbook`
  let kids; try { kids = await views[page](id) } catch (e) { kids = [top('This page could not be shown', e.message)] }
  if (mineTurn !== turn) return // a newer page was opened while this one was loading
  document.body.classList.toggle('on-map', kids[0] === stage?.el)
  if (kids[0] !== stage?.el || !stage.el.isConnected) $('main').replaceChildren(...kids.flat().filter(Boolean))
}
function setProject(n) { project = n; $('#project').value = n; if (stage) close(); draw() }

function deferDrawUntilBlur(el) {
  pendingDraw = true
  if (!el || blurBound.has(el)) return
  blurBound.add(el)
  el.addEventListener('blur', () => {
    setTimeout(() => {
      if (!pendingDraw) return
      if (document.activeElement?.matches('input, textarea, select')) { deferDrawUntilBlur(document.activeElement); return }
      pendingDraw = false
      const y = scrollY; draw().then(() => scrollTo(0, y))
    }, 60)
  }, { once: true })
}

async function refresh({ silent = false, force = false } = {}) {
  const before = S; S = await api('/api/state')
  if (!projects().includes(project)) project = ''
  $('#project').replaceChildren(h('option', { value: '' }, 'All projects'), ...projects().map(n => h('option', { value: n, selected: n === project }, nice(n))))
  if (before && !silent) {
    const known = new Set(before.procedures.map(p => p.id)), fresh = S.procedures.filter(p => !known.has(p.id))
    if (fresh.length) toast(fresh.length === 1 ? `Learned: ${fresh[0].title}` : `Learned ${count(fresh.length, 'procedure')}`, fresh.length === 1 ? to(fresh[0]) : '#/procedures')
  }
  const active = document.activeElement
  const typing = active?.matches('input, textarea, select')
  const busy = !force && (playing || typing || document.querySelector('main dialog[open]'))
  if (busy) {
    // Keep the map live in memory without clobbering focused inputs or open dialogs.
    if (stage?.el.isConnected) {
      const ps = mapProcs()
      map.data(ps, mapEdges(ps))
      stage.drawOverlay()
      drawLeft()
    }
    if (typing) deferDrawUntilBlur(active)
    return
  }
  pendingDraw = false
  const y = scrollY; await draw(); scrollTo(0, y)
}

const live = mode => {
  const el = $('#live')
  const m = mode === 'off' ? 'off' : S?.sample ? 'sample' : mode
  const label = m === 'off' ? 'Server stopped' : m === 'sample' ? 'Sample data' : m === 'poll' ? 'Live (polling)' : 'Live'
  const cls = m === 'off' ? 'bad' : m === 'sample' ? 'sample' : ''
  const title = m === 'off' ? 'Start it again with “roadbook dash”.' : m === 'sample' ? 'These runs are invented. Only the benchmark table is real.' : m === 'poll' ? 'Checking for new runs every few seconds.' : 'Connected live. New runs appear here as they happen.'
  if (el.textContent !== label || el.className !== cls) { el.textContent = label; el.className = cls; el.title = title }
}

let es = null, esErrors = 0, pollTimer = null, refreshTimer = null
function scheduleRefresh(silent = false) {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => { refresh({ silent }).catch(() => {}) }, 120)
}
function stopPoll() { clearTimeout(pollTimer); pollTimer = null }
function startPoll() {
  if (pollTimer) return
  live('poll')
  const tick = async () => {
    try {
      if (!document.hidden && S) {
        const { version } = await api('/api/version')
        live('poll')
        if (version !== S.version) await refresh()
      }
    } catch { live('off') }
    pollTimer = setTimeout(tick, 3000)
  }
  pollTimer = setTimeout(tick, 3000)
}
function connectEvents() {
  if (typeof EventSource === 'undefined') return startPoll()
  es?.close()
  es = new EventSource('/api/events')
  es.onopen = () => { esErrors = 0; stopPoll(); live('sse') }
  es.addEventListener('ready', () => { esErrors = 0; stopPoll(); live('sse') })
  es.addEventListener('recall', e => {
    try {
      const d = JSON.parse(e.data)
      if (d.procedureId) map?.pulse(d.procedureId, 'recall')
      const p = S?.procedures.find(x => x.id === d.procedureId)
      toast(p ? `Recalled: ${p.title}` : `Recalled for: ${d.task || 'task'}`, p ? to(p) : '#/')
    } catch {}
    scheduleRefresh(true)
  })
  es.addEventListener('learned', e => {
    try {
      const d = JSON.parse(e.data)
      if (d.procedureId) map?.pulse(d.procedureId, 'learned')
      toast(`Learned: ${d.title || 'new procedure'}`, d.procedureId ? to({ id: d.procedureId }) : '#/procedures')
    } catch {}
    scheduleRefresh(true)
  })
  es.addEventListener('hazard', e => {
    try {
      const d = JSON.parse(e.data)
      toast(`Hazard: ${d.errorSig || 'recovery matched'}`, '#/lessons')
    } catch {}
    scheduleRefresh(true)
  })
  es.addEventListener('state', () => { scheduleRefresh(false) })
  es.onerror = () => {
    esErrors++
    if (esErrors >= 3) { es.close(); es = null; startPoll() }
    else live('off')
  }
}

$('#find kbd').textContent = MAC ? '⌘K' : 'Ctrl K'
$('#find').addEventListener('click', openMenu)
$('#menu').addEventListener('click', e => { if (e.target === $('#menu')) $('#menu').close() })
$('#keys').addEventListener('click', e => { if (e.target === $('#keys')) $('#keys').close() })
$('#project').addEventListener('change', e => setProject(e.target.value))

let gArmed = 0
const G_ROUTES = { m: '#/', l: '#/procedures', r: '#/runs', s: '#/savings', e: '#/lessons', c: '#/connect' }

addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (S) openMenu(); return }
  if (e.key === 'Escape' && !$('#menu').open && !$('#keys').open && stage && !stage.right.hidden && stage.el.isConnected) { close(); return }
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.target.matches('input, select, textarea') || e.target.isContentEditable) return
  if ($('#menu').open || document.querySelector('main dialog[open]')) return
  if (e.key === '?') { e.preventDefault(); openKeys(); return }
  if ($('#keys').open) return

  const now = Date.now(), key = e.key.toLowerCase()
  if (now - gArmed < 800 && G_ROUTES[key]) { e.preventDefault(); gArmed = 0; location.hash = G_ROUTES[key]; return }
  if (key === 'g') { gArmed = now; return }
  gArmed = 0

  if (e.key === '/' && stage?.el.isConnected) { e.preventDefault(); stage.box.focus(); return }
  if (key === 'f' && stage?.el.isConnected) { e.preventDefault(); map.all(); return }
  if (replayCtrl?.el?.isConnected && !e.target.matches('button, a')) {
    if (e.key === ' ') { e.preventDefault(); replayCtrl.toggle(); return }
    if (e.key === 'ArrowLeft') { e.preventDefault(); replayCtrl.prev(); return }
    if (e.key === 'ArrowRight') { e.preventDefault(); replayCtrl.next(); return }
  }
})

addEventListener('hashchange', async () => { clearInterval(playing); playing = null; replayCtrl = null; await draw(); scrollTo(0, 0); $('main').focus({ preventScroll: true }) })
addEventListener('resize', () => stage && pad())
refresh({ force: true }).then(() => { live('sse'); connectEvents() }, e => $('main').replaceChildren(top(/locked/.test(e.message) ? 'This dashboard is locked' : 'The dashboard lost its server', /locked/.test(e.message) ? e.message : 'Start it again with “roadbook dash”. ' + e.message)))
