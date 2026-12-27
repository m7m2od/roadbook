// Team memory without a server: a shared procedure is a file in the repository, so it is reviewed and travels like code.
// A repository can come from anyone, so its files are used only after a person trusts that project on this computer.
import fs from 'node:fs'
import path from 'node:path'
import { hash } from './extract.js'
import { taskKey } from './recall.js'
import { scrub } from './scrub.js'
import { home } from './store.js'

const MOST = 500, SIZE = 64e3, ID = /^[\p{L}\p{N}-]{1,80}$/u
export const FOLDER = path.join('.roadbook', 'shared')

/** The shared folder, or '' if it is missing or is a link to somewhere else. */
function folder(root) {
  if (!root || path.join(root, '.roadbook') === path.resolve(home())) return ''
  for (const f of ['.roadbook', FOLDER]) { const s = fs.lstatSync(path.join(root, f), { throwIfNoEntry: false }); if (!s?.isDirectory()) return '' }
  return path.join(root, FOLDER)
}
function list(root) {
  const dir = folder(root); if (!dir) return []
  return fs.readdirSync(dir).filter(f => f.endsWith('.json') && ID.test(f.slice(0, -5))).sort().slice(0, MOST)
    .map(f => ({ id: f.slice(0, -5), file: path.join(dir, f), stat: fs.lstatSync(path.join(dir, f), { throwIfNoEntry: false }) })).filter(f => f.stat?.isFile() && f.stat.size <= SIZE)
}

const texts = (xs, n, len) => { if (!Array.isArray(xs) || xs.length > n || xs.some(x => typeof x !== 'string')) throw new Error('wrong list'); return xs.map(x => scrub(x, len)) }
const text = (x, len, empty = false) => { if (typeof x !== 'string' || (!empty && !x.trim())) throw new Error('missing text'); return scrub(x, len) }
/** Checks a shared file. Nothing from it is ever run. */
export function parse(raw) {
  const d = JSON.parse(raw)
  if (d?.format !== 1) throw new Error('unknown format')
  if (!Array.isArray(d.kept) || !d.kept.length || d.kept.length > 60) throw new Error('wrong steps')
  if (!Number.isFinite(d.created) || !['strong', 'weak'].includes(d.proof)) throw new Error('wrong values')
  return {
    title: text(d.title, 200), verify: text(d.verify, 400), proof: d.proof, note: text(d.note ?? '', 300, true), created: Math.min(d.created, Date.now()),
    kept: d.kept.map((s, i) => { if (!['read', 'write', 'check', 'execute'].includes(s?.class)) throw new Error('wrong step'); return { seq: i + 1, tool: '', class: s.class, target: text(s.target, 400), ok: true, kept: true, why: '', times: 1 } }),
    needs: texts(d.needs, 100, 300), writes: texts(d.writes, 100, 300), makes: texts(d.makes, 100, 300), avoid: texts(d.avoid ?? [], 3, 200),
  }
}

/** What a shared file holds: no run, no person, no folder of this computer. */
export const toFile = ({ title, kept, needs, writes, makes, verify, proof, avoid, note, created }) => ({ format: 1, title, kept: kept.map(s => ({ class: s.class, target: s.target })), needs, writes, makes, verify, proof, avoid, note, created })
/** Writes the file. Whether it is committed stays with the person. */
export function share(p) {
  if (p.source === 'team') throw new Error('It is shared already.')
  if (!p.proven || p.retired) throw new Error('Only a way that is proved, and still works, can be shared.')
  if (!p.root || !fs.existsSync(p.root)) throw new Error('The project folder is not on this computer.')
  if (path.join(p.root, '.roadbook') === path.resolve(home())) throw new Error('This project is your home folder, where the private memory is. It cannot be shared from here.')
  for (const f of ['.roadbook', FOLDER]) { const at = path.join(p.root, f); fs.mkdirSync(at, { recursive: true }); if (!fs.lstatSync(at).isDirectory()) throw new Error(`${f} is a link. Roadbook does not write through it.`) }
  const file = path.join(p.root, FOLDER, p.id + '.json')
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('The file is a link. Roadbook does not write through it.')
  fs.writeFileSync(file, JSON.stringify(toFile(p), null, 2) + '\n')
  return path.join(FOLDER, p.id + '.json')
}

const trusted = store => JSON.parse(store.get('trusted', '[]'))
export const isTrusted = (store, project) => trusted(store).includes(project)
export function trust(store, project, yes) {
  if (yes && store.policy.team === false) throw new Error('Your administrator switched team memory off.')
  store.set('trusted', JSON.stringify([...trusted(store).filter(p => p !== project), ...(yes ? [project] : [])]))
  if (!yes) { store.dropTeam(project, []); store.set('team:' + project, '') }
}

/** Brings the memory in line with the files. Cheap when nothing changed, so it can run before each prompt. */
export function sync(store, root, project) {
  if (!isTrusted(store, project)) return
  if (store.policy.team === false) { if (store.get('team:' + project)) { store.dropTeam(project, []); store.set('team:' + project, '') } return }
  const files = list(root), now = hash(root + files.map(f => f.id + f.stat.mtimeMs + f.stat.size).join('|'), 16)
  if (store.get('team:' + project) === now) return
  const good = []
  for (const f of files) try {
    // On the computer that shared it, the original is already here.
    if (store.has(f.id)) continue
    const p = parse(fs.readFileSync(f.file, 'utf8')); store.putTeam({ ...p, id: 'team-' + f.id, project, root, taskKey: taskKey(p.title) }); good.push('team-' + f.id)
  } catch { /* A broken file is skipped. The Team page shows how many are in use. */ }
  store.dropTeam(project, good); store.set('team:' + project, now)
}
export const teamState = (store, root, project) => ({ project, root, files: list(root).length, trusted: isTrusted(store, project), allowed: store.policy.team !== false })
