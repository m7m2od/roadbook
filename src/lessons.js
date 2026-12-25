// Finds dead ends that come back in different runs, and turns each one into a line for the project's instructions.
const CAUSES = [[/^Searching/, 'Searching'], [/^Reading the web/, 'Reading the web'], [/^(This check|This call) failed/, 'Failed calls'], [/^Same as/, 'The same call again'], [/^It came after/, 'Work after the proof'], [/./, 'Other']]
const tick = t => '`' + t.replace(/[`\p{Cc}]+/gu, ' ').trim().slice(0, 160) + '`'
const most = xs => [...Map.groupBy(xs, x => x)].map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1])[0]

export function lessons(runs) {
  const causes = new Map(CAUSES.map(([, n]) => [n, 0])), items = []; let calls = 0
  for (const r of runs) for (const s of r.steps) { calls++; if (!s.kept) { const n = CAUSES.find(([re]) => re.test(s.why))[1]; causes.set(n, causes.get(n) + 1) } }
  for (const [project, rs] of Map.groupBy(runs, r => r.project)) {
    const seen = new Map(), add = (kind, target, run, more) => { const k = kind + '\n' + target; if (!seen.has(k)) seen.set(k, { kind, target, runs: new Set(), calls: 0, good: 0, next: [] }); const x = seen.get(k); x.runs.add(run); x.calls++; if (more) x.next.push(more) }
    const worked = new Set(), changed = new Set(rs.flatMap(r => r.steps.flatMap(s => s.writes || [])))
    for (const r of rs) r.steps.forEach((s, i) => {
      if (s.class === 'execute' && s.ok) worked.add(s.target)
      if (s.class === 'execute' && s.ok === false && !s.refused) add('fails', s.target, r.id)
      if (s.class === 'search' && /grep|glob|search/i.test(s.tool) && s.target) add('search', s.target, r.id, r.steps.slice(i + 1).find(n => n.class === 'read' && n.kept)?.target)
      if (s.class === 'read' && s.target && !/\s/.test(s.target)) add('open', s.target, r.id)
    })
    for (const x of seen.values()) {
      const n = x.runs.size, base = { project, kind: x.kind, target: x.target, runs: n, calls: x.calls }
      if (x.kind === 'fails' && n > 1 && !worked.has(x.target)) items.push({ ...base, line: `Do not run ${tick(x.target)}. It has failed every time.` })
      if (x.kind === 'search' && n > 2) { const [file, times] = most(x.next) || []; if (file && times > x.next.length / 2) items.push({ ...base, file, line: `For ${tick(x.target)}, start in ${tick(file)}.` }) }
      const tasks = new Set(rs.filter(r => x.runs.has(r.id)).map(r => r.task_key)).size
      if (x.kind === 'open' && tasks > 3 && !changed.has(x.target)) items.push({ ...base, tasks, line: `Read ${tick(x.target)} first. Many tasks need it.` })
    }
  }
  const order = { fails: 0, search: 1, open: 2 }
  return { calls, causes: [...causes].filter(c => c[1]).sort((a, b) => b[1] - a[1]), items: items.sort((a, b) => order[a.kind] - order[b.kind] || b.calls - a.calls).slice(0, 60) }
}
