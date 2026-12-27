import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chunk, search } from '../src/search.js'
import { Store } from '../src/store.js'
import { readConversation } from '../src/transcript.js'

const talk = (...said) => said.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content }))
const sessions = [talk('Plan my trip to Kyoto in April', 'Sure.'), talk('The payment webhook times out', 'Raise the gateway limit.'), talk('Water the ferns', 'Weekly.')]

test('search finds by words, and by meaning when a model is there', async () => {
  assert.equal((await search('why did the webhook time out?', sessions))[0].index, 1)
  // A stand-in model: "greenery" means the ferns, which share no word with it.
  const vec = t => Float32Array.from(/fern|greenery/i.test(t) ? [1, 0] : [0, 1])
  const model = { query: async q => vec(q), passages: async ts => ts.map(vec) }
  const top = (await search('greenery', sessions, model))[0]
  assert.equal(top.index, 2)
  assert.match(top.passage, /ferns/)
  assert.deepEqual(await search('x', []), [])
})

test('chunk keeps every character of long turns', () => {
  const long = 'a'.repeat(2500)
  assert.equal(chunk([{ role: 'user', content: long }]).join(''), 'user: ' + long)
})

test('search vectors are worked out once, and the passage is not stored', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-')), s = new Store(dir)
  let calls = 0
  const compute = async ts => { calls += ts.length; return ts.map(t => Float32Array.from([t.length, 1])) }
  await s.vectors(['secret plan', 'b'], compute)
  const again = await s.vectors(['secret plan', 'b', 'ccc'], compute)
  assert.equal(calls, 3)
  assert.deepEqual([...again[0]], [11, 1])
  s.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  assert.ok(!fs.readFileSync(path.join(dir, 'roadbook.db')).includes('secret plan'))
  s.close()
})

test('a conversation is what was said, not what was run', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-')), 's.jsonl')
  const line = (type, content) => JSON.stringify({ type, sessionId: 's1', cwd: '/x', timestamp: '2026-01-02T00:00:00Z', message: { content } })
  fs.writeFileSync(file, [line('user', 'Why is it slow?'), line('assistant', [{ type: 'text', text: 'The index is missing.' }, { type: 'tool_use', id: '1', name: 'Bash', input: { command: 'ls' } }]), line('user', [{ type: 'tool_result', tool_use_id: '1', content: 'output' }])].join('\n'))
  assert.deepEqual(readConversation(file).turns.map(t => t.content), ['Why is it slow?', 'The index is missing.'])
})
