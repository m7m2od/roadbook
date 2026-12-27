// Invented runs, so the dashboard can be explored before real work is recorded. They are never mixed with real data.
const R = f => ({ name: 'Read', input: { file_path: f }, result: { ok: true } })
const E = f => ({ name: 'Edit', input: { file_path: f }, result: { ok: true } })
const W = f => ({ name: 'Write', input: { file_path: f }, result: { ok: true, created: true } })
const S = p => ({ name: 'Grep', input: { pattern: p }, result: { ok: true } })
const B = (c, ok = true, error) => ({ name: 'Bash', input: { command: c }, result: error ? { ok, error } : { ok } })
const refund = [R('src/routes/refunds.ts'), R('src/models/refund.ts')]
const auth = {
  cold: [B('npm test -- auth', false), S('createSession'), R('src/auth/index.ts'), R('src/auth/session.ts'), B('git log --oneline -5'), R('src/auth/token.ts'), E('src/auth/token.ts'), B('npm test -- auth', false), R('src/auth/clock.ts'), S('expiresAt'), E('src/auth/session.ts'), E('src/auth/session.ts'), B('npm test -- auth'), B('git status')],
  warm: [R('src/auth/session.ts'), E('src/auth/session.ts'), E('src/auth/token.ts'), B('npm test -- auth')],
}
const cert = {
  cold: [B('certbot certificates'), B('certbot renew', false, 'Problem binding to port 80: Could not bind to IPv4 or IPv6'), B('systemctl stop nginx'), B('certbot renew'), B('systemctl start nginx'), B('nginx -t')],
  warm: [B('systemctl stop nginx'), B('certbot renew'), B('systemctl start nginx'), B('nginx -t')],
}
const flaky = { cold: [S('retry'), R('src/queue/worker.ts'), E('src/queue/worker.ts'), B('npm test -- queue', false), R('src/queue/backoff.ts'), E('src/queue/backoff.ts'), B('npm test -- queue')], bad: [E('src/queue/worker.ts'), B('npm test -- queue', false), E('src/queue/backoff.ts'), B('npm test -- queue', false)] }
// project, task, calls, minutes, tokens, arm, id of the earlier run whose procedure was recalled, harness
export const SAMPLE = [
  ['shop', 'Create the refunds database migration', [S('migrations'), R('migrations/002_orders.sql'), W('migrations/003_refunds.sql'), B('npm run migrate', false, 'ERROR: canceling statement due to lock timeout on relation "orders"'), B('systemctl stop worker'), B('npm run migrate:check')], 6, 88000, null, null, 'claude-code'],
  ['shop', 'Add the refund model', [R('migrations/003_refunds.sql'), R('src/models/order.ts'), W('src/models/refund.ts'), B('npx tsc --noEmit', false, "src/models/refund.ts(12,24): error TS2307: Cannot find module './refund.js'"), E('src/models/refund.ts'), B('npm test -- models')], 7, 97000, null, null, 'codex'],
  ['shop', 'Add the POST refunds endpoint with validation', [R('src/models/refund.ts'), S('router.post'), R('src/routes/orders.ts'), W('src/routes/refunds.ts'), E('src/app.ts'), B('npm test -- routes', false), E('src/routes/refunds.ts'), B('npm test -- routes')], 11, 164000, null, null, 'claude-code'],
  ['shop', 'Cover the refunds endpoint with tests', [...refund, W('test/refunds.test.ts'), B('npm test -- refunds')], 5, 71000, null, null, 'codex'],
  ['shop', 'Fix the failing auth session test', auth.cold, 14, 231000, null, null, 'claude-code'],
  ['shop', 'Fix the failing auth session test', auth.warm, 5, 92000, 'memory', 4, 'claude-code'],
  ['shop', 'The auth session test is failing again', [R('src/auth/token.ts'), ...auth.warm], 6, 104000, 'memory', 4, 'cursor'],
  ['shop', 'Fix the failing auth session test', auth.cold.slice(1, 13), 12, 205000, 'held back', 4, 'claude-code'],
  ['shop', 'Fix the flaky queue retry', flaky.cold, 9, 120000, null, null, 'claude-code'],
  ['shop', 'Fix the flaky queue retry', flaky.bad, 8, 131000, 'memory', 8, 'claude-code'],
  ['shop', 'Fix the flaky queue retry in the worker', flaky.bad, 9, 140000, 'memory', 8, 'codex'],
  ['shop', 'Fix flaky queue retry backoff', flaky.bad, 7, 118000, 'memory', 8, 'claude-code'],
  ['infra', 'Rotate the TLS certificate for the API host', cert.cold, 8, 64000, null, null, 'claude-code'],
  ['infra', 'Rotate the TLS certificate for the API host', cert.warm, 3, 31000, 'memory', 12, 'opencode'],
  ['infra', 'Explain how the deploy pipeline works', [R('deploy/pipeline.yml'), S('stage'), R('deploy/README.md')], 3, 42000, null, null, 'claude-code'],
  ['infra', 'Update the backup schedule', [R('cron/backup.yml'), E('cron/backup.yml')], 2, 28000, null, null, 'opencode'],
  ['infra', 'Raise the log retention to 30 days', [R('deploy/logging.yml'), E('deploy/logging.yml'), B('npm run check 2>&1 | tail -5')], 3, 33000, null, null, 'opencode'],
]
// More invented work for the demo, so that the map has something to show: [project, folder, harness, tasks as "title | files | check"]
const MORE = [
  ['shop', 'src/cart', 'cursor', ['Keep the cart after sign in | store.ts merge.ts | npm test -- cart', 'Show the discount in the cart total | total.ts store.ts | npm test -- cart', 'Stop the cart badge from flickering | badge.tsx store.ts | npm test -- cart', 'Limit the cart to 50 lines | store.ts rules.ts | npm test -- cart']],
  ['shop', 'src/search', 'codex', ['Rank exact product names first | rank.ts index.ts | npm test -- search', 'Match plural words in search | tokens.ts rank.ts | npm test -- search', 'Cache popular searches | cache.ts index.ts | npm test -- search']],
  ['shop', 'src/invoices', 'claude-code', ['Round tax on each invoice line | tax.ts lines.ts | npm test -- invoices', 'Print the invoice in two languages | pdf.ts lines.ts | npm test -- invoices', 'Send invoices from a queue | mail.ts pdf.ts | npm test -- invoices']],
  ['infra', 'deploy', 'claude-code', ['Move the image build to a cache | build.yml cache.yml | npm run check', 'Add a canary step to the release | release.yml build.yml | npm run check', 'Roll back when health checks fail | release.yml health.yml | npm run check', 'Alert when the queue is stuck | alerts.yml health.yml | npm run check']],
  ['infra', 'terraform', 'opencode', ['Give the worker its own database role | roles.tf db.tf | terraform validate', 'Raise the database connection limit | db.tf limits.tf | terraform validate', 'Encrypt the backup bucket | bucket.tf roles.tf | terraform validate']],
  ['mobile', 'app/login', 'cursor', ['Support sign in with a passkey | passkey.kt session.kt | ./gradlew test', 'Keep the session after an update | session.kt store.kt | ./gradlew test', 'Show why a sign in failed | errors.kt passkey.kt | ./gradlew test']],
  ['mobile', 'app/sync', 'claude-code', ['Sync orders in the background | worker.kt queue.kt | ./gradlew test', 'Retry a failed upload once | queue.kt retry.kt | ./gradlew test', 'Save battery during sync | worker.kt retry.kt | ./gradlew test', 'Show sync progress | progress.kt queue.kt | ./gradlew test']],
]
function loadMore(store, start) {
  let seed = 5, n = 0; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  for (const [project, dir, harness, tasks] of MORE) for (const t of tasks) {
    const [task, files, check] = t.split(' | '), paths = files.split(' ').map(f => `${dir}/${f}`)
    const dead = B({ shop: 'npm run db:reset', infra: 'terraform apply -auto-approve', mobile: './gradlew installDebug' }[project], false)
    const warm = [...paths.map(R), ...paths.map(E), B(check)]
    const failCheck = check === 'terraform validate'
      ? [B(check, false, 'Error: Provider registry.terraform.io/hashicorp/aws requires lock file'), B('terraform init -upgrade')]
      : [B(check, false), E(paths[0])]
    const cold = [S(dir.split('/').at(-1)), dead, R(`${dir}/README.md`), ...paths.map(R), S('export'), ...paths.map(E), ...failCheck, ...(rnd() > 0.5 ? [S('test'), B('git diff')] : []), B(check)]
    let first
    for (let k = 0, times = 1 + Math.floor(rnd() * 5), day = rnd() * 12; k < times; k++, day += 1 + rnd() * 3) {
      if (day > 19.8) break
      const extra = k && rnd() > 0.86 ? 12 : 0, calls = k ? [...Array.from({ length: extra }, (_, i) => i ? S(`${['config', 'export', 'types', 'handler', 'util', 'index'][i % 6]} ${paths[i % paths.length].split('/').at(-1).split('.')[0]}`) : dead), ...warm] : cold, session_id = `more-${++n}`, started = start + day * 864e5, tokens = Math.round(calls.length * (11000 + rnd() * 5000)), cwd = `/sample/${project}`
      const r = store.record({ session_id, task_description: task, harness, cwd, tool_calls: calls, started, ended: started + calls.length * (22 + rnd() * 20) * 1000, tokens, cost: tokens * 0.9e-6, model: 'sample' })
      first ??= r.procedure
      if (k) store.logRecall({ session: session_id, project: store.db.prepare('SELECT project FROM runs WHERE id=?').get(r.run).project, task, procedure: first, arm: rnd() < 0.12 ? 'held back' : 'memory', reason: 'Same task, word for word.', ms: 6 + rnd() * 9, at: started })
    }
  }
}
export function loadSample(store, more = false) {
  store.set('consent', 'on')
  const start = Date.now() - 20 * 864e5, made = []
  SAMPLE.forEach(([project, task, calls, minutes, tokens, arm, from, harness], i) => {
    const session_id = `sample-${i + 1}`, started = start + i * 864e5, cwd = `/sample/${project}`
    const r = store.record({ session_id, task_description: task, harness: harness || 'claude-code', cwd, tool_calls: calls, started, ended: started + minutes * 6e4, tokens, cost: tokens * 0.9e-6, model: 'sample' })
    made.push(r.procedure)
    if (arm) store.logRecall({ session: session_id, project: store.db.prepare('SELECT project FROM runs WHERE id=?').get(r.run).project, task, procedure: made[from], arm, reason: arm === 'memory' ? 'Strong word match.' : 'Match held back for comparison.', ms: 9, at: started })
  })
  const setAliasByTitle = (title, list) => {
    const row = store.db.prepare('SELECT id FROM procedures WHERE title=?').get(title)
    if (row) store.setAliases(row.id, list)
  }
  setAliasByTitle('Rotate the TLS certificate for the API host', ['tls', 'ssl', 'https'])
  if (!more) return
  loadMore(store, start)
  store.db.exec("UPDATE procedures SET source='team' WHERE title IN ('Encrypt the backup bucket', 'Add a canary step to the release', 'Rank exact product names first', 'Support sign in with a passkey')")
  store.db.prepare('UPDATE procedures SET note=? WHERE title=?').run('Stop the worker first, or the migration waits on a lock.', 'Create the refunds database migration')
  setAliasByTitle('Show the discount in the cart total', ['basket', 'checkout'])
  setAliasByTitle('Keep the cart after sign in', ['guest cart', 'sign-in merge'])
}
const SAMPLE_DRIFT = {
  'Keep the cart after sign in': { commits: 4, added: 68, deleted: 21, severity: 'medium', subjects: ['Refactor cart merge lock', 'Move guest token expiry to helper', 'Guard empty cart merge'] },
  'Show sync progress': { commits: 2, added: 31, deleted: 9, severity: 'medium', subjects: ['Batch sync progress updates', 'Debounce progress bar redraw'] },
  'Raise the database connection limit': { commits: 1, added: 8, deleted: 3, severity: 'low', subjects: ['Tune RDS max_connections default'] },
}
export const sampleDrift = procs => {
  for (const p of procs) {
    const d = SAMPLE_DRIFT[p.title]
    if (d && p.writes[0]) p.drift = [{ file: p.writes[0], ...d }]
  }
}
export const sampleTeam = roots => roots.map((r, i) => ({ ...r, files: [2, 3, 1][i] ?? 0, inUse: r.project.startsWith('infra') ? 2 : 1, trusted: true, allowed: true }))
export function sampleGitContext(project = '') {
  if (project.startsWith('shop-')) return ['src/cart/store.ts', 'src/cart/merge.ts']
  if (project.startsWith('infra-')) return ['deploy/nginx.conf']
  if (project.startsWith('mobile-')) return ['src/sync/queue.ts']
  return []
}
