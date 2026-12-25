import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { handle } from '../src/mcp.js'
import { loadSample } from '../src/sample.js'
import { serve } from '../src/server.js'
import { BIN } from '../src/setup.js'
import { Store } from '../src/store.js'
import { readTranscript } from '../src/transcript.js'

process.env.SIKKA_MODELS = '/nonexistent'
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sikka-test-'))
const env = extra => ({ ...process.env, SIKKA_HOME: tmp(), CLAUDE_CONFIG_DIR: tmp(), ...extra })
const cli = (e, args, input) => spawnSync(process.execPath, [BIN, ...args], { env: e, input, encoding: 'utf8', cwd: os.tmpdir() })

function transcript(cwd, session = 's1') {
  let n = 0
  const base = { sessionId: session, cwd, timestamp: '2026-12-01T10:00:00Z' }, out = []
  const user = content => out.push({ ...base, type: 'user', message: { role: 'user', content } })
  const call = (name, input, fail) => {
    const id = 't' + ++n, message = { id: 'm' + n, model: 'claude-opus-5-6', usage: { input_tokens: 1000, output_tokens: 100 } }
    out.push({ ...base, type: 'assistant', message: { ...message, content: [{ type: 'text', text: 'x' }] } }, { ...base, type: 'assistant', message: { ...message, content: [{ type: 'tool_use', id, name, input }] } })
    out.push({ ...base, type: 'user', toolUseResult: name === 'Write' ? { type: 'create' } : fail ? 'Error: Exit code 1' : {}, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...(fail ? { is_error: true } : {}) }] } })
  }
  user('Fix the invoice rounding'); call('Bash', { command: 'npm test' }, true); call('Write', { file_path: path.join(cwd, 'round.js') })
  user('yes continue'); user('<task-notification>done</task-notification>'); call('Bash', { command: 'npm test' })
  user('Explain the ledger module'); call('Read', { file_path: path.join(cwd, 'ledger.js') })
  const file = path.join(tmp(), session + '.jsonl')
  fs.writeFileSync(file, out.map(l => JSON.stringify(l)).join('\n') + '\n{broken')
  return file
}

test('a transcript is split into tasks, and usage is counted once per message', () => {
  const [a, b, ...rest] = readTranscript(transcript('/sample/x'))
  assert.equal(rest.length, 0); assert.equal(a.tool_calls.length, 3); assert.equal(b.tool_calls.length, 1)
  assert.deepEqual(a.tool_calls.map(c => c.result.ok), [false, true, true]); assert.equal(a.tool_calls[1].result.created, true)
  assert.equal(a.tokens, 3300); assert.ok(Math.abs(a.cost - (3000 * 4 + 300 * 20) / 1e6) < 1e-9)
})
test('the hooks learn at the end of a turn and recall on the next prompt', () => {
  const root = tmp(); fs.mkdirSync(path.join(root, '.git')); fs.writeFileSync(path.join(root, 'round.js'), '')
  const e = env(), file = transcript(root)
  const stop = JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', transcript_path: file, cwd: root })
  const ask = s => cli(e, ['hook'], JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'fix invoice rounding', cwd: root })).stdout
  cli(e, ['hook'], stop); assert.equal(ask('s2'), '', 'learning is off at first')
  cli(e, ['enable']); const s = new Store(e.SIKKA_HOME); s.set('holdout', 0)
  assert.equal(cli(e, ['hook'], stop).status, 0); assert.equal(s.procedures().length, 1)
  assert.match(JSON.parse(ask('s2')).hookSpecificOutput.additionalContext, /round\.js/)
  assert.equal(cli(e, ['hook'], 'not json').status, 0); assert.ok(fs.existsSync(path.join(e.SIKKA_HOME, 'hook-errors.log')))
})
test('hook setup keeps other settings and can be undone', () => {
  const e = env(), f = path.join(e.CLAUDE_CONFIG_DIR, 'settings.json')
  const mine = { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }
  fs.writeFileSync(f, JSON.stringify(mine))
  cli(e, ['hooks']); cli(e, ['hooks'])
  const s = JSON.parse(fs.readFileSync(f)); assert.equal(s.hooks.Stop.length, 2); assert.equal(s.hooks.UserPromptSubmit.length, 1); assert.equal(s.model, 'x')
  cli(e, ['hooks', '--remove']); assert.deepEqual(JSON.parse(fs.readFileSync(f)), mine)
})
test('ingest, list and prune work from the command line', () => {
  const e = env(); cli(e, ['enable'])
  const run = calls => cli(e, ['ingest', '-'], JSON.stringify({ session_id: 'r', task_description: 'Rotate the TLS cert', cwd: '/sample/x', tool_calls: calls }))
  assert.match(run([{ name: 'shell', input: { command: 'certbot renew' }, result: { ok: true } }]).stdout, /Stored/)
  assert.equal(run([]).status, 1)
  const id = JSON.parse(cli(e, ['list', '--all', '--json']).stdout)[0]?.id
  if (id) assert.match(cli(e, ['prune', id]).stdout, /Removed/)
})
test('the server answers this machine only', async t => {
  const store = new Store(tmp()); loadSample(store)
  const server = await serve(store, { port: 0 }), { port } = server.address(); t.after(() => server.close())
  const ask = (method, url, { body, headers = {} } = {}) => new Promise((ok, no) => { const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, async res => { let s = ''; for await (const c of res) s += c; ok({ status: res.statusCode, body: s }) }); r.on('error', no); r.end(body && JSON.stringify(body)) })
  const state = JSON.parse((await ask('GET', '/api/state')).body)
  assert.ok(state.procedures.length > 5 && state.edges.length >= 3)
  assert.equal((await ask('GET', '/api/state', { headers: { host: 'evil.example' } })).status, 403)
  assert.equal((await ask('POST', '/api/remove', { body: { id: 'x' }, headers: { origin: 'https://evil.example' } })).status, 403)
  assert.equal((await ask('POST', '/api/remove', { body: { id: 'x' }, headers: { 'content-type': 'text/plain' } })).status, 415)
  assert.equal((await ask('GET', '/..%2fpackage.json')).status, 404)
  assert.equal((await ask('POST', '/v1/extract', { body: { session_id: 'a' } })).status, 400)
  const x = JSON.parse((await ask('POST', '/v1/extract', { body: { session_id: 'a', task_description: 'Rotate cert', tool_calls: [{ name: 'shell', input: { command: 'certbot renew' }, result: { exit_code: 0 } }] } })).body)
  assert.equal(x.verify, 'certbot renew')
})
test('MCP answers the old and the new protocol, read-only', async () => {
  const s = new Store(tmp()), m = (method, params) => handle(s, { jsonrpc: '2.0', id: 1, method, params })
  assert.equal((await m('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18')
  assert.equal((await m('tools/list')).result.tools.length, 5)
  const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }
  assert.equal((await m('server/discover', { _meta })).result.resultType, 'complete')
  assert.match((await m('tools/call', { name: 'sikka_recall', arguments: { task: 'Fix the auth bug' }, _meta })).result.content[0].text, /No match/)
  assert.equal((await m('tools/call', { name: 'sikka_recall', arguments: {} })).error.code, -32602)
  assert.equal(await handle(s, { jsonrpc: '2.0', method: 'notifications/initialized' }), null)
})
test('the package holds everything the program needs, and nothing private', async () => {
  const { execFileSync } = await import('node:child_process')
  const [{ files }] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: new URL('..', import.meta.url), encoding: 'utf8', shell: process.platform === 'win32' })), names = files.map(f => f.path)
  for (const f of ['bin/sikka.js', 'src/server.js', 'web/index.html', 'web/map.js', 'web/fonts/OFL-hostgrotesk.txt', 'bench/results/retrieval.json']) assert.ok(names.includes(f), f)
  assert.ok(!names.some(f => /\.db|judge-|^test|^dist|^site/.test(f)))
})
