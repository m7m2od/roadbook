import { mapTools } from './map.js'

const $ = s => document.querySelector(s)
/** Builds an element. Text always goes in as text, so stored content can never run as code. */
function h(tag, props, ...kids) {
  const svg = ['svg', 'path', 'rect', 'text', 'g', 'title', 'circle'].includes(tag), el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : v)
  el.append(...kids.flat(9).filter(k => k !== null && k !== undefined && k !== false && k !== ''))
  return el
}
async function api(url, body) {
  const r = await fetch(url, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const d = await r.json(); if (!r.ok) throw new Error(d.error); return d
}
let S, project = ''
const PAGES = [['', 'Memory'], ['runs', 'Runs'], ['results', 'Results'], ['connect', 'Connect'], ['how', 'How it works']]
const mine = xs => xs.filter(x => !project || x.project === project), nice = p => p.replace(/-[0-9a-f]{6}$/, '')
const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`
const date = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const ago = t => { const m = Math.max(1, Math.round((Date.now() - t) / 6e4)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago` }
const cmd = t => h('code', { class: 'cmd' }, t), sheet = (title, ...kids) => h('section', { class: 'sheet' }, title && h('h2', {}, title), kids)
const top = (title, text) => h('div', { class: 'top' }, h('h1', {}, title), text && h('p', {}, text))
const link = p => h('a', { href: `#/procedures/${encodeURIComponent(p.id)}` }, p.title)
const status = p => p.retired ? ['bad', 'Retired'] : p.missing.length ? ['bad', 'File missing'] : p.proven ? ['good', 'Ready'] : ['', 'Weak proof']
const tag = ([c, t]) => h('span', { class: 'tag ' + c }, t)
const { network, roads } = mapTools(h, count)
let asked = { task: '', out: null, route: [] }, picture = 'network'
const VERB = { read: 'Read', write: 'Changed', check: 'Checked', execute: 'Ran', search: 'Searched', browse: 'Browsed', other: 'Used' }

function trail(steps, whole) {
  const end = steps.findLast(s => s.kept)?.seq ?? 0
  return h('ol', { class: 'trail' }, steps.filter(s => whole || s.kept).map(s => h('li', { class: `${s.kept ? 'kept' : 'cut'} ${s.seq === end ? 'end' : ''} ${end && s.seq > end ? 'past' : ''}` },
    !s.kept && h('svg', { viewBox: '0 0 60 26', 'aria-hidden': 'true' }, h('path', { d: 'M2 2 Q4 14 20 14 H50 M50 6 V22' })),
    h('b', {}, s.seq === end ? 'Proved by' : VERB[s.class]), cmd(s.target || s.tool), s.times > 1 && h('span', { class: 'soft small' }, ` ${s.times} times`), h('span', { class: 'did ' + (s.ok === false ? 'bad' : 'soft') }, s.ok === false ? 'failed' : s.ok ? 'worked' : 'not known'),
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
    const all = mine(S.procedures), ps = all.slice(0, 50)
    if (!mine(S.runs).length) return [top('No tasks recorded yet'), sheet('Start here', h('p', {}, 'Run these in a terminal. Everything stays on this machine.'), h('pre', {}, 'sikka start      # learn from new Claude Code sessions\nsikka backfill   # learn from old sessions of this project\nsikka demo       # look around with sample data'))]
    const out = h('div', { 'aria-live': 'polite' }), box = h('input', { id: 'task', type: 'text', placeholder: 'Describe a task, for example: the auth session test is failing again', autocomplete: 'off' }), side = h('div'), list = h('ol', { class: 'ways' })
    box.value = asked.task
    const drawList = () => list.replaceChildren(...ps.map(p => h('li', { class: asked.route.includes(p.id) ? 'lit' : '' }, h('span', { class: 'light ' + (status(p)[0] || 'weak'), title: status(p)[1] }), h('span', {}, link(p), status(p)[1] !== 'Ready' && h('span', { class: 'soft small' }, ` ${status(p)[1]}`)), h('span', { class: 'soft small' }, count(p.kept.length, 'step')), h('span', { class: 'soft small' }, ago(p.updated)))))
    const drawMap = k => { picture = k; side.replaceChildren(h('div', { class: 'row' }, [['network', 'Network'], ['roads', 'Roads']].map(([m, t]) => h('button', { 'aria-pressed': String(m === k), onclick: () => drawMap(m) }, t))), ...(k === 'roads' ? roads(all, asked.route) : network(ps, asked.route[0]))) }
    const run = async plan => {
      if (!box.value.trim()) return box.focus()
      if (plan && !project) { asked = { task: box.value, out: [sheet('', h('p', {}, 'A plan needs one project. Choose it at the top of the page.'))], route: [] } } else try {
        const r = await api(plan ? '/api/chain' : '/api/recall', { task: box.value, project })
        asked = { task: box.value, out: plan ? planView(r) : recallView(r), route: plan ? r.steps.map(x => x.id) : r.use ? [r.use] : [] }
        if (asked.route.length) picture = 'roads'
      } catch (e) { asked = { task: box.value, out: [sheet('', h('p', { class: 'bad' }, e.message))], route: [] } }
      show()
    }
    const show = () => { out.replaceChildren(...(asked.out || [])); drawList(); drawMap(picture) }
    show()
    return [h('div', { class: 'top' }, h('h1', {}, count(all.length, 'procedure')), h('p', {}, `${all.reduce((n, p) => n + p.kept.length, 0).toLocaleString()} steps, learned from ${count(mine(S.runs).length, 'task')}.${all.length > 50 ? ' The newest 50 are shown. ' : ' '}`, h('a', { href: '#/procedures' }, 'Search all'))),
      h('form', { class: 'askbar', onsubmit: e => { e.preventDefault(); run(false) } }, h('label', { for: 'task' }, 'What would you ask your agent?'), box, h('button', { class: 'main' }, 'Recall'), h('button', { type: 'button', onclick: () => run(true) }, 'Build a plan')),
      out, h('div', { class: 'two home' }, h('section', { class: 'sheet', 'aria-label': 'Procedures' }, list), h('section', { class: 'sheet', 'aria-label': 'Map' }, side))]
  },
  results() {
    const ps = mine(S.procedures), rs = mine(S.runs), given = rs.filter(r => r.arm), poor = ps.filter(p => p.retired || p.missing.length), refused = rs.filter(r => r.refused)
    return [top('Results', 'Whether memory helped, including the runs where it did not.'),
      h('div', { class: 'two' }, h('div', {}, sheet('Does it help?', savingsBox()), sheet('Each run with memory', perRun(given)), sheet('Benchmarks', benchBox())),
        h('div', {}, sheet('Needs attention', poor.length ? h('ul', { class: 'list' }, poor.slice(0, 6).map(p => h('li', {}, link(p), h('div', { class: 'small' }, p.retired || `No longer exists: ${p.missing[0]}`)))) : h('p', {}, 'Nothing. Every stored way can still be used.')),
          sheet('Not stored, and why', refused.length ? [h('ul', { class: 'list' }, refused.slice(0, 6).map(r => h('li', {}, h('a', { href: `#/runs/${encodeURIComponent(r.id)}` }, r.task), h('div', { class: 'soft small' }, r.refused)))), h('a', { href: '#/runs' }, `See all ${refused.length}`)] : h('p', {}, 'Every recorded task was stored.'))))]
  },
  connect() {
    const copy = t => h('div', { class: 'copy' }, h('pre', {}, t), h('button', { onclick: async e => { const b = e.target; try { await navigator.clipboard.writeText(t); b.textContent = 'Copied' } catch { b.textContent = 'Select and copy' } setTimeout(() => (b.textContent = 'Copy'), 1500) } }, 'Copy'))
    return [top('Connect', 'Memory works with any agent that can run a command or send JSON. No account and no key are needed.'), h('div', { class: 'two' }, h('div', {},
      sheet('Claude Code', h('p', {}, tag(S.hooks ? ['good', 'Connected'] : ['', 'Not connected']), ' Records each finished task, and recalls before each prompt.'), copy('sikka start'), h('p', { class: 'soft small' }, 'To disconnect: sikka hooks --remove')),
      sheet('Codex, Cursor, OpenCode, Devin and others', h('p', {}, 'Add the instructions to the project. The agent then runs the commands itself.'), copy('sikka agents-md >> AGENTS.md')),
      sheet('Any app that supports MCP', h('p', {}, 'Five tools, all read-only.'), copy('claude mcp add sikka -- sikka mcp')),
      sheet('Your own agent', h('p', {}, 'Send one finished run. This works while the dashboard is open.'), copy(`curl ${location.origin}/v1/ingest -H 'content-type: application/json' -d '{\n  "session_id": "run-1", "task_description": "Rotate the TLS certificate", "cwd": "/path/to/project",\n  "tool_calls": [{"name": "shell", "input": {"command": "certbot renew"}, "result": {"ok": true}}]\n}'`))),
      h('div', {}, sheet('Memory', consentBox()), sheet('What is stored', h('p', {}, 'The first line of the task, tool names, file paths, commands, and whether each call worked.'), h('p', {}, 'Never stored: file contents, command output, or the conversation. Nothing is sent anywhere.'))))]
  },
  procedures(id) {
    if (id) return procedure(id)
    const list = h('ul', { class: 'list' }), draw = q => { const hits = mine(S.procedures).filter(p => (p.title + p.writes.join(' ') + p.verify).toLowerCase().includes(q.toLowerCase())); list.replaceChildren(...hits.slice(0, 200).map(p => h('li', {}, link(p), ' ', tag(status(p)), h('div', { class: 'soft small' }, `${nice(p.project)}. ${count(p.kept.length, 'step')}. ${p.recalled ? `Handed over ${count(p.recalled, 'time')}: ${p.passes} passed, ${p.fails} failed.` : 'Not handed over yet.'}`))), ...(hits.length ? [] : [h('li', {}, 'No procedure matches.')])) }
    draw('')
    return [top('All procedures', 'Each one is a way that worked, with the command that proved it.'), sheet('', h('label', {}, 'Search by task, file or command ', h('input', { type: 'search', oninput: e => draw(e.target.value) })), h('br'), h('br'), list)]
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

function consentBox() {
  const text = { on: 'Learns from finished tasks and hands them back.', 'read-only': 'Hands back what it knows, but learns nothing new.', off: 'Neither learns nor recalls. Stored data is kept.' }
  return [h('div', { class: 'row', role: 'group', 'aria-label': 'Memory' }, [['on', 'Learn and recall'], ['read-only', 'Recall only'], ['off', 'Off']].map(([k, t]) => h('button', { 'aria-pressed': String(S.consent === k), onclick: async () => { await api('/api/consent', { consent: k }); await refresh() } }, t))), h('br'), h('p', {}, text[S.consent]),
    h('dl', { class: 'facts small' }, h('dt', {}, 'Claude Code'), h('dd', {}, S.hooks ? 'Connected' : ['Not connected']), h('dt', {}, 'Stored in'), h('dd', {}, cmd(S.home)))]
}
/** One bar per run: fewer calls than without memory goes left, more goes right. */
function perRun(given) {
  const rows = given.filter(r => r.arm === 'memory').map(r => { const pair = S.savings.pairs.find(p => p.id === r.recalled_id); return { r, d: pair && r.outcome === 'passed' ? r.calls - pair.calls[0] : null } }), max = Math.max(1, ...rows.map(x => Math.abs(x.d ?? 0)))
  if (!rows.length) return h('p', {}, 'No task has matched an earlier one yet.')
  return h('ul', { class: 'each' }, rows.slice(0, 20).map(({ r, d }) => h('li', {}, h('a', { href: `#/runs/${encodeURIComponent(r.id)}` }, r.task), h('span', { class: 'swing', 'aria-hidden': 'true' }, d !== null && h('i', { class: d > 0 ? 'more' : '', style: `width:${Math.abs(d) / max * 50}%;${d > 0 ? 'left:50%' : 'right:50%'}` })), h('span', { class: d === null ? 'bad' : '' }, d === null ? { failed: 'The run failed', unknown: 'No proof', passed: 'Nothing to compare' }[r.outcome] : d === 0 ? 'Same' : `${count(Math.round(Math.abs(d) * 10) / 10, 'call')} ${d < 0 ? 'fewer' : 'more'}`))))
}
function benchBox() {
  const b = S.bench, pc = x => `${x > 0 ? '+' : '−'}${Math.abs(Math.round(x * 100))}%`, rows = []
  if (b.retrieval) rows.push(['Finding the right run (Proced-Mem, MAP, 1 is perfect)', b.retrieval.map.Sikka.toFixed(3), b.retrieval.map['Baseline: task, state and action text'].toFixed(3), '0.959'])
  for (const a of b.agent) rows.push([`Tool calls to fix three bugs (${a.model.replace('claude-', '')}, ${a.runs} runs each)`, a.calls.with.toFixed(1), a.calls.without.toFixed(1), '3 and 5, on Codex'], [`Turns, same runs (${a.turns.p < 0.05 ? 'a clear difference' : 'could be chance'})`, `${a.turns.with.toFixed(1)} (${pc(a.turns.change)})`, a.turns.without.toFixed(1), '13 and 16'], ['Passed, same runs', `${a.passed.with} of ${a.runs}`, `${a.passed.without} of ${a.runs}`, '125 of 125'])
  return rows.length ? [h('p', { class: 'small' }, 'Measured with Sikka on this machine. These are real results, also when the rest of the page shows sample data.'), h('div', { class: 'wide' }, h('table', {}, h('tr', {}, ['Test', 'With Sikka', 'Without', 'Memorable reports'].map(t => h('th', {}, t))), rows.map(r => h('tr', {}, r.map(c => h('td', {}, c)))))), h('p', { class: 'soft small' }, 'Do not compare the last column directly: Memorable used another judge, other models and its own bug task, which is not public. docs/BENCHMARKS.md lists every round, including a first one with smaller gains.')] : h('p', {}, 'No benchmark has been run. See the bench folder.')
}
async function procedure(id) {
  const p = S.procedures.find(p => p.id === id)
  if (!p) return [top('This procedure no longer exists'), h('a', { href: '#/procedures' }, 'See all procedures')]
  const run = await api('/api/run', { id: p.sourceRun }).catch(() => ({ steps: p.kept })), later = S.runs.filter(r => r.recalled_id === id), others = S.procedures.filter(q => q.id !== id && q.taskKey === p.taskKey && q.project === p.project), cut = run.steps.filter(s => !s.kept).length
  const box = h('dialog', {}, h('h2', {}, 'Remove this procedure?'), h('p', {}, 'Your agent will no longer get it. The runs stay in the list. This cannot be undone.'), h('div', { class: 'row' }, h('button', { class: 'main', onclick: async () => { await api('/api/remove', { id }); box.close(); location.hash = '#/procedures'; await refresh() } }, 'Remove'), h('button', { onclick: () => box.close() }, 'Keep')))
  const clean = run.steps.filter(s => s.ok === true).length, stat = (n, t) => h('div', {}, h('dd', {}, n), h('dt', {}, t))
  const reach = [['Exact', p.writes.length + p.needs.length ? `${count(p.writes.length + p.needs.length, 'file name')} and the proving command` : 'The proving command'], ['Words', 'The words in its title'], ['Meaning', p.hasMeaning ? 'Yes' : 'Not yet. Run “sikka model”.']]
  return [top(p.title, `The first run took ${count(run.steps.length, 'call')}. ${cut ? `${count(cut, 'call')} did not matter.` : 'Every call mattered.'}`),
    h('dl', { class: 'stats' }, stat(p.recalled, 'times handed over'), stat(p.recalled ? `${p.passes} of ${p.recalled}` : 'None yet', 'later runs passed'), stat(`${clean} of ${run.steps.length}`, 'calls worked'), stat(p.kept.length, 'steps kept')),
    h('div', { class: 'two' }, sheet('The way', trailBox(run)), h('div', {},
      sheet('What it knows', h('dl', { class: 'facts' }, h('dt', {}, 'State'), h('dd', {}, tag(status(p)), h('div', { class: 'small' }, p.retired || (p.proof === 'strong' ? 'Admitted: a check passed after the change.' : p.proven ? 'Admitted: the proof was weak, but it has worked again since.' : 'Waiting: the proof is weak and it has worked only once.')), p.missing.length > 0 && h('div', { class: 'small' }, `No longer exists: ${p.missing.join(', ')}`)), h('dt', {}, 'Changes'), h('dd', {}, p.writes.length ? p.writes.map(f => h('div', {}, cmd(f))) : 'No files'), h('dt', {}, 'Needs first'), h('dd', {}, p.needs.length ? p.needs.map(f => h('div', {}, cmd(f))) : 'Nothing'), h('dt', {}, 'Proof'), h('dd', {}, cmd(p.verify), p.proofNote && h('div', { class: 'small' }, p.proofNote)), h('dt', {}, 'Project'), h('dd', {}, nice(p.project)), h('dt', {}, 'Learned'), h('dd', {}, date(p.created)))),
      sheet('How a task can find it', h('dl', { class: 'facts' }, reach.flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, b)]))),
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
  const [page, id] = location.hash.slice(2).split('/'), key = views[page] ? page : '', tab = key === 'procedures' ? '' : key
  $('nav').replaceChildren(...PAGES.map(([k, t]) => h('a', { href: '#/' + k, 'aria-current': k === tab ? 'page' : null }, t)))
  try { const kids = await views[key](id && decodeURIComponent(id)); $('main').replaceChildren(...kids.flat().filter(Boolean)) } catch (e) { $('main').replaceChildren(top('This page could not be shown', e.message)) }
  document.title = (PAGES.find(p => p[0] === tab)[1]) + ' | Sikka'
}
async function refresh() {
  S = await api('/api/state'); $('#sample').hidden = !S.sample
  const names = [...new Set(S.runs.map(r => r.project))].sort(); if (!names.includes(project)) project = ''
  $('#project').replaceChildren(h('option', { value: '' }, 'All'), ...names.map(n => h('option', { value: n, selected: n === project }, nice(n))))
  await draw()
}
$('#project').addEventListener('change', e => { project = e.target.value; asked = { task: asked.task, out: null, route: [] }; draw() })
addEventListener('hashchange', async () => { await draw(); scrollTo(0, 0); $('main').focus() })
refresh().catch(e => $('main').replaceChildren(top('The dashboard lost its server', 'Start it again with “sikka dash”. ' + e.message)))
