// Has the code moved on since a procedure was proved? Asks git how often its files changed after that.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'

const run = promisify(execFile), cache = new Map()
/** Adds p.drift = [{file, commits}] to procedures of one project. Without git, or if git is slow, nothing is added. */
async function drift(root, procs) {
  if (!root || !procs.length || !fs.existsSync(root)) return
  const since = Math.min(...procs.map(p => p.updated)), hit = cache.get(root)
  let log = hit && hit.since <= since && Date.now() - hit.at < 60e3 ? hit.log : null
  if (!log) try {
    const only = procs.length === 1 ? ['--', ...procs[0].writes.filter(f => !/^[~/:-]/.test(f)).slice(0, 20).map(f => ':(literal)' + f)] : []
    if (only.length === 1) return
    const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-C', root, 'log', '-n', '3000', `--since=${Math.floor(since / 1000)}`, '--relative', '--no-renames', '--name-only', '--format=%x01%ct', '-z', ...only], { timeout: 1500, maxBuffer: 2e7 })
    log = stdout.split('\x01').slice(1).map(c => { const [t, ...files] = c.split('\0').map(x => x.trim()); return { t: +t * 1000, files: new Set(files.filter(Boolean)) } })
    if (!only.length) cache.set(root, { log, since, at: Date.now() })
  } catch { return }
  // One minute of room: the commit of the learned work itself is not a later change.
  for (const p of procs) p.drift = p.writes.map(file => ({ file, commits: log.filter(c => c.t > p.updated + 60e3 && c.files.has(file)).length })).filter(d => d.commits)
}
export async function withDrift(procs) {
  await Promise.all([...Map.groupBy(procs, p => p.root)].map(([root, ps]) => drift(root, ps))); return procs
}
