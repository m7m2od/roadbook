import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { extract, hash } from './extract.js'
import { inside, lower, readPolicy } from './policy.js'
import { scrub } from './scrub.js'
import { taskKey } from './recall.js'

export const home = () => process.env.PACENOTE_HOME || path.join(os.homedir(), '.pacenote')
export const MIN_USES = 3
const VERSION = 2, DAY = 864e5

const SCHEMA = `
CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs(
  id TEXT PRIMARY KEY, session TEXT NOT NULL, harness TEXT, project TEXT NOT NULL, root TEXT, task TEXT NOT NULL, task_key TEXT NOT NULL,
  started INTEGER, ended INTEGER, calls INTEGER, tokens INTEGER, cost REAL, model TEXT,
  outcome TEXT NOT NULL, refused TEXT, procedure_id TEXT, steps TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS procedures(
  id TEXT PRIMARY KEY, project TEXT NOT NULL, root TEXT, task_key TEXT NOT NULL, title TEXT NOT NULL, kept TEXT NOT NULL,
  needs TEXT, writes TEXT, makes TEXT, verify TEXT, proof TEXT, proof_note TEXT, source_run TEXT, created INTEGER, updated INTEGER, vector BLOB);
CREATE TABLE IF NOT EXISTS recalls(
  session TEXT NOT NULL, project TEXT NOT NULL, task_key TEXT NOT NULL, task TEXT, procedure_id TEXT, arm TEXT, reason TEXT, ms REAL, at INTEGER,
  PRIMARY KEY(session, task_key));
CREATE TABLE IF NOT EXISTS audit(at INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS marks(procedure_id TEXT PRIMARY KEY, mark TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS runs_project ON runs(project, task_key);`

export function projectOf(cwd) {
  let dir = path.resolve(cwd || '.'), root = dir
  for (let d = dir; ; d = path.dirname(d)) {
    const git = path.join(d, '.git')
    if (fs.existsSync(git)) {
      root = d
      // A worktree belongs to its main repository, so memory is shared between them.
      const m = fs.statSync(git).isFile() && fs.readFileSync(git, 'utf8').match(/gitdir: (.+)\/\.git\/worktrees\//)
      return { root, project: name(m ? m[1] : d) }
    }
    if (d === path.dirname(d)) return { root, project: name(root) }
  }
}
const name = root => `${path.basename(root) || 'root'}-${hash(root, 6)}`

export class Store {
  constructor(dir = home(), policy = readPolicy()) {
    this.dir = dir; this.policy = policy
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, 'pacenote.db')
    this.db = new DatabaseSync(file, { timeout: 3000 })
    try {
      const { user_version: v } = this.db.prepare('PRAGMA user_version').get()
      if (v > VERSION) throw new Error(`This memory was written by a newer Pacenote. Update Pacenote to open it.`)
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;' + SCHEMA + '')
      if (v < VERSION) this.upgrade(file, v)
    } catch (e) { this.db.close(); if (/not a database|malformed/.test(e.message)) e.message = `The memory file is damaged: ${file}. Bring back a copy with "pacenote restore <file>", or start again with "pacenote wipe --yes".`; throw e }
    this.expire()
    fs.chmodSync(file, 0o600)
  }
  /** Changes older tables to the new form, after a copy is made. */
  upgrade(file, v) {
    const has = () => this.db.prepare('PRAGMA table_info(procedures)').all().some(c => c.name === 'avoid'), copy = `${file}.v${v}`
    if (!has() && this.db.prepare('SELECT count(*) n FROM runs').get().n && !fs.existsSync(copy)) { try { this.backup(copy) } catch (e) { if (!fs.existsSync(copy)) throw e } }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Another program may have done it while this one waited.
      if (!has()) this.db.exec("ALTER TABLE procedures ADD COLUMN avoid TEXT NOT NULL DEFAULT '[]'; ALTER TABLE procedures ADD COLUMN note TEXT NOT NULL DEFAULT ''; ALTER TABLE procedures ADD COLUMN source TEXT NOT NULL DEFAULT ''")
      this.db.exec(`PRAGMA user_version=${VERSION}; COMMIT`)
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }
  close() { this.db.close() }
  get(k, fallback) { return this.db.prepare('SELECT v FROM config WHERE k=?').get(k)?.v ?? fallback }
  set(k, v) { this.db.prepare('INSERT INTO config VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v)) }
  /** 'on' = learn and recall, 'read-only' = recall only, 'off' = neither. Nothing is learned until someone turns it on. */
  get consent() { return lower(this.get('consent', 'read-only'), this.policy.learning) }
  /** The shorter of the two limits wins. 0 means: keep. */
  get retention() { const own = Number(this.get('retention', 0)), rule = this.policy.retentionDays || 0; return own && rule ? Math.min(own, rule) : own || rule }
  get exclude() { return JSON.parse(this.get('exclude', '[]')) }
  excluded(dir) { return inside(dir || '.', [...this.exclude, ...this.policy.exclude]) }
  /** Changes made by a person. Task text is not written here, so that removing a task removes it fully. */
  note(action, detail = '') { this.db.prepare('INSERT INTO audit VALUES(?,?,?)').run(Date.now(), action, String(detail)) }
  audit(n = 100) { return this.db.prepare('SELECT * FROM audit ORDER BY rowid DESC LIMIT ?').all(n).map(r => ({ ...r })) }
  /** Removes runs, and procedures not seen again, that are older than the limit. */
  expire(now = Date.now()) {
    if (!this.retention) return 0
    const old = now - this.retention * DAY, ids = this.db.prepare("SELECT id FROM procedures WHERE updated<? AND source=''").all(old)
    for (const { id } of ids) this.remove(id)
    this.db.prepare('DELETE FROM recalls WHERE at<?').run(old)
    return ids.length + Number(this.db.prepare('DELETE FROM runs WHERE ended<?').run(old).changes)
  }
  backup(file) {
    if (fs.existsSync(file)) throw new Error(`${file} exists already. Choose another name.`)
    this.db.prepare('VACUUM INTO ?').run(file); fs.chmodSync(file, 0o600)
  }
  get holdout() { return Number(this.get('holdout', '0.1')) }

  /** trace: {session_id, task_description, harness?, cwd?, tool_calls, started?, ended?, tokens?, cost?, model?, run_id?} */
  record(trace, vector = null) {
    if (this.consent !== 'on') return { refused: 'Learning is off. Run "pacenote enable" to turn it on.', stored: false }
    if (this.excluded(trace.cwd)) return { refused: 'This folder is excluded from memory.', stored: false }
    const { root, project } = projectOf(trace.cwd)
    const task = firstLine(trace.task_description), key = taskKey(task)
    const x = extract(trace.tool_calls, root)
    const id = trace.run_id || `${trace.session_id}`, ended = trace.ended || Date.now()
    if (!key) x.refused ||= 'The task text is empty, so it could never be found again.'
    const old = this.db.prepare('SELECT procedure_id FROM runs WHERE id=?').get(id)
    const pid = x.refused ? null : `${slug(task)}-${hash(project + key + x.signature, 6)}`
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT OR REPLACE INTO runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
        id, String(trace.session_id), scrub(trace.harness || 'unknown', 60), project, root, task, key, trace.started ?? null, ended,
        x.steps.length, trace.tokens ?? null, trace.cost ?? null, trace.model ?? null, x.outcome, x.refused || null, pid, JSON.stringify(x.steps))
      if (pid) this.db.prepare(`INSERT INTO procedures(id,project,root,task_key,title,kept,needs,writes,makes,verify,proof,proof_note,source_run,created,updated,vector,avoid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET updated=max(updated,excluded.updated), proof=excluded.proof, proof_note=excluded.proof_note, vector=coalesce(excluded.vector,vector), avoid=excluded.avoid`).run(
        pid, project, root, key, task, JSON.stringify(x.kept), JSON.stringify(x.needs), JSON.stringify(x.writes), JSON.stringify(x.makes),
        x.verify, x.proof, x.proofNote, id, ended, ended, vector ? new Uint8Array(vector.buffer) : null, JSON.stringify(x.avoid))
      // A task that is still going is recorded again and again. Remove the half-finished version of itself.
      if (old?.procedure_id && old.procedure_id !== pid) this.db.prepare(`DELETE FROM procedures WHERE id=? AND source_run=? AND NOT EXISTS(SELECT 1 FROM runs WHERE procedure_id=?) AND NOT EXISTS(SELECT 1 FROM recalls WHERE procedure_id=?)`).run(old.procedure_id, id, old.procedure_id, old.procedure_id)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    this.expire()
    return { stored: !!pid, procedure: pid, refused: x.refused, run: id, ...x }
  }

  procedures(project = null) {
    const rows = this.db.prepare(`SELECT * FROM procedures ${project ? 'WHERE project=?' : ''} ORDER BY updated DESC`).all(...(project ? [project] : []))
    const uses = new Map(this.db.prepare(`SELECT c.procedure_id id, count(*) recalled, sum(r.outcome='passed') passes, sum(r.outcome='failed') fails
      FROM recalls c LEFT JOIN runs r ON r.session=c.session AND r.task_key=c.task_key WHERE c.arm='memory' GROUP BY 1`).all().map(u => [u.id, u]))
    const seen = new Map(this.db.prepare('SELECT procedure_id id, count(*) n FROM runs WHERE procedure_id IS NOT NULL GROUP BY 1').all().map(r => [r.id, r.n]))
    const marks = new Map(this.db.prepare('SELECT * FROM marks').all().map(m => [m.procedure_id, m.mark]))
    return rows.map(r => {
      const u = uses.get(r.id) || {}, passes = u.passes || 0, fails = u.fails || 0
      const p = {
        id: r.id, project: r.project, root: r.root, taskKey: r.task_key, title: r.title, kept: JSON.parse(r.kept), needs: JSON.parse(r.needs), writes: JSON.parse(r.writes), makes: JSON.parse(r.makes),
        verify: r.verify, proof: r.proof, proofNote: r.proof_note, sourceRun: r.source_run, created: r.created, updated: r.updated,
        vector: r.vector ? new Float32Array(r.vector.slice().buffer) : null, recalled: u.recalled || 0, passes, fails, trust: (passes + 1) / (passes + fails + 2),
        seen: seen.get(r.id) || 0, proven: r.proof === 'strong' || (seen.get(r.id) || 0) >= 2 || passes > 0,
        avoid: JSON.parse(r.avoid), note: r.note, source: r.source, mark: marks.get(r.id) || '', missing: [], retired: passes + fails >= MIN_USES && fails > passes ? `Retired: ${fails} of ${passes + fails} later runs failed.` : '',
      }
      if (r.root && fs.existsSync(r.root)) p.missing = p.writes.filter(f => !f.startsWith('~') && !fs.existsSync(path.resolve(r.root, f)))
      return p
    })
  }
  has(id) { return !!this.db.prepare('SELECT 1 FROM procedures WHERE id=?').get(id) }
  /** A sentence from a person, handed over with the procedure. */
  setNote(id, text) { return this.db.prepare('UPDATE procedures SET note=? WHERE id=?').run(scrub(String(text).replace(/\s+/g, ' ').trim(), 300), id).changes > 0 }
  putTeam(p) {
    this.db.prepare(`INSERT INTO procedures(id,project,root,task_key,title,kept,needs,writes,makes,verify,proof,proof_note,source_run,created,updated,avoid,note,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,'','',?,?,?,?,'team')
      ON CONFLICT(id) DO UPDATE SET root=excluded.root, vector=CASE WHEN title=excluded.title THEN vector END, title=excluded.title, task_key=excluded.task_key, kept=excluded.kept, needs=excluded.needs, writes=excluded.writes, makes=excluded.makes, verify=excluded.verify, proof=excluded.proof, updated=excluded.updated, avoid=excluded.avoid, note=excluded.note`)
      .run(p.id, p.project, p.root, p.taskKey, p.title, JSON.stringify(p.kept), JSON.stringify(p.needs), JSON.stringify(p.writes), JSON.stringify(p.makes), p.verify, p.proof, p.created, p.created, JSON.stringify(p.avoid), p.note)
  }
  /** Removes shared procedures whose file is gone. Their results stay, in case the file comes back. */
  dropTeam(project, keep) { for (const { id } of this.db.prepare("SELECT id FROM procedures WHERE project=? AND source='team'").all(project)) if (!keep.includes(id)) this.db.prepare('DELETE FROM procedures WHERE id=?').run(id) }
  roots() { return this.db.prepare('SELECT project, root FROM runs GROUP BY project HAVING max(ended) UNION SELECT project, root FROM procedures GROUP BY project').all().filter((r, i, all) => r.root && all.findIndex(o => o.project === r.project) === i) }
  setVector(id, v) { this.db.prepare('UPDATE procedures SET vector=? WHERE id=?').run(new Uint8Array(v.buffer), id) }
  /** 'pinned' is preferred over other ways to do the task, 'paused' is never handed over, '' is neither. */
  mark(id, mark) {
    this.db.prepare('DELETE FROM marks WHERE procedure_id=?').run(id)
    if (mark) this.db.prepare('INSERT INTO marks VALUES(?,?)').run(id, mark)
  }
  /** Changes whenever anything the dashboard shows has changed. */
  version() { return Object.values(this.db.prepare("SELECT (SELECT count(*) || '.' || coalesce(max(ended),0) || '.' || coalesce(sum(calls),0) FROM runs) a, (SELECT count(*) FROM recalls) b, (SELECT count(*) FROM procedures) c, coalesce((SELECT group_concat(procedure_id || mark) FROM marks), '') || (SELECT count(*) FROM audit) d, (SELECT group_concat(k || v) FROM config WHERE k<>'key') e").get()).join('|') }
  remove(id) {
    this.db.prepare('DELETE FROM marks WHERE procedure_id=?').run(id)
    this.db.prepare('DELETE FROM recalls WHERE procedure_id=?').run(id)
    this.db.prepare('UPDATE runs SET procedure_id=NULL WHERE procedure_id=?').run(id)
    return this.db.prepare('DELETE FROM procedures WHERE id=?').run(id).changes > 0
  }
  logRecall(r) {
    this.db.prepare('INSERT OR IGNORE INTO recalls VALUES(?,?,?,?,?,?,?,?,?)').run(r.session, r.project, taskKey(firstLine(r.task)), firstLine(r.task), r.procedure, r.arm, r.reason, r.ms, r.at ?? Date.now())
  }
  recalledIn(session) { return new Set(this.db.prepare('SELECT procedure_id FROM recalls WHERE session=?').all(session).map(r => r.procedure_id)) }
  runs() {
    return this.db.prepare(`SELECT r.*, c.arm, c.procedure_id recalled_id, c.reason recall_reason, c.ms FROM runs r LEFT JOIN recalls c ON c.session=r.session AND c.task_key=r.task_key ORDER BY r.ended DESC`)
      .all().map(r => ({ ...r, steps: JSON.parse(r.steps) }))
  }
  learnedIn(session) { return new Set(this.db.prepare('SELECT procedure_id FROM runs WHERE session=? AND procedure_id IS NOT NULL').all(session).map(r => r.procedure_id)) }
}

export function firstLine(text) {
  const lines = String(text ?? '').split('\n').map(l => l.trim()).filter(Boolean)
  return scrub(lines.find(l => l.length > 8 && !/^[#`<\-*]/.test(l)) || lines[0] || '', 1000).slice(0, 200)
}
const slug = t => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '') || 'task'

/** Puts a copy back. The current file is kept beside it, so nothing is lost by a mistake. */
export function restore(file, dir = home()) {
  const from = new DatabaseSync(file, { readOnly: true })
  try { if (from.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('damaged'); from.prepare('SELECT count(*) FROM procedures').get() } catch { throw new Error(`${file} is not a usable Pacenote copy.`) } finally { from.close() }
  const now = path.join(dir, 'pacenote.db'), kept = `${now}.before-restore`
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.copyFileSync(file, now + '.new'); fs.chmodSync(now + '.new', 0o600)
  for (const end of ['', '-wal', '-shm']) { fs.rmSync(kept + end, { force: true }); if (fs.existsSync(now + end)) fs.renameSync(now + end, kept + end) }
  fs.renameSync(now + '.new', now)
  return kept
}
export function wipe(dir = home()) { for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (/^(pacenote\.db|hook-errors\.log)/.test(f)) fs.rmSync(path.join(dir, f)) }
