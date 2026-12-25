// Invented runs, so the dashboard can be explored before real work is recorded. They are never mixed with real data.
const R = f => ({ name: 'Read', input: { file_path: f }, result: { ok: true } })
const E = f => ({ name: 'Edit', input: { file_path: f }, result: { ok: true } })
const W = f => ({ name: 'Write', input: { file_path: f }, result: { ok: true, created: true } })
const S = p => ({ name: 'Grep', input: { pattern: p }, result: { ok: true } })
const B = (c, ok = true) => ({ name: 'Bash', input: { command: c }, result: { ok } })
const refund = [R('src/routes/refunds.ts'), R('src/models/refund.ts')]
const auth = {
  cold: [B('npm test -- auth', false), S('createSession'), R('src/auth/index.ts'), R('src/auth/session.ts'), B('git log --oneline -5'), R('src/auth/token.ts'), E('src/auth/token.ts'), B('npm test -- auth', false), R('src/auth/clock.ts'), S('expiresAt'), E('src/auth/session.ts'), E('src/auth/session.ts'), B('npm test -- auth'), B('git status')],
  warm: [R('src/auth/session.ts'), E('src/auth/session.ts'), E('src/auth/token.ts'), B('npm test -- auth')],
}
const cert = { cold: [B('certbot certificates'), B('certbot renew', false), B('systemctl stop nginx'), B('certbot renew'), B('systemctl start nginx'), B('nginx -t')], warm: [B('systemctl stop nginx'), B('certbot renew'), B('systemctl start nginx'), B('nginx -t')] }
const flaky = { cold: [S('retry'), R('src/queue/worker.ts'), E('src/queue/worker.ts'), B('npm test -- queue', false), R('src/queue/backoff.ts'), E('src/queue/backoff.ts'), B('npm test -- queue')], bad: [E('src/queue/worker.ts'), B('npm test -- queue', false), E('src/queue/backoff.ts'), B('npm test -- queue', false)] }
// task, calls, minutes, tokens, arm, id of the earlier run whose procedure was recalled
export const SAMPLE = [
  ['shop', 'Create the refunds database migration', [S('migrations'), R('migrations/002_orders.sql'), W('migrations/003_refunds.sql'), B('npm run migrate', false), E('migrations/003_refunds.sql'), B('npm run migrate:check')], 6, 88000],
  ['shop', 'Add the refund model', [R('migrations/003_refunds.sql'), R('src/models/order.ts'), W('src/models/refund.ts'), B('npx tsc --noEmit', false), E('src/models/refund.ts'), B('npm test -- models')], 7, 97000],
  ['shop', 'Add the POST refunds endpoint with validation', [R('src/models/refund.ts'), S('router.post'), R('src/routes/orders.ts'), W('src/routes/refunds.ts'), E('src/app.ts'), B('npm test -- routes', false), E('src/routes/refunds.ts'), B('npm test -- routes')], 11, 164000],
  ['shop', 'Cover the refunds endpoint with tests', [...refund, W('test/refunds.test.ts'), B('npm test -- refunds')], 5, 71000],
  ['shop', 'Fix the failing auth session test', auth.cold, 14, 231000],
  ['shop', 'Fix the failing auth session test', auth.warm, 5, 92000, 'memory', 4],
  ['shop', 'The auth session test is failing again', [R('src/auth/token.ts'), ...auth.warm], 6, 104000, 'memory', 4],
  ['shop', 'Fix the failing auth session test', auth.cold.slice(1, 13), 12, 205000, 'held back', 4],
  ['shop', 'Fix the flaky queue retry', flaky.cold, 9, 120000],
  ['shop', 'Fix the flaky queue retry', flaky.bad, 8, 131000, 'memory', 8],
  ['shop', 'Fix the flaky queue retry in the worker', flaky.bad, 9, 140000, 'memory', 8],
  ['shop', 'Fix flaky queue retry backoff', flaky.bad, 7, 118000, 'memory', 8],
  ['infra', 'Rotate the TLS certificate for the API host', cert.cold, 8, 64000],
  ['infra', 'Rotate the TLS certificate for the API host', cert.warm, 3, 31000, 'memory', 12],
  ['infra', 'Explain how the deploy pipeline works', [R('deploy/pipeline.yml'), S('stage'), R('deploy/README.md')], 3, 42000],
  ['infra', 'Update the backup schedule', [R('cron/backup.yml'), E('cron/backup.yml')], 2, 28000],
  ['infra', 'Raise the log retention to 30 days', [R('deploy/logging.yml'), E('deploy/logging.yml'), B('npm run check 2>&1 | tail -5')], 3, 33000],
]
export function loadSample(store) {
  store.set('consent', 'on')
  const start = Date.now() - 20 * 864e5, made = []
  SAMPLE.forEach(([project, task, calls, minutes, tokens, arm, from], i) => {
    const session_id = `sample-${i + 1}`, started = start + i * 864e5, cwd = `/sample/${project}`
    const r = store.record({ session_id, task_description: task, harness: 'claude-code', cwd, tool_calls: calls, started, ended: started + minutes * 6e4, tokens, cost: tokens * 0.9e-6, model: 'sample' })
    made.push(r.procedure)
    if (arm) store.logRecall({ session: session_id, project: store.db.prepare('SELECT project FROM runs WHERE id=?').get(r.run).project, task, procedure: made[from], arm, reason: arm === 'memory' ? 'Strong word match.' : 'Match held back for comparison.', ms: 9, at: started })
  })
}
