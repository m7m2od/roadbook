const $ = s => document.querySelector(s)
/** Builds an element. Text always goes in as text, so stored content can never run as code. */
function h(tag, props, ...kids) {
  const svg = ['svg', 'path', 'rect', 'text', 'g', 'title'].includes(tag), el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : v)
  el.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false && k !== ''))
  return el
}
async function api(url, body) {
  const r = await fetch(url, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const d = await r.json(); if (!r.ok) throw new Error(d.error); return d
}
let S, project = ''
const PAGES = [['', 'Overview'], ['procedures', 'Procedures'], ['try', 'Try a task'], ['map', 'Map'], ['runs', 'Runs'], ['how', 'How it works']]
const mine = xs => xs.filter(x => !project || x.project === project), nice = p => p.replace(/-[0-9a-f]{6}$/, '')
const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`
const date = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const cmd = t => h('code', { class: 'cmd' }, t), sheet = (title, ...kids) => h('section', { class: 'sheet' }, title && h('h2', {}, title), kids)
const top = (title, text) => h('div', { class: 'top' }, h('h1', {}, title), text && h('p', {}, text))
const link = p => h('a', { href: `#/procedures/${encodeURIComponent(p.id)}` }, p.title)
const status = p => p.retired ? ['bad', 'Retired'] : p.missing.length ? ['bad', 'File missing'] : p.proven ? ['good', 'Ready'] : ['', 'Weak proof']
const tag = ([c, t]) => h('span', { class: 'tag ' + c }, t)
const VERB = { read: 'Read', write: 'Changed', check: 'Checked', execute: 'Ran', search: 'Searched', browse: 'Browsed', other: 'Used' }

function trail(steps, whole) {
  const end = steps.findLast(s => s.kept)?.seq ?? 0
  return h('ol', { class: 'trail' }, steps.filter(s => whole || s.kept).map(s => h('li', { class: `${s.kept ? 'kept' : 'cut'} ${s.seq === end ? 'end' : ''} ${end && s.seq > end ? 'past' : ''}` },
    !s.kept && h('svg', { viewBox: '0 0 60 26', 'aria-hidden': 'true' }, h('path', { d: 'M2 2 Q4 14 20 14 H50 M50 6 V22' })),
    h('b', {}, s.seq === end ? 'Proved by' : VERB[s.class]), cmd(s.target || s.tool), s.times > 1 && h('span', { class: 'soft small' }, ` ${s.times} times`),
    s.why && h('span', { class: 'why' }, s.why))))
}
function trailBox(run) {
  const box = h('div'), cut = run.steps.filter(s => !s.kept).length
  const draw = whole => box.replaceChildren(h('div', { class: 'row' }, h('button', { 'aria-pressed': String(whole), onclick: () => draw(true) }, `Whole run (${run.steps.length})`), h('button', { 'aria-pressed': String(!whole), onclick: () => draw(false) }, `Only the way (${run.steps.length - cut})`)), trail(run.steps, whole))
  draw(true); return box
}

const MEASURES = { calls: ['Tool calls', n => Math.round(n * 10) / 10], tokens: ['Tokens', n => Math.round(n).toLocaleString()], cost: ['Cost', n => '$' + n.toFixed(n < 1 ? 3 : 2)], seconds: ['Time', n => n < 90 ? Math.round(n) + ' s' : Math.round(n / 60) + ' min'] }
function savingsBox() {
  const box = h('div')
  const draw = k => {
    const [, show] = MEASURES[k], pairs = S.savings.pairs.filter(p => (!project || S.procedures.find(q => q.id === p.id)?.project === project) && p[k][0] !== null && p[k][1] !== null), max = Math.max(1e-9, ...pairs.flatMap(p => p[k]))
    const a = pairs.reduce((t, p) => t + p[k][0], 0), b = pairs.reduce((t, p) => t + p[k][1], 0)
    box.replaceChildren(h('div', { class: 'row' }, Object.entries(MEASURES).map(([m, [t]]) => h('button', { 'aria-pressed': String(m === k), onclick: () => draw(m) }, t))), h('br'),
      ...(pairs.length ? [h('p', {}, h('strong', {}, `${Math.abs(Math.round((b - a) / a * 100))}% ${b <= a ? 'less' : 'more'} with memory`), `, over ${count(pairs.length, 'task')} done both ways.`),
        ...pairs.map(p => h('div', { class: 'pair' }, h('h3', {}, h('a', { href: `#/procedures/${encodeURIComponent(p.id)}` }, p.task)),
          [['Without memory', 0, p.withoutRuns], ['With memory', 1, p.withRuns]].map(([t, i, n]) => h('div', { class: 'bar' + (i ? ' with' : ''), title: `${t}: middle value of ${count(n, 'run')}` }, h('span', {}, t), h('div', {}, h('i', { style: `width:${p[k][i] / max * 65}%` }), `${show(p[k][i])}`, h('span', { class: 'soft small' }, count(n, 'run'))))))),
        h('p', { class: 'soft small' }, 'Middle values of runs that passed. A few runs show a direction, not a proof.')] : [h('p', {}, 'There is nothing to compare yet. A comparison appears when the same task has passed both with and without memory.')]))
  }
  draw('calls'); return box
}

const views = {
  ''() {
    const ps = mine(S.procedures), rs = mine(S.runs), given = rs.filter(r => r.arm), poor = ps.filter(p => p.retired || p.missing.length), refused = rs.filter(r => r.refused)
    if (!rs.length) return [top('No tasks recorded yet'), sheet('Start here', h('p', {}, 'Run these in a terminal. Everything stays on this machine.'), h('pre', {}, 'sikka start      # learn from new Claude Code sessions\nsikka backfill   # learn from old sessions of this project\nsikka demo       # look around with sample data'))]
    return [top(`${count(ps.length, 'way')} learned from ${count(rs.length, 'task')}`, `When a task comes back, your agent gets the way that worked instead of searching for it again.`),
      h('div', { class: 'two' }, h('div', {}, sheet('Does it help?', savingsBox()),
        sheet('Latest matches', given.length ? h('ul', { class: 'list' }, given.slice(0, 8).map(r => h('li', {}, h('a', { href: `#/runs/${encodeURIComponent(r.id)}` }, r.task), ' ', tag(r.arm !== 'held back' ? ['good', 'Handed over'] : ['', 'Held back']), h('div', { class: 'soft small' }, `${date(r.ended)}. Then the run ${{ passed: 'passed', failed: 'failed', unknown: 'ended without proof' }[r.outcome]}.`)))) : h('p', {}, 'No task has matched an earlier one yet.'))),
      h('div', {}, sheet('Memory', consentBox()),
        sheet('Needs attention', poor.length ? h('ul', { class: 'list' }, poor.slice(0, 6).map(p => h('li', {}, link(p), h('div', { class: 'small' }, p.retired || `No longer exists: ${p.missing[0]}`)))) : h('p', {}, 'Nothing. Every stored way can still be used.')),
        sheet('Not stored, and why', refused.length ? [h('ul', { class: 'list' }, refused.slice(0, 5).map(r => h('li', {}, h('a', { href: `#/runs/${encodeURIComponent(r.id)}` }, r.task), h('div', { class: 'soft small' }, r.refused)))), h('a', { href: '#/runs' }, `See all ${refused.length}`)] : h('p', {}, 'Every recorded task was stored.'))))]
  },
  procedures(id) {
    if (id) return procedure(id)
    const list = h('ul', { class: 'list' }), draw = q => { const hits = mine(S.procedures).filter(p => (p.title + p.writes.join(' ') + p.verify).toLowerCase().includes(q.toLowerCase())); list.replaceChildren(...hits.slice(0, 200).map(p => h('li', {}, link(p), ' ', tag(status(p)), h('div', { class: 'soft small' }, `${nice(p.project)}. ${count(p.kept.length, 'step')}. ${p.recalled ? `Handed over ${count(p.recalled, 'time')}: ${p.passes} passed, ${p.fails} failed.` : 'Not handed over yet.'}`))), ...(hits.length ? [] : [h('li', {}, 'No procedure matches.')])) }
    draw('')
    return [top('Procedures', 'Each one is a way that worked, with the command that proved it.'), sheet('', h('label', {}, 'Search by task, file or command ', h('input', { type: 'search', oninput: e => draw(e.target.value) })), h('br'), h('br'), list)]
  },
  try() {
    const out = h('div', { 'aria-live': 'polite' }), box = h('textarea', { id: 'task', placeholder: 'For example: the auth session test is failing again' })
    const run = async plan => {
      if (!box.value.trim()) return box.focus()
      if (plan && !project) return out.replaceChildren(sheet('', h('p', {}, 'A plan needs one project. Choose it at the top of the page.')))
      try { out.replaceChildren(...(plan ? planView(await api('/api/chain', { task: box.value, project })) : recallView(await api('/api/recall', { task: box.value, project })))) } catch (e) { out.replaceChildren(sheet('', h('p', { class: 'bad' }, e.message))) }
    }
    return [top('Try a task', 'Type what you would ask your agent. You see each score, the decision, and the exact text the agent would get. Nothing is recorded.'),
      sheet('', h('form', { class: 'ask', onsubmit: e => { e.preventDefault(); run(false) } }, h('label', { for: 'task' }, 'Task'), box, h('div', { class: 'row' }, h('button', { class: 'main' }, 'Find a match'), h('button', { type: 'button', onclick: () => run(true) }, 'Build a plan')))), out]
  },
  map() {
    const ps = mine(S.procedures), ids = new Set(ps.map(p => p.id)), es = S.edges.filter(e => ids.has(e.from) && ids.has(e.to)), on = ps.filter(p => es.some(e => e.from === p.id || e.to === p.id))
    const depth = {}, visit = (id, seen = []) => depth[id] ??= seen.includes(id) ? 0 : Math.max(0, ...es.filter(e => e.to === id && !seen.includes(e.from)).map(e => visit(e.from, [...seen, id]) + 1))
    on.forEach(p => visit(p.id))
    const cols = [], pos = {}, W = 230, H = 76, GAP = 64
    on.forEach(p => { const c = cols[depth[p.id]] ??= []; pos[p.id] = [depth[p.id] * (W + GAP) + 4, c.length * (H + 60) + 50]; c.push(p) })
    const w = cols.length * (W + GAP) - GAP + 8, ht = Math.max(0, ...cols.map(c => c?.length || 0)) * (H + 60) + 50
    const wrap = t => { const l = ['']; for (const x of t.split(' ')) (l.at(-1) + x).length > 27 ? l.push(x) : l[l.length - 1] += (l.at(-1) ? ' ' : '') + x; return l.length > 3 ? [...l.slice(0, 2), l[2] + '…'] : l }
    return [top('Map', 'A line means that one procedure makes a file that the next one needs. Plans follow these lines.'), sheet('', on.length ? [h('div', { class: 'map' }, h('svg', { width: w, height: ht, viewBox: `0 0 ${w} ${ht}`, role: 'group', 'aria-label': 'Map of procedures' },
      es.map(e => { const [x1, y1] = pos[e.from], [x2, y2] = pos[e.to], a = x1 + W, m = (a + x2) / 2; return h('g', {}, h('title', {}, e.files.join(', ')), h('path', { d: depth[e.to] - depth[e.from] > 1 ? `M${x1 + W / 2} ${y1}V${y1 - 14}Q${x1 + W / 2} ${y1 - 26} ${x1 + W / 2 + 12} ${y1 - 26}H${x2 + W / 2 - 12}Q${x2 + W / 2} ${y1 - 26} ${x2 + W / 2} ${y1 - 14}V${y2}` : `M${a} ${y1 + H / 2}C${m} ${y1 + H / 2} ${m} ${y2 + H / 2} ${x2} ${y2 + H / 2}` })) }),
      on.map(p => { const [x, y] = pos[p.id]; return h('g', {}, svgLink(p, h('rect', { x, y, width: W, height: H, rx: 6 }), wrap(p.title).map((t, i, l) => h('text', { x: x + 14, y: y + H / 2 + 5 + (i - (l.length - 1) / 2) * 18 }, t)))) }))),
      h('h3', {}, 'The same links as a list'), h('div', { class: 'wide' }, h('table', {}, h('tr', {}, ['First', 'makes', 'needed by'].map(t => h('th', {}, t))), es.map(e => h('tr', {}, h('td', {}, link(ps.find(p => p.id === e.from))), h('td', {}, cmd(e.files.join(', '))), h('td', {}, link(ps.find(p => p.id === e.to)))))))] : h('p', {}, 'No links yet. A link appears when one stored task creates a file that a later one reads.')),
      h('p', { class: 'soft' }, `${count(ps.length - on.length, 'procedure')} without links ${ps.length - on.length === 1 ? 'is' : 'are'} not drawn.`)]
  },
  runs(id) {
    if (id) return runPage(id)
    const body = h('tbody'), names = { '': 'All', passed: 'Passed', failed: 'Failed', unknown: 'No proof' }, bar = h('div', { class: 'row' })
    const draw = f => { bar.replaceChildren(...Object.entries(names).map(([k, t]) => h('button', { 'aria-pressed': String(k === f), onclick: () => draw(k) }, `${t} (${mine(S.runs).filter(r => !k || r.outcome === k).length})`)))
      body.replaceChildren(...mine(S.runs).filter(r => !f || r.outcome === f).slice(0, 300).map(r => h('tr', {}, h('td', {}, h('a', { href: `#/runs/${encodeURIComponent(r.id)}` }, r.task), r.refused && h('div', { class: 'soft small' }, r.refused)), h('td', {}, { passed: tag(['good', 'Passed']), failed: tag(['bad', 'Failed']), unknown: tag(['', 'No proof']) }[r.outcome]), h('td', {}, { memory: 'Yes', plan: 'Plan', 'held back': 'Held back' }[r.arm] || 'No'), h('td', { class: 'n' }, r.calls), h('td', { class: 'n' }, r.tokens?.toLocaleString() ?? ''), h('td', { class: 'n' }, r.cost !== null ? '$' + r.cost.toFixed(2) : ''), h('td', {}, date(r.ended))))) }
    draw('')
    return [top('Runs', 'Every task that was recorded, including those that were not worth storing. The newest 300 are listed.'), sheet('', bar, h('br'), h('div', { class: 'wide' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Task'), h('th', {}, 'Result'), h('th', {}, 'Memory'), h('th', { class: 'n' }, 'Tool calls'), h('th', { class: 'n' }, 'Tokens'), h('th', { class: 'n' }, 'Cost'), h('th', {}, 'Date'))), body)))]
  },
  how() {
    const r = S.rules, li = (t, ...k) => h('li', {}, h('div', {}, h('h3', {}, t), k.map(x => h('p', {}, x))))
    return [top('How it works', 'Agents forget how they did things. They search for the same files and make the same mistakes each time. Sikka keeps the way that worked.'),
      h('div', { class: 'two' }, sheet('From a run to a memory', h('ol', { class: 'stages' },
        li('Record', 'When a turn ends, Sikka reads the tool calls from the session file. It keeps the tool, the file or command, and whether it worked. It never keeps file contents, output or the conversation.'),
        li('Clean', 'Passwords, keys, email addresses and your home folder name are removed before anything is saved.'),
        li('Cut the dead ends', 'Fixed rules remove failed calls, searches, repeats, and everything after the final proof. No AI model is used, so the same run always gives the same result.'),
        li('Ask for proof', 'A run is stored only if something changed and a command then succeeded. A test or build is strong proof. Anything else is weak proof, and is only suggested until it works a second time.'),
        li('Match', 'Each new task is compared in three ways: by exact file or command, by shared words, and by meaning. The three rankings are combined by position.', `Common words such as “fix” and “test” count for little. Meaning alone is never enough, because “fix the auth test” and “fix the payment test” look alike to a model.`),
        li('Hand over, or stay silent', 'At most one procedure is given, as a short note marked as reference data. If nothing is close enough, the agent gets nothing.'),
        li('Learn from the result', `After ${r.minUses} later runs, a procedure that failed more than it passed is retired. If a file it changed is gone, it is not used.`),
        li('Compare honestly', `${Math.round(S.holdout * 100)}% of matches are held back on purpose. They show how the same task goes without help.`))),
      h('div', {}, sheet('Limits used now', h('dl', { class: 'facts' }, [['Shared words, to hand over', r.lexicalUse], ['Meaning, with a shared word', r.semanticWithWord], ['Later runs before retiring', r.minUses], ['Matches held back', Math.round(S.holdout * 100) + '%']].flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, String(b))]))),
        sheet('Where the ideas come from', h('ul', { class: 'list' }, [['Memorable', 'https://www.memorable.sh/whitepaper', 'The product that inspired this one. Sikka is separate and not connected to it.'], ['Agent Workflow Memory', 'https://arxiv.org/abs/2409.07429', 'Rules can extract workflows as well as a model on one benchmark.'], ['Reciprocal Rank Fusion', 'https://research.google/pubs/pub36196/', 'How the three rankings are combined.'], ['How Memory Management Impacts LLM Agents', 'https://arxiv.org/abs/2505.16067', 'Storing everything hurts. Agents repeat stored mistakes.'], ['More Skills, Worse Agents?', 'https://arxiv.org/abs/2605.24050', 'Picking the wrong skill does harm, so silence is a valid answer.'], ['MINJA', 'https://arxiv.org/abs/2503.03704', 'Memory can be attacked, so stored text is treated as data.']].map(([t, u, d]) => h('li', {}, h('a', { href: u, rel: 'noreferrer', target: '_blank' }, t), h('div', { class: 'soft small' }, d)))))))]
  },
}
function svgLink(p, ...kids) { const a = document.createElementNS('http://www.w3.org/2000/svg', 'a'); a.setAttribute('href', `#/procedures/${encodeURIComponent(p.id)}`); a.setAttribute('aria-label', p.title); if (p.retired || !p.proven) a.setAttribute('class', 'off'); a.append(...kids.flat()); return a }

function consentBox() {
  const text = { on: 'Learns from finished tasks and hands them back.', 'read-only': 'Hands back what it knows, but learns nothing new.', off: 'Neither learns nor recalls. Stored data is kept.' }
  return [h('div', { class: 'row', role: 'group', 'aria-label': 'Memory' }, [['on', 'Learn and recall'], ['read-only', 'Recall only'], ['off', 'Off']].map(([k, t]) => h('button', { 'aria-pressed': String(S.consent === k), onclick: async () => { await api('/api/consent', { consent: k }); await refresh() } }, t))), h('br'), h('p', {}, text[S.consent]),
    h('dl', { class: 'facts small' }, h('dt', {}, 'Claude Code'), h('dd', {}, S.hooks ? 'Connected' : ['Not connected. Run ', cmd('sikka hooks')]), h('dt', {}, 'Stored in'), h('dd', {}, cmd(S.home)))]
}
async function procedure(id) {
  const p = S.procedures.find(p => p.id === id)
  if (!p) return [top('This procedure no longer exists'), h('a', { href: '#/procedures' }, 'See all procedures')]
  const run = await api('/api/run', { id: p.sourceRun }).catch(() => ({ steps: p.kept })), later = S.runs.filter(r => r.recalled_id === id), others = S.procedures.filter(q => q.id !== id && q.taskKey === p.taskKey && q.project === p.project), cut = run.steps.filter(s => !s.kept).length
  const box = h('dialog', {}, h('h2', {}, 'Remove this procedure?'), h('p', {}, 'Your agent will no longer get it. The runs stay in the list. This cannot be undone.'), h('div', { class: 'row' }, h('button', { class: 'main', onclick: async () => { await api('/api/remove', { id }); box.close(); location.hash = '#/procedures'; await refresh() } }, 'Remove'), h('button', { onclick: () => box.close() }, 'Keep')))
  return [top(p.title, `The first run took ${count(run.steps.length, 'call')}. ${cut ? `${count(cut, 'call')} did not matter.` : 'Every call mattered.'}`),
    h('div', { class: 'two' }, sheet('The way', trailBox(run)), h('div', {},
      sheet('What it knows', h('dl', { class: 'facts' }, h('dt', {}, 'State'), h('dd', {}, tag(status(p)), p.retired && h('div', { class: 'small' }, p.retired), p.missing.length > 0 && h('div', { class: 'small' }, `No longer exists: ${p.missing.join(', ')}`)), h('dt', {}, 'Changes'), h('dd', {}, p.writes.length ? p.writes.map(f => h('div', {}, cmd(f))) : 'No files'), h('dt', {}, 'Needs first'), h('dd', {}, p.needs.length ? p.needs.map(f => h('div', {}, cmd(f))) : 'Nothing'), h('dt', {}, 'Proof'), h('dd', {}, cmd(p.verify), p.proofNote && h('div', { class: 'small' }, p.proofNote)), h('dt', {}, 'Project'), h('dd', {}, nice(p.project)), h('dt', {}, 'Learned'), h('dd', {}, date(p.created)))),
      sheet('What the agent gets', h('p', { class: 'soft small' }, `About ${p.tokens} tokens.`), h('pre', {}, p.text)),
      sheet('Later runs with it', later.length ? h('ul', { class: 'list' }, later.map(r => h('li', {}, h('a', { href: `#/runs/${encodeURIComponent(r.id)}` }, r.task), h('div', { class: 'soft small' }, `${r.arm === 'held back' ? 'Held back for comparison' : 'Handed over'}. ${{ passed: 'Passed', failed: 'Failed', unknown: 'No proof' }[r.outcome]}. ${count(r.calls, 'call')}.`)))) : h('p', {}, 'It has not been used yet.')),
      others.length > 0 && sheet('Other ways to do the same task', h('p', { class: 'soft small' }, 'Only the most trusted way is handed over.'), h('ul', { class: 'list' }, others.map(q => h('li', {}, link(q), ' ', tag(status(q)), h('div', { class: 'soft small' }, `${count(q.kept.length, 'step')}. ${q.passes} passed, ${q.fails} failed.`))))),
      h('button', { onclick: () => box.showModal() }, 'Remove this procedure'), box))]
}
async function runPage(id) {
  const r = await api('/api/run', { id }), p = S.procedures.find(p => p.id === r.procedure_id), from = S.procedures.find(p => p.id === r.recalled_id)
  return [top(r.task, r.refused ? `Not stored. ${r.refused}` : 'This run was stored.'), h('div', { class: 'two' }, sheet('What happened', trailBox(r)), sheet('Details', h('dl', { class: 'facts' }, [['Result', { passed: 'Passed', failed: 'Failed', unknown: 'No proof' }[r.outcome]], ['Stored as', p ? link(p) : 'Not stored'], ['Memory', from ? [r.arm === 'held back' ? 'Held back: ' : 'Given: ', link(from), h('div', { class: 'soft small' }, r.recall_reason)] : 'No match'], ['Tool calls', r.calls], ['Tokens', r.tokens?.toLocaleString() ?? 'Unknown'], ['Cost', r.cost !== null ? '$' + r.cost.toFixed(3) : 'Unknown'], ['Model', r.model || 'Unknown'], ['Project', nice(r.project)], ['Date', date(r.ended)]].flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, ...(Array.isArray(b) ? b : [b instanceof Node ? b : String(b)]))]))))]
}
function recallView(r) {
  const meter = (name, v, mark) => h('div', { class: 'meter' }, `${name} ${v.toFixed(2)}`, h('span', {}, h('i', { style: `width:${Math.max(0, Math.min(1, v)) * 100}%` }), mark && h('u', { style: `left:${mark * 100}%`, title: `Needed: ${mark}` })))
  return [sheet(r.use ? 'The agent gets this' : 'The agent gets nothing', r.use ? h('pre', {}, r.text) : h('p', {}, 'No stored way is close enough. Staying silent is better than sending the agent the wrong way.'), h('p', { class: 'soft small' }, `Compared with ${count(r.searched, 'procedure')} in ${Math.round(r.ms)} ms.${r.meaningUsed ? '' : ' The meaning model is not installed, so only words were compared. Run “sikka model”.'}`)),
    r.hits.length > 0 && sheet('How each one scored', h('p', { class: 'soft small' }, 'The upright mark shows the score needed to hand it over.'), r.hits.slice(0, 10).map(x => h('div', { class: 'hit' }, h('div', { class: 'row' }, h('h3', {}, link(x)), tag({ use: ['good', x.id === r.use ? 'Chosen' : 'Close enough'], suggest: ['', 'Related'], skip: ['bad', 'Blocked'] }[x.decision])), h('div', { class: 'meters' }, h('div', { class: 'meter' }, 'Exact name', h('div', {}, x.exact ? cmd(x.exact) : 'None')), meter('Words', x.lexical, S.rules.lexicalUse), meter('Meaning', x.semantic, S.rules.semanticWithWord)), h('div', { class: 'small' }, x.reason)))) ].filter(Boolean)
}
function planView(c) {
  return [sheet(c.steps.length ? 'The plan' : 'No plan', c.steps.length ? h('ol', {}, c.steps.map(s => h('li', {}, link(s), s.bridge && h('div', { class: 'small' }, 'You did not ask for this. A later step needs ', cmd(s.makes), '.'), h('div', { class: 'soft small' }, 'Proved by ', cmd(s.verify))))) : h('p', {}, 'No part of this task is in memory.'), c.gaps.map(g => h('p', {}, h('strong', {}, 'Not in memory: '), g))), c.steps.length > 0 && sheet('The agent gets this', h('pre', {}, c.text))].filter(Boolean)
}

async function draw() {
  const [page, id] = location.hash.slice(2).split('/'), key = views[page] ? page : ''
  $('nav').replaceChildren(...PAGES.map(([k, t]) => h('a', { href: '#/' + k, 'aria-current': k === key ? 'page' : null }, t)))
  try { const kids = await views[key](id && decodeURIComponent(id)); $('main').replaceChildren(...kids.flat().filter(Boolean)) } catch (e) { $('main').replaceChildren(top('This page could not be shown', e.message)) }
  document.title = (PAGES.find(p => p[0] === key)[1]) + ' | Sikka'
}
async function refresh() {
  S = await api('/api/state'); $('#sample').hidden = !S.sample
  const names = [...new Set(S.runs.map(r => r.project))].sort(); if (!names.includes(project)) project = ''
  $('#project').replaceChildren(h('option', { value: '' }, 'All'), ...names.map(n => h('option', { value: n, selected: n === project }, nice(n))))
  await draw()
}
$('#project').addEventListener('change', e => { project = e.target.value; draw() })
addEventListener('hashchange', async () => { await draw(); scrollTo(0, 0); $('main').focus() })
refresh().catch(e => $('main').replaceChildren(top('The dashboard lost its server', 'Start it again with “sikka dash”. ' + e.message)))
