// Rules from an administrator. They live in a folder that a normal user cannot change, and they always win.
import fs from 'node:fs'
import path from 'node:path'

const FOLDER = { darwin: '/Library/Application Support/Roadbook', win32: path.join(process.env.ProgramData || 'C:\\ProgramData', 'Roadbook') }
export const POLICY_FILE = path.join(FOLDER[process.platform] || '/etc/roadbook', 'policy.json')
const LEVELS = ['off', 'read-only', 'on']
export const lower = (a, b) => LEVELS[Math.min(LEVELS.indexOf(a), LEVELS.indexOf(b))]

/** {learning?: 'on' | 'read-only' | 'off', retentionDays?: number, team?: boolean, exclude?: [folder]}. A file that cannot be understood switches memory off. */
export function readPolicy(file = POLICY_FILE) {
  let raw
  try { raw = fs.readFileSync(file, 'utf8') } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? { managed: false, learning: 'on', exclude: [] } : broken(file, e.message) }
  try {
    const p = JSON.parse(raw), extra = Object.keys(p).filter(k => !['learning', 'retentionDays', 'exclude', 'team'].includes(k))
    if (extra.length) throw new Error(`unknown rule "${extra[0]}"`)
    if (p.learning !== undefined && !LEVELS.includes(p.learning)) throw new Error('"learning" must be on, read-only or off')
    if (p.retentionDays !== undefined && !(p.retentionDays >= 1)) throw new Error('"retentionDays" must be 1 or more')
    if (p.exclude !== undefined && !(Array.isArray(p.exclude) && p.exclude.every(x => typeof x === 'string' && path.isAbsolute(x)))) throw new Error('"exclude" must be a list of full folder paths')
    if (p.team !== undefined && typeof p.team !== 'boolean') throw new Error('"team" must be true or false')
    return { managed: true, learning: p.learning ?? 'on', team: p.team, retentionDays: p.retentionDays, exclude: p.exclude ?? [] }
  } catch (e) { return broken(file, e.message) }
}
const broken = (file, why) => ({ managed: true, learning: 'off', exclude: [], problem: `${file} cannot be used: ${why}. Memory is off until it is corrected.` })
export const inside = (dir, folders) => folders.some(f => { const r = path.relative(path.resolve(f), path.resolve(dir)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)) })
