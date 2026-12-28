import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { handleCursorHook, readCodexTranscript, readCursorTranscript, readOpenCodeDb, readOpenCodeJson } from '../src/harnesses.js'
import { applyLessons } from '../src/lessons.js'
import { handle } from '../src/mcp.js'
import { BIN, connectCodex, connectCursor, connectOpenCode, hooks } from '../src/setup.js'
import { projectOf, Store } from '../src/store.js'
import { readTranscript } from '../src/transcript.js'

process.env.ROADBOOK_MODELS = '/nonexistent' // offline & deterministic

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'roadbook-harness-'))
const env = extra => ({
  ...process.env,
  ROADBOOK_MODELS: '/nonexistent',
  ROADBOOK_HOME: tmp(),
  CLAUDE_CONFIG_DIR: tmp(),
  CODEX_HOME: tmp(),
  CURSOR_CONFIG_DIR: tmp(),
  XDG_CONFIG_HOME: tmp(),
  XDG_DATA_HOME: tmp(),
  OPENCODE_DATA: tmp(),
  ...extra,
})
const cli = (e, args, { input, cwd = os.tmpdir() } = {}) =>
  spawnSync(process.execPath, [BIN, ...args], { env: e, input, encoding: 'utf8', cwd })

function git(dir, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=tester', '-c', 'user.email=tester@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
}

function makeRepo(files = { 'src/app.js': 'export const app = 1\n' }) {
  const dir = fs.realpathSync(tmp())
  git(dir, 'init', '-q')
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, body)
  }
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'init')
  return dir
}

// =============================================================================
// 1. Claude Code Subagent Splicing & Error Fingerprinting (src/transcript.js)
// =============================================================================

test('Claude Code transcript splices subagent tool calls, merges & dedupes usage, and scrubs failed stderr', () => {
  const dir = tmp(), repo = makeRepo({ 'src/invoice.js': 'export const x = 1\n' })
  const session = 'sess-parent-1'
  const parentFile = path.join(dir, `${session}.jsonl`)
  const subDir = path.join(dir, session, 'subagents')
  fs.mkdirSync(subDir, { recursive: true })
  const subFile = path.join(subDir, 'agent-sub1.jsonl')

  const secret = 'sk-proj-' + 'SuperSecretToken123456'
  const base = { sessionId: session, cwd: repo, timestamp: '2026-12-20T10:00:00Z' }

  // Subagent performs Edit + passing Bash npm test, with one unique message id and one duplicate message id
  const subLines = [
    { ...base, isSidechain: true, type: 'assistant', message: { id: 'm-shared', model: 'claude-opus-5-6', usage: { input_tokens: 500, output_tokens: 50 }, content: [{ type: 'tool_use', id: 'st1', name: 'Edit', input: { file_path: path.join(repo, 'src/invoice.js') } }] } },
    { ...base, isSidechain: true, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'st1', content: 'ok' }] } },
    { ...base, isSidechain: true, type: 'assistant', message: { id: 'm-sub-only', model: 'claude-opus-5-6', usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'tool_use', id: 'st2', name: 'Bash', input: { command: 'npm test' } }] } },
    { ...base, isSidechain: true, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'st2', content: '3 passed' }] } },
  ]
  fs.writeFileSync(subFile, subLines.map(l => JSON.stringify(l)).join('\n'))

  // Parent fails a Bash command with secret in stderr, then spawns Agent sub1
  const parentLines = [
    { ...base, type: 'user', message: { role: 'user', content: 'Fix invoice rounding with subagent' } },
    { ...base, type: 'assistant', message: { id: 'm-shared', model: 'claude-opus-5-6', usage: { input_tokens: 500, output_tokens: 50 }, content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } },
    { ...base, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: `RAW_STDERR_LINE\nError: ECONNREFUSED connecting with token=${secret} at 127.0.0.1:54321` }] } },
    { ...base, type: 'assistant', message: { id: 'm-parent-2', model: 'claude-opus-5-6', usage: { input_tokens: 200, output_tokens: 20 }, content: [{ type: 'tool_use', id: 't2', name: 'Agent', input: { description: 'fix invoice' } }] } },
    { ...base, type: 'user', toolUseResult: { agentId: 'sub1' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'done' }] } },
  ]
  fs.writeFileSync(parentFile, parentLines.map(l => JSON.stringify(l)).join('\n'))

  const traces = readTranscript(parentFile)
  assert.equal(traces.length, 1)
  const tr = traces[0]
  // Calls: failed Bash, Agent, spliced Edit, spliced passing Bash
  assert.deepEqual(tr.tool_calls.map(c => c.name), ['Bash', 'Agent', 'Edit', 'Bash'])
  // Usage merged & deduped: m-shared (550) + m-parent-2 (220) + m-sub-only (1100) = 1870
  assert.equal(tr.tokens, 1870)

  // Failed Bash call has scrubbed error_sig + error_hash, never raw stderr or secret
  const failed = tr.tool_calls[0]
  assert.equal(failed.result.ok, false)
  assert.ok(failed.result.error_hash)
  assert.equal(failed.result.error_code, 'ECONNREFUSED')
  assert.match(failed.result.error_sig, /\[secret\]/)
  const serialized = JSON.stringify(tr)
  assert.doesNotMatch(serialized, /SuperSecretToken123456/)
  assert.doesNotMatch(serialized, /RAW_STDERR_LINE/)

  // Recording into Store proves the task via spliced subagent steps and keeps secrets out of SQLite
  const store = new Store(tmp())
  store.set('consent', 'on')
  const rec = store.record(tr)
  assert.equal(rec.stored, true)
  assert.equal(rec.proof, 'strong')
  assert.equal(store.hazards().length, 1)
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const dbBytes = fs.readFileSync(path.join(store.dir, 'roadbook.db'))
  assert.equal(dbBytes.includes('SuperSecretToken123456'), false)
  assert.equal(dbBytes.includes('RAW_STDERR_LINE'), false)
})

// =============================================================================
// 2. Codex CLI Rollout Parser (src/harnesses.js)
// =============================================================================

test('readCodexTranscript parses rollout JSONL with shell arrays, apply_patch, token_count, errors, and refusals', () => {
  const repo = makeRepo({ 'src/auth.js': 'export const auth = 1\n' })
  const file = path.join(tmp(), 'rollout-2026-12-20.jsonl')
  const lines = [
    { timestamp: '2026-12-20T12:00:00Z', type: 'session_meta', payload: { id: 'codex-s1', cwd: repo, model: 'gpt-5.3-codex' } },
    { timestamp: '2026-12-20T12:00:01Z', type: 'turn_context', payload: { cwd: repo, model: 'gpt-5.3-codex' } },
    { timestamp: '2026-12-20T12:00:02Z', type: 'event_msg', payload: { type: 'user_message', message: 'Fix auth token verification' } },
    { timestamp: '2026-12-20T12:00:03Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1200 }, last_token_usage: { total_tokens: 400 } } } },
    // Failed bash call (array form)
    { timestamp: '2026-12-20T12:00:04Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'] }) } },
    { timestamp: '2026-12-20T12:00:05Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: 'TypeError: Cannot read properties of undefined', metadata: { exit_code: 1 } }) } },
    // Refused command
    { timestamp: '2026-12-20T12:00:06Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c2', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'rm -rf /tmp/foo'] }) } },
    { timestamp: '2026-12-20T12:00:07Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: 'Command rejected by user' } },
    // custom_tool_call apply_patch
    { timestamp: '2026-12-20T12:00:08Z', type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c3', name: 'apply_patch', input: '*** Update File: src/auth.js\n@@ -1 +1 @@\n-export const auth = 1\n+export const auth = 2\n' } },
    { timestamp: '2026-12-20T12:00:09Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c3', output: 'Success' } },
    // Passing test call + cumulative token delta (+600)
    { timestamp: '2026-12-20T12:00:10Z', type: 'response_item', payload: { type: 'function_call', call_id: 'c4', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'] }) } },
    { timestamp: '2026-12-20T12:00:11Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c4', output: JSON.stringify({ output: '5 passed', metadata: { exit_code: 0 } }) } },
    { timestamp: '2026-12-20T12:00:12Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1800 }, last_token_usage: { total_tokens: 600 } } } },
  ]
  fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n'))

  const traces = readCodexTranscript(file)
  assert.equal(traces.length, 1)
  const tr = traces[0]
  assert.equal(tr.harness, 'codex')
  assert.equal(tr.model, 'gpt-5.3-codex')
  assert.equal(tr.tokens, 1000) // 400 (first last_token_usage) + (1800 - 1200)
  assert.equal(tr.tool_calls[0].input.command, 'npm test')
  assert.equal(tr.tool_calls[0].result.ok, false)
  assert.equal(tr.tool_calls[0].result.error_code, 'TypeError')
  assert.equal(tr.tool_calls[1].result.refused, true)
  assert.equal(tr.tool_calls[2].name, 'apply_patch')
  assert.equal(tr.tool_calls[3].result.ok, true)

  const store = new Store(tmp())
  store.set('consent', 'on')
  const rec = store.record(tr)
  assert.equal(rec.stored, true)
  assert.equal(rec.proof, 'strong')
  assert.deepEqual(rec.writes, ['src/auth.js'])
  assert.equal(store.procedures()[0].harness, 'codex')
  assert.equal(store.hazards().length, 1)
})

test('Codex checks only prove a change once the matching process exits successfully', t => {
  const file = path.join(tmp(), 'rollout-check.jsonl'), repo = makeRepo()
  const store = new Store(tmp())
  t.after(() => store.close())
  store.set('consent', 'on')
  const lines = [
    { type: 'session_meta', payload: { id: 'codex-check', cwd: repo } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Fix app startup' } },
  ]
  const call = (name, args, status, output = '') => {
    const call_id = String(lines.length)
    lines.push({ type: 'response_item', payload: { type: 'function_call', name, call_id, arguments: JSON.stringify(args) } })
    lines.push({ type: 'response_item', payload: { type: 'function_call_output', call_id, output: `Wall time: 1.0 seconds\n${status}\nOutput:\n${output}` } })
  }
  const read = () => {
    fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n'))
    return readCodexTranscript(file)[0]
  }
  call('exec_command', { cmd: 'echo 2 > src/app.js' }, 'Process exited with code 0')
  call('exec_command', { cmd: 'npm test' }, 'Process running with session ID 42', '3 passed')
  assert.equal(store.record(read()).stored, false)
  call('write_stdin', { session_id: 42, chars: '' }, 'Process running with session ID 42', 'Exit code: 0')
  call('write_stdin', { session_id: 17, chars: '' }, 'Process exited with code 0')
  assert.equal(store.record(read()).stored, false)
  call('write_stdin', { session_id: 42, chars: '' }, 'Process exited with code 1', '1 failed')
  assert.equal(store.record(read()).outcome, 'failed')

  call('exec_command', { cmd: 'npm test' }, 'Process running with session ID 43')
  call('write_stdin', { session_id: 43, chars: '' }, 'Process exited with code 0', '4 passed')
  const rec = store.record(read())
  assert.equal(rec.stored, true)
  assert.equal(rec.proof, 'strong')
  assert.equal(rec.verify, 'npm test')
})

// =============================================================================
// 3. OpenCode Gen-2 SQLite (classic + consolidated) & Gen-1 JSON (src/harnesses.js)
// =============================================================================

test('readOpenCodeDb handles classic session/message/part and consolidated session_v2/session_message', () => {
  const repo = makeRepo({ 'src/cart.ts': 'export const cart = 1\n' })

  // Classic Gen-2 schema: session + message + part
  const dbPath1 = path.join(tmp(), 'opencode.db')
  const db1 = new DatabaseSync(dbPath1)
  db1.exec(`
    CREATE TABLE project(id TEXT PRIMARY KEY, worktree TEXT);
    CREATE TABLE session(id TEXT PRIMARY KEY, project_id TEXT, directory TEXT);
    CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part(id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
  `)
  db1.prepare('INSERT INTO project VALUES(?,?)').run('proj1', repo)
  db1.prepare('INSERT INTO session VALUES(?,?,?)').run('ses_db1', 'proj1', repo)
  db1.prepare('INSERT INTO message VALUES(?,?,?,?)').run('m1', 'ses_db1', 1766000000000, JSON.stringify({ role: 'user' }))
  db1.prepare('INSERT INTO part VALUES(?,?,?,?,?)').run('p1', 'm1', 'ses_db1', 1766000000001, JSON.stringify({ type: 'text', text: 'Fix cart discount calculation' }))
  db1.prepare('INSERT INTO message VALUES(?,?,?,?)').run('m2', 'ses_db1', 1766000001000, JSON.stringify({ role: 'assistant', modelID: 'claude-sonnet-5-6', cost: 0.04, tokens: { input: 800, output: 120 } }))
  db1.prepare('INSERT INTO part VALUES(?,?,?,?,?)').run('p2', 'm2', 'ses_db1', 1766000001001, JSON.stringify({
    type: 'tool', tool: 'edit', state: { status: 'completed', input: { filePath: path.join(repo, 'src/cart.ts') }, output: 'updated' },
  }))
  db1.prepare('INSERT INTO part VALUES(?,?,?,?,?)').run('p3', 'm2', 'ses_db1', 1766000002000, JSON.stringify({
    type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'npm test -- cart' }, metadata: { exitCode: 0 }, output: '4 passed' },
  }))
  db1.close()

  const t1 = readOpenCodeDb(dbPath1)
  assert.equal(t1.length, 1)
  assert.equal(t1[0].harness, 'opencode')
  assert.equal(t1[0].tokens, 920)
  assert.equal(t1[0].cost, 0.04)
  assert.equal(t1[0].tool_calls[0].input.file_path, path.join(repo, 'src/cart.ts'))

  const store = new Store(tmp())
  store.set('consent', 'on')
  const r = store.record(t1[0])
  assert.equal(r.stored, true)
  assert.equal(store.procedures()[0].harness, 'opencode')

  // Consolidated schema: session_v2 + session_message with inline parts
  const dbPath2 = path.join(tmp(), 'opencode-v2.db')
  const db2 = new DatabaseSync(dbPath2)
  db2.exec(`
    CREATE TABLE session_v2(id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT, role TEXT, model_id TEXT, tokens TEXT, cost REAL, created_at INTEGER, parts TEXT);
  `)
  db2.prepare('INSERT INTO session_v2 VALUES(?,?)').run('ses_v2', repo)
  db2.prepare('INSERT INTO session_message VALUES(?,?,?,?,?,?,?,?)').run('m1', 'ses_v2', 'user', null, null, null, 1766000000, JSON.stringify([{ type: 'text', text: 'Update cart rules' }]))
  db2.prepare('INSERT INTO session_message VALUES(?,?,?,?,?,?,?,?)').run('m2', 'ses_v2', 'assistant', 'gpt-5', JSON.stringify({ total: 500 }), 0.02, 1766000010, JSON.stringify([
    { type: 'tool', tool: 'edit', state: { status: 'completed', input: { filePath: path.join(repo, 'src/cart.ts') } } },
    { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'npm test' }, metadata: { exit_code: 0 } } },
  ]))
  db2.close()

  const t2 = readOpenCodeDb(dbPath2)
  assert.equal(t2.length, 1)
  assert.equal(t2[0].harness, 'opencode')
  assert.equal(t2[0].session_id, 'ses_v2')
  assert.equal(t2[0].tokens, 500)
})

test('readOpenCodeJson reads Gen-1 JSON storage layout and skips seen sessions', () => {
  const storage = tmp(), repo = makeRepo({ 'src/tax.ts': 'export const tax = 1\n' })
  fs.mkdirSync(path.join(storage, 'project'), { recursive: true })
  fs.mkdirSync(path.join(storage, 'session', 'p1'), { recursive: true })
  fs.mkdirSync(path.join(storage, 'message', 'ses_json1'), { recursive: true })
  fs.mkdirSync(path.join(storage, 'part', 'msg_1'), { recursive: true })
  fs.mkdirSync(path.join(storage, 'part', 'msg_2'), { recursive: true })

  fs.writeFileSync(path.join(storage, 'project', 'p1.json'), JSON.stringify({ id: 'p1', worktree: repo }))
  fs.writeFileSync(path.join(storage, 'session', 'p1', 'ses_json1.json'), JSON.stringify({ id: 'ses_json1', projectID: 'p1' }))
  fs.writeFileSync(path.join(storage, 'message', 'ses_json1', 'msg_1.json'), JSON.stringify({ id: 'msg_1', role: 'user', time: { created: 1000 } }))
  fs.writeFileSync(path.join(storage, 'part', 'msg_1', 'prt_1.json'), JSON.stringify({ type: 'text', text: 'Fix tax calculation' }))
  fs.writeFileSync(path.join(storage, 'message', 'ses_json1', 'msg_2.json'), JSON.stringify({ id: 'msg_2', role: 'assistant', modelID: 'sonnet', tokens: { input: 300, output: 40 }, time: { created: 2000 } }))
  fs.writeFileSync(path.join(storage, 'part', 'msg_2', 'prt_1.json'), JSON.stringify({ type: 'tool', tool: 'edit', state: { status: 'completed', input: { filePath: path.join(repo, 'src/tax.ts') } } }))
  fs.writeFileSync(path.join(storage, 'part', 'msg_2', 'prt_2.json'), JSON.stringify({ type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'npm test' }, metadata: { exitCode: 0 } } }))

  const traces = readOpenCodeJson(storage)
  assert.equal(traces.length, 1)
  assert.equal(traces[0].harness, 'opencode')
  assert.equal(traces[0].cwd, repo)
  assert.equal(traces[0].tool_calls.length, 2)

  // Already-seen session is skipped
  assert.equal(readOpenCodeJson(storage, new Set(['ses_json1'])).length, 0)
})

// =============================================================================
// 4. Cursor Live Hooks & Transcript (src/harnesses.js)
// =============================================================================

test('handleCursorHook runs full lifecycle without saving file contents or raw stderr, returns hazard reflex, and cleans live buffer', async t => {
  const prevHome = process.env.ROADBOOK_HOME
  const pHome = tmp()
  process.env.ROADBOOK_HOME = pHome
  t.after(() => {
    if (prevHome === undefined) delete process.env.ROADBOOK_HOME
    else process.env.ROADBOOK_HOME = prevHome
  })

  const repo = makeRepo({ 'src/worker.ts': 'export const w = 1\n' })
  const store = new Store(pHome)
  store.set('consent', 'on')
  store.set('holdout', 0)

  // Seed a proven hazard so failed afterShellExecution returns agentMessage reflex
  const knownErr = 'ERROR: canceling statement due to lock timeout on relation "orders"'
  store.record({
    session_id: 'seed-hz',
    task_description: 'Migrate orders schema',
    cwd: repo,
    tool_calls: [
      { name: 'Bash', input: { command: 'npm run migrate' }, result: { ok: false, error: knownErr } },
      { name: 'Bash', input: { command: 'systemctl stop worker' }, result: { ok: true } },
      { name: 'Bash', input: { command: 'npm run migrate' }, result: { ok: true } },
    ],
  })

  const convId = 'cursor-conv-42'
  const r1 = await handleCursorHook(store, { hook_event_name: 'beforeSubmitPrompt', conversation_id: convId, workspace_roots: [repo], prompt: 'Fix worker retry backoff' })
  assert.equal(r1.continue, true)

  // afterFileEdit with fake file contents in edits — must NEVER be saved to live buffer
  await handleCursorHook(store, {
    hook_event_name: 'afterFileEdit',
    conversation_id: convId,
    workspace_roots: [repo],
    file_path: path.join(repo, 'src/worker.ts'),
    edits: [{ old_string: 'PRIVATE_FILE_CONTENT_OLD', new_string: 'PRIVATE_FILE_CONTENT_NEW' }],
  })

  // Failed afterShellExecution matching seeded hazard + raw secret stderr
  const rawSecret = 'sk-proj-' + 'CursorStderrSecret9999'
  const rFail = await handleCursorHook(store, {
    hook_event_name: 'afterShellExecution',
    conversation_id: convId,
    workspace_roots: [repo],
    command: 'npm run migrate',
    exit_code: 1,
    stderr: `RAW_CURSOR_LINE\n${knownErr}\ntoken=${rawSecret}`,
  })
  assert.match(rFail.agentMessage || '', /<roadbook-hazard/)
  assert.match(rFail.agentMessage || '', /systemctl stop worker/)

  // Check live buffer file exists and contains NO file contents and NO raw stderr / secrets
  const liveDir = path.join(pHome, 'live')
  const liveFiles = fs.readdirSync(liveDir).filter(f => f.endsWith('.jsonl'))
  assert.equal(liveFiles.length, 1)
  const bufText = fs.readFileSync(path.join(liveDir, liveFiles[0]), 'utf8')
  assert.doesNotMatch(bufText, /PRIVATE_FILE_CONTENT_OLD|PRIVATE_FILE_CONTENT_NEW/)
  assert.doesNotMatch(bufText, /RAW_CURSOR_LINE|CursorStderrSecret9999/)

  // Passing test command
  await handleCursorHook(store, {
    hook_event_name: 'afterShellExecution',
    conversation_id: convId,
    workspace_roots: [repo],
    command: 'npm test',
    exit_code: 0,
    stdout: '8 passed',
  })

  // Stop records cursor procedure and deletes live buffer file
  await handleCursorHook(store, { hook_event_name: 'stop', conversation_id: convId, workspace_roots: [repo] })
  assert.equal(fs.readdirSync(liveDir).filter(f => f.endsWith('.jsonl')).length, 0)
  const cursorProc = store.procedures().find(p => p.title === 'Fix worker retry backoff')
  assert.ok(cursorProc)
  assert.equal(cursorProc.harness, 'cursor')
  assert.deepEqual(cursorProc.writes, ['src/worker.ts'])
})

test('readCursorTranscript parses Cursor JSONL transcript with target_file and tool_result', () => {
  const repo = makeRepo({ 'src/ui.tsx': 'export const UI = 1\n' })
  const file = path.join(tmp(), 'conv-1.jsonl')
  const lines = [
    { sessionId: 'cur-1', cwd: repo, timestamp: '2026-12-20T15:00:00Z', role: 'user', content: 'Fix button alignment' },
    { sessionId: 'cur-1', cwd: repo, timestamp: '2026-12-20T15:00:02Z', role: 'assistant', content: [{ type: 'tool_use', id: 'u1', name: 'edit_file', input: { target_file: path.join(repo, 'src/ui.tsx') } }] },
    { sessionId: 'cur-1', cwd: repo, timestamp: '2026-12-20T15:00:03Z', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'ok' }] },
    { sessionId: 'cur-1', cwd: repo, timestamp: '2026-12-20T15:00:04Z', role: 'assistant', content: [{ type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'npm test' } }] },
    { sessionId: 'cur-1', cwd: repo, timestamp: '2026-12-20T15:00:05Z', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u2', exit_code: 0, content: 'all passed' }] },
  ]
  fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n'))
  const traces = readCursorTranscript(file)
  assert.equal(traces.length, 1)
  assert.equal(traces[0].harness, 'cursor')
  assert.equal(traces[0].tool_calls.length, 2)
})

// =============================================================================
// 5. Connectors (src/setup.js)
// =============================================================================

test('hooks, connectCodex, connectCursor, and connectOpenCode install with backups and remove cleanly', t => {
  const saved = {
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    CODEX_HOME: process.env.CODEX_HOME,
    CURSOR_CONFIG_DIR: process.env.CURSOR_CONFIG_DIR,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  }
  const cDir = tmp(), xDir = tmp(), uDir = tmp(), oDir = tmp()
  process.env.CLAUDE_CONFIG_DIR = cDir
  process.env.CODEX_HOME = xDir
  process.env.CURSOR_CONFIG_DIR = uDir
  process.env.XDG_CONFIG_HOME = oDir
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  // Claude Code hooks: UserPromptSubmit, PostToolUseFailure, Stop
  const claudeSettings = path.join(cDir, 'settings.json')
  const origClaude = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo keep' }] }] } }
  fs.writeFileSync(claudeSettings, JSON.stringify(origClaude))
  hooks(true)
  assert.ok(fs.existsSync(claudeSettings + '.before-roadbook'))
  const claudeInstalled = JSON.parse(fs.readFileSync(claudeSettings, 'utf8'))
  assert.equal(claudeInstalled.hooks.UserPromptSubmit.length, 1)
  assert.equal(claudeInstalled.hooks.PostToolUseFailure.length, 1)
  assert.equal(claudeInstalled.hooks.PostToolUseFailure[0].matcher, 'Bash')
  assert.equal(claudeInstalled.hooks.Stop.length, 2)
  hooks(false)
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeSettings, 'utf8')), origClaude)

  // Codex CLI hooks
  const codexFile = path.join(xDir, 'hooks.json')
  const origCodex = { custom: true }
  fs.writeFileSync(codexFile, JSON.stringify(origCodex))
  connectCodex(true)
  assert.ok(fs.existsSync(codexFile + '.before-roadbook'))
  const codexInstalled = JSON.parse(fs.readFileSync(codexFile, 'utf8'))
  assert.equal(codexInstalled.hooks.UserPromptSubmit.length, 1)
  assert.equal(codexInstalled.hooks.PostToolUseFailure.length, 1)
  assert.equal(codexInstalled.hooks.Stop.length, 1)
  connectCodex(false)
  assert.deepEqual(JSON.parse(fs.readFileSync(codexFile, 'utf8')), origCodex)

  // Cursor hooks
  const cursorFile = path.join(uDir, 'hooks.json')
  const origCursor = { version: 1, hooks: { stop: [{ command: 'echo mine' }] } }
  fs.writeFileSync(cursorFile, JSON.stringify(origCursor))
  connectCursor(true)
  assert.ok(fs.existsSync(cursorFile + '.before-roadbook'))
  const cursorInstalled = JSON.parse(fs.readFileSync(cursorFile, 'utf8'))
  for (const ev of ['beforeSubmitPrompt', 'afterFileEdit', 'afterShellExecution', 'stop']) {
    assert.ok(cursorInstalled.hooks[ev].some(h => h.command.includes(BIN)), `missing ${ev}`)
  }
  connectCursor(false)
  assert.deepEqual(JSON.parse(fs.readFileSync(cursorFile, 'utf8')), origCursor)

  // OpenCode MCP config
  const ocFile = path.join(oDir, 'opencode', 'opencode.json')
  fs.mkdirSync(path.dirname(ocFile), { recursive: true })
  const origOc = { theme: 'dark', mcp: { other: { type: 'local', command: ['echo'] } } }
  fs.writeFileSync(ocFile, JSON.stringify(origOc))
  connectOpenCode(true)
  assert.ok(fs.existsSync(ocFile + '.before-roadbook'))
  const ocInstalled = JSON.parse(fs.readFileSync(ocFile, 'utf8'))
  assert.equal(ocInstalled.mcp.roadbook.type, 'local')
  assert.ok(ocInstalled.mcp.roadbook.command.includes(BIN))
  connectOpenCode(false)
  assert.deepEqual(JSON.parse(fs.readFileSync(ocFile, 'utf8')), origOc)
})

// =============================================================================
// 6. Safe Fenced Lessons Sync (src/lessons.js)
// =============================================================================

test('applyLessons manages fenced blocks safely: preserves human text & CRLF, idempotent, dry-run, filters unsafe, refuses symlinks & bad fences', () => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'present.js'), 'export const ok = 1\n')
  const items = [
    { kind: 'fails', target: 'make old', line: 'Do not run `make old`. It has failed every time.' },
    { kind: 'search', target: 'foo', file: 'present.js', line: 'For `foo`, start in `present.js`.' },
    { kind: 'search', target: 'gone', file: 'missing.js', line: 'For `gone`, start in `missing.js`.' },
    { kind: 'fails', target: 'secret', line: 'Do not run `cmd [secret]`.' },
    { kind: 'fails', target: 'inject', line: 'Bad <!-- comment --> injection.' },
  ]

  // Existing file with CRLF + human prose
  const md = path.join(dir, 'CLAUDE.md')
  const header = '# Team Rules\r\n\r\nKeep commits small.\r\n'
  fs.writeFileSync(md, header)

  // Dry run returns diff and does NOT modify file
  const dry = applyLessons('CLAUDE.md', items, { root: dir, dryRun: true })
  assert.equal(dry.changed, true)
  assert.equal(dry.count, 2)
  assert.match(dry.diff, /make old/)
  assert.equal(fs.readFileSync(md, 'utf8'), header)

  // Apply writes fenced block, preserves CRLF & human text byte-for-byte, filters secret/comment/missing file
  const applied = applyLessons('CLAUDE.md', items, { root: dir })
  assert.equal(applied.changed, true)
  assert.equal(applied.count, 2)
  const content = fs.readFileSync(md, 'utf8')
  assert.ok(content.startsWith(header + '\r\n<!-- roadbook:lessons:start -->\r\n'))
  assert.ok(content.includes('\r\n<!-- roadbook:lessons:end -->\r\n'))
  assert.doesNotMatch(content, /missing\.js|\[secret\]|injection/)

  // Idempotent second run
  const again = applyLessons('CLAUDE.md', items, { root: dir })
  assert.equal(again.changed, false)
  assert.equal(again.diff, '')
  assert.equal(fs.readFileSync(md, 'utf8'), content)

  // Updating fence preserves surrounding human footer byte-for-byte
  const withFooter = content + '\r\n## Footer\r\nDo not touch.\r\n'
  fs.writeFileSync(md, withFooter)
  const updated = applyLessons('CLAUDE.md', [items[0]], { root: dir })
  assert.equal(updated.changed, true)
  assert.equal(updated.count, 1)
  const afterUpdate = fs.readFileSync(md, 'utf8')
  assert.ok(afterUpdate.startsWith(header + '\r\n<!-- roadbook:lessons:start -->\r\n'))
  assert.ok(afterUpdate.endsWith('<!-- roadbook:lessons:end -->\r\n\r\n## Footer\r\nDo not touch.\r\n'))

  // Refuses symlinks
  const outside = path.join(tmp(), 'outside.md')
  fs.writeFileSync(outside, 'secret')
  fs.symlinkSync(outside, path.join(dir, 'LINK.md'))
  assert.throws(() => applyLessons('LINK.md', items, { root: dir }), /link/)

  // Refuses malformed / unbalanced fences
  for (const broken of [
    '<!-- roadbook:lessons:start -->\nonly start\n',
    'only end\n<!-- roadbook:lessons:end -->\n',
    '<!-- roadbook:lessons:end -->\n<!-- roadbook:lessons:start -->\n',
    '<!-- roadbook:lessons:start -->\n<!-- roadbook:lessons:start -->\n<!-- roadbook:lessons:end -->\n<!-- roadbook:lessons:end -->\n',
  ]) {
    const badFile = path.join(dir, 'BAD.md')
    fs.writeFileSync(badFile, broken)
    assert.throws(() => applyLessons('BAD.md', items, { root: dir }), /mismatched roadbook lesson markers/)
  }
})

// =============================================================================
// 7. Full MCP Server (src/mcp.js)
// =============================================================================

test('MCP server supports legacy & modern handshakes, 8 tools, resources, templates, prompts, and cache scopes', async () => {
  const store = new Store(tmp())
  store.set('consent', 'on')
  const cwd = process.cwd()
  const errMsg = 'ERROR: canceling statement due to lock timeout on relation "orders"'

  // Record 2 runs in current project so procedure, hazard, and recurring dead-end lesson all exist
  for (const n of [1, 2]) {
    store.record({
      session_id: `mcp-${n}`,
      task_description: 'Verify scrub module behavior',
      cwd,
      tool_calls: [
        { name: 'Bash', input: { command: 'make obsolete-task' }, result: { ok: false } },
        { name: 'Bash', input: { command: 'npm run migrate' }, result: { ok: false, error: errMsg } },
        { name: 'Edit', input: { file_path: path.join(cwd, 'src/scrub.js') }, result: { ok: true } },
        { name: 'Bash', input: { command: 'npm run migrate' }, result: { ok: true } },
        { name: 'Bash', input: { command: 'npm test' }, result: { ok: true } },
      ],
    })
  }
  const proc = store.procedures(projectOf(cwd).project)[0]
  assert.ok(proc)

  const m = (method, params) => handle(store, { jsonrpc: '2.0', id: 1, method, params })
  const modernMeta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }

  // Legacy handshake
  const init = await m('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  assert.ok(init.result.capabilities.tools)
  assert.ok(init.result.capabilities.resources)
  assert.ok(init.result.capabilities.prompts)

  // Modern handshake + unsupported version rejection
  const disc = await m('server/discover', { _meta: modernMeta })
  assert.equal(disc.result.resultType, 'complete')
  assert.deepEqual(disc.result.supportedVersions, ['2026-07-28'])
  assert.ok(disc.result.capabilities.tools && disc.result.capabilities.resources && disc.result.capabilities.prompts)
  assert.equal((await m('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } })).error.code, -32022)

  // Tools: 8 total
  const toolsRes = await m('tools/list', { _meta: modernMeta })
  assert.equal(toolsRes.result.tools.length, 8)
  assert.equal(toolsRes.result.cacheScope, 'public')
  const toolNames = new Set(toolsRes.result.tools.map(t => t.name))
  for (const expected of ['roadbook_recall', 'roadbook_show', 'roadbook_list', 'roadbook_plan', 'roadbook_explain_recall', 'roadbook_recover', 'roadbook_lessons', 'roadbook_context']) {
    assert.ok(toolNames.has(expected), `missing tool ${expected}`)
  }

  // roadbook_recover
  const recRes = await m('tools/call', { name: 'roadbook_recover', arguments: { error: errMsg, command: 'npm run migrate' } })
  assert.match(recRes.result.content[0].text, /<roadbook-hazard/)
  assert.match(recRes.result.content[0].text, /src\/scrub\.js/)

  // roadbook_lessons (with filter and invalid enum rejection)
  const lesRes = await m('tools/call', { name: 'roadbook_lessons', arguments: { kind: 'fails' } })
  assert.match(lesRes.result.content[0].text, /make obsolete-task/)
  assert.equal((await m('tools/call', { name: 'roadbook_lessons', arguments: { kind: 'bogus' } })).error.code, -32602)

  // roadbook_context (with files array -> returns recalled procedure + file hazard)
  const ctxRes = await m('tools/call', { name: 'roadbook_context', arguments: { task: 'Verify scrub module behavior', files: ['src/scrub.js'] } })
  assert.match(ctxRes.result.content[0].text, /<roadbook-memory/)
  assert.match(ctxRes.result.content[0].text, /<roadbook-hazard/)
  assert.equal((await m('tools/call', { name: 'roadbook_context', arguments: { task: 'x', files: 'not-an-array' } })).error.code, -32602)

  // Resources: 4 static + 1 template
  const resList = await m('resources/list', { _meta: modernMeta })
  assert.equal(resList.result.resources.length, 4)
  assert.equal(resList.result.cacheScope, 'public')

  const tmplList = await m('resources/templates/list', { _meta: modernMeta })
  assert.equal(tmplList.result.resourceTemplates.length, 1)
  assert.equal(tmplList.result.resourceTemplates[0].uriTemplate, 'roadbook://procedure/{id}')
  assert.equal(tmplList.result.cacheScope, 'public')

  // resources/read for all static resources + template + unknown URI
  const sumRead = await m('resources/read', { uri: 'roadbook://summary', _meta: modernMeta })
  assert.equal(sumRead.result.cacheScope, 'private')
  assert.match(sumRead.result.contents[0].text, /Procedures: 1/)

  const procsRead = await m('resources/read', { uri: 'roadbook://procedures', _meta: modernMeta })
  assert.equal(procsRead.result.cacheScope, 'private')
  assert.equal(JSON.parse(procsRead.result.contents[0].text).length, 1)

  const lesRead = await m('resources/read', { uri: 'roadbook://lessons', _meta: modernMeta })
  assert.match(lesRead.result.contents[0].text, /make obsolete-task/)

  const hzRead = await m('resources/read', { uri: 'roadbook://hazards', _meta: modernMeta })
  assert.equal(JSON.parse(hzRead.result.contents[0].text).length, 1)

  const oneRead = await m('resources/read', { uri: `roadbook://procedure/${encodeURIComponent(proc.id)}`, _meta: modernMeta })
  assert.equal(oneRead.result.cacheScope, 'private')
  assert.match(oneRead.result.contents[0].text, /<roadbook-memory/)

  assert.equal((await m('resources/read', { uri: 'roadbook://unknown' })).error.code, -32002)

  // Prompts: 2 total
  const pList = await m('prompts/list', { _meta: modernMeta })
  assert.equal(pList.result.prompts.length, 2)
  assert.equal(pList.result.cacheScope, 'public')

  const brief = await m('prompts/get', { name: 'roadbook_briefing', arguments: { task: 'Verify scrub module behavior' }, _meta: modernMeta })
  assert.equal(brief.result.cacheScope, 'private')
  assert.match(brief.result.messages[0].content.text, /<roadbook-briefing>/)
  assert.match(brief.result.messages[0].content.text, /<roadbook-memory/)
  assert.match(brief.result.messages[0].content.text, /<\/roadbook-briefing>/)

  const post = await m('prompts/get', { name: 'roadbook_postmortem', arguments: {}, _meta: modernMeta })
  assert.equal(post.result.cacheScope, 'private')
  assert.match(post.result.messages[0].content.text, /# Roadbook Postmortem/)
  assert.match(post.result.messages[0].content.text, /make obsolete-task/)

  assert.equal((await m('prompts/get', { name: 'roadbook_briefing', arguments: {} })).error.code, -32602)
})

// =============================================================================
// 8. CLI Integration (bin/roadbook.js via spawnSync)
// =============================================================================

test('CLI commands: doctor, hazards, recover, verify, export, aliases, lessons --apply, connect mcp, and BOM PostToolUseFailure hook', () => {
  const repo = makeRepo({ 'src/auth.js': 'export const auth = 1\n' })
  const e = env()
  assert.equal(cli(e, ['enable'], { cwd: repo }).status, 0)

  const errMsg = 'ERROR: canceling statement due to lock timeout on relation "orders"'
  const trace = (sid) => JSON.stringify({
    session_id: sid,
    task_description: 'Fix auth session expiration',
    cwd: repo,
    tool_calls: [
      { name: 'Bash', input: { command: 'make dead-end' }, result: { ok: false } },
      { name: 'Bash', input: { command: 'npm run migrate' }, result: { ok: false, error: errMsg } },
      { name: 'Edit', input: { file_path: path.join(repo, 'src/auth.js') }, result: { ok: true } },
      { name: 'Bash', input: { command: 'npm run migrate' }, result: { ok: true } },
      { name: 'Bash', input: { command: 'npm test' }, result: { ok: true } },
    ],
  })
  assert.equal(cli(e, ['ingest', '-'], { cwd: repo, input: trace('cli-1') }).status, 0)
  assert.equal(cli(e, ['ingest', '-'], { cwd: repo, input: trace('cli-2') }).status, 0)

  const procs = JSON.parse(cli(e, ['list', '--all', '--json'], { cwd: repo }).stdout)
  assert.equal(procs.length, 1)
  const prefix = procs[0].id.slice(0, 12)

  // doctor --json
  const docRes = cli(e, ['doctor', '--json'], { cwd: repo })
  assert.equal(docRes.status, 0, docRes.stderr)
  const doc = JSON.parse(docRes.stdout)
  assert.equal(doc.ok, true)
  assert.equal(doc.sqlite.ok, true)
  assert.equal(doc.database.userVersion, 3)
  assert.equal(doc.harnesses.length, 4)

  // hazards --all --json
  const hzRes = cli(e, ['hazards', '--all', '--json'], { cwd: repo })
  assert.equal(hzRes.status, 0)
  const hz = JSON.parse(hzRes.stdout)
  assert.equal(hz.length, 1)
  assert.equal(hz[0].errorCode, 'LOCK_TIMEOUT')

  // recover
  const recRes = cli(e, ['recover', errMsg, '--cmd', 'npm run migrate'], { cwd: repo })
  assert.equal(recRes.status, 0)
  assert.match(recRes.stdout, /<roadbook-hazard/)
  assert.match(recRes.stdout, /src\/auth\.js/)

  // verify --all
  const verRes = cli(e, ['verify', '--all'], { cwd: repo })
  assert.equal(verRes.status, 0)
  assert.match(verRes.stdout, /OK\s+/)

  // aliases <prefix> foo,bar
  const alSet = cli(e, ['aliases', prefix, 'login,session timeout'], { cwd: repo })
  assert.equal(alSet.status, 0)
  assert.match(alSet.stdout, /login, session timeout/)
  assert.match(cli(e, ['aliases', prefix], { cwd: repo }).stdout, /login, session timeout/)

  // export --skill, --agents, --to <dir> + overwrite protection
  const expSkill = cli(e, ['export', prefix, '--skill'], { cwd: repo })
  assert.equal(expSkill.status, 0)
  assert.match(expSkill.stdout, /^---\nname: fix-auth-session-expiration/)

  const expAgents = cli(e, ['export', prefix, '--agents'], { cwd: repo })
  assert.equal(expAgents.status, 0)
  assert.match(expAgents.stdout, /^- \*\*Fix auth session expiration\*\*/)

  const outDir = tmp()
  const expTo1 = cli(e, ['export', prefix, '--skill', '--to', outDir], { cwd: repo })
  assert.equal(expTo1.status, 0)
  const exportedFile = path.join(outDir, 'fix-auth-session-expiration', 'SKILL.md')
  assert.ok(fs.existsSync(exportedFile))
  // Overwrite protection without --force
  const expTo2 = cli(e, ['export', prefix, '--skill', '--to', outDir], { cwd: repo })
  assert.equal(expTo2.status, 1)
  assert.match(expTo2.stderr, /already exists/)
  // Succeeds with --force
  assert.equal(cli(e, ['export', prefix, '--skill', '--to', outDir, '--force'], { cwd: repo }).status, 0)

  // lessons --apply --dry-run & --apply
  const lesDry = cli(e, ['lessons', '--apply', '--dry-run'], { cwd: repo })
  assert.equal(lesDry.status, 0)
  assert.match(lesDry.stdout, /make dead-end/)
  assert.equal(fs.existsSync(path.join(repo, 'CLAUDE.md')), false)

  const lesApp = cli(e, ['lessons', '--apply'], { cwd: repo })
  assert.equal(lesApp.status, 0)
  assert.match(fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8'), /<!-- roadbook:lessons:start -->[\s\S]*make dead-end[\s\S]*<!-- roadbook:lessons:end -->/)

  // connect mcp
  const mcpOut = cli(e, ['connect', 'mcp'], { cwd: repo })
  assert.equal(mcpOut.status, 0)
  assert.match(mcpOut.stdout, /Claude Code[\s\S]*Codex CLI[\s\S]*Cursor[\s\S]*OpenCode/)
  const mcpJson = JSON.parse(cli(e, ['connect', 'mcp', '--json'], { cwd: repo }).stdout)
  assert.ok(mcpJson.claude && mcpJson.codex && mcpJson.cursor && mcpJson.opencode)

  // PostToolUseFailure hook with UTF-8 BOM emits <roadbook-hazard>
  const bomPayload = '\uFEFF' + JSON.stringify({
    hook_event_name: 'PostToolUseFailure',
    session_id: 'bom-session-1',
    cwd: repo,
    tool_input: { command: 'npm run migrate' },
    error: errMsg,
  })
  const hookRes = cli(e, ['hook'], { cwd: repo, input: bomPayload })
  assert.equal(hookRes.status, 0)
  const parsed = JSON.parse(hookRes.stdout)
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'PostToolUseFailure')
  assert.match(parsed.hookSpecificOutput.additionalContext, /<roadbook-hazard/)
})
