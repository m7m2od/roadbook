import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readGitHead } from './drift.js'
import { extract, hash, patternKey } from './extract.js'
import { extractHazards } from './hazard.js'
import { inside, lower, readPolicy } from './policy.js'
import { scrub } from './scrub.js'
import { taskKey } from './recall.js'

export const home = () => process.env.ROADBOOK_HOME || path.join(os.homedir(), '.roadbook')
export const MIN_USES = 3
const VERSION = 3, DAY = 864e5
const SHA = /^[0-9a-f]{40}$/i

const SCHEMA = `
CREATE TABLE IF NOT EXISTS vectors(hash TEXT PRIMARY KEY, v BLOB NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs(
  id TEXT PRIMARY KEY, session TEXT NOT NULL, harness TEXT, project TEXT NOT NULL, root TEXT, task TEXT NOT NULL, task_key TEXT NOT NULL,
  started INTEGER, ended INTEGER, calls INTEGER, tokens INTEGER, cost REAL, model TEXT,
  outcome TEXT NOT NULL, refused TEXT, procedure_id TEXT, steps TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS procedures(
  id TEXT PRIMARY KEY, project TEXT NOT NULL, root TEXT, task_key TEXT NOT NULL, title TEXT NOT NULL, kept TEXT NOT NULL,
  needs TEXT, writes TEXT, makes TEXT, verify TEXT, proof TEXT, proof_note TEXT, source_run TEXT, created INTEGER, updated INTEGER, vector BLOB,
  avoid TEXT NOT NULL DEFAULT '[]', note TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '',
  aliases TEXT NOT NULL DEFAULT '[]', pattern_key TEXT NOT NULL DEFAULT '', git_head TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS hazards(
  id TEXT PRIMARY KEY, project TEXT NOT NULL, root TEXT, error_hash TEXT NOT NULL, error_code TEXT NOT NULL DEFAULT '',
  error_sig TEXT NOT NULL, failed_cmd TEXT NOT NULL DEFAULT '', fix_steps TEXT NOT NULL, verify TEXT NOT NULL DEFAULT '',
  proof TEXT NOT NULL DEFAULT 'weak', source_run TEXT NOT NULL DEFAULT '', seen INTEGER NOT NULL DEFAULT 1,
  recalled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recalls(
  session TEXT NOT NULL, project TEXT NOT NULL, task_key TEXT NOT NULL, task TEXT, procedure_id TEXT, arm TEXT, reason TEXT, ms REAL, at INTEGER,
  PRIMARY KEY(session, task_key));
CREATE TABLE IF NOT EXISTS audit(at INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS marks(procedure_id TEXT PRIMARY KEY, mark TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS runs_project ON runs(project, task_key);
CREATE INDEX IF NOT EXISTS hazards_project ON hazards(project, error_hash);
CREATE INDEX IF NOT EXISTS hazards_code ON hazards(project, error_code);`

const PROC_COLS = [
  ['avoid', "TEXT NOT NULL DEFAULT '[]'"],
  ['note', "TEXT NOT NULL DEFAULT ''"],
  ['source', "TEXT NOT NULL DEFAULT ''"],
  ['aliases', "TEXT NOT NULL DEFAULT '[]'"],
  ['pattern_key', "TEXT NOT NULL DEFAULT ''"],
  ['git_head', "TEXT NOT NULL DEFAULT ''"],
]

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
    const file = path.join(dir, 'roadbook.db')
    this.db = new DatabaseSync(file, { timeout: 3000 })
    try {
      const { user_version: v } = this.db.prepare('PRAGMA user_version').get()
      if (v > VERSION) throw new Error(`This memory was written by a newer Roadbook. Update Roadbook to open it.`)
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;' + SCHEMA)
      if (v < VERSION) this.upgrade(file, v)
    } catch (e) { this.db.close(); if (/not a database|malformed/.test(e.message)) e.message = `The memory file is damaged: ${file}. Bring back a copy with "roadbook restore <file>", or start again with "roadbook wipe --yes".`; throw e }
    this.expire()
    fs.chmodSync(file, 0o600)
  }
  /** Changes older tables to the new form, after a copy is made. */
  upgrade(file, v) {
    const cols = () => new Set(this.db.prepare('PRAGMA table_info(procedures)').all().map(c => c.name))
    const missing = () => PROC_COLS.filter(([c]) => !cols().has(c))
    const copy = `${file}.v${v}`
    if ((v > 0 || missing().length) && this.db.prepare('SELECT count(*) n FROM runs').get().n && !fs.existsSync(copy)) {
      try { this.backup(copy) } catch (e) { if (!fs.existsSync(copy)) throw e }
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Another program may have done it while this one waited.
      for (const [col, def] of missing()) this.db.exec(`ALTER TABLE procedures ADD COLUMN ${col} ${def}`)
      this.db.exec(`CREATE TABLE IF NOT EXISTS hazards(
        id TEXT PRIMARY KEY, project TEXT NOT NULL, root TEXT, error_hash TEXT NOT NULL, error_code TEXT NOT NULL DEFAULT '',
        error_sig TEXT NOT NULL, failed_cmd TEXT NOT NULL DEFAULT '', fix_steps TEXT NOT NULL, verify TEXT NOT NULL DEFAULT '',
        proof TEXT NOT NULL DEFAULT 'weak', source_run TEXT NOT NULL DEFAULT '', seen INTEGER NOT NULL DEFAULT 1,
        recalled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS hazards_project ON hazards(project, error_hash);
        CREATE INDEX IF NOT EXISTS hazards_code ON hazards(project, error_code);
        PRAGMA user_version=${VERSION}; COMMIT`)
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
  /** The index for `search`: numbers that stand for a passage, so it is worked out once. The text is not kept. */
  async vectors(texts, compute) {
    const keys = texts.map(t => hash(t, 32)), get = this.db.prepare('SELECT v FROM vectors WHERE hash=?')
    const out = keys.map(k => { const r = get.get(k); return r && new Float32Array(new Uint8Array(r.v).buffer) })
    const todo = out.flatMap((v, i) => (v ? [] : [i])), put = this.db.prepare('INSERT OR REPLACE INTO vectors VALUES(?,?,?)')
    for (let at = 0; at < todo.length; at += 64) {
      const part = todo.slice(at, at + 64), made = await compute(part.map(i => texts[i]))
      part.forEach((i, k) => { out[i] = made[k]; put.run(keys[i], new Uint8Array(made[k].buffer, made[k].byteOffset, made[k].byteLength), Date.now()) })
    }
    return out
  }
  /** Changes made by a person. Task text is not written here, so that removing a task removes it fully. */
  note(action, detail = '') { this.db.prepare('INSERT INTO audit VALUES(?,?,?)').run(Date.now(), action, String(detail)) }
  audit(n = 100) { return this.db.prepare('SELECT * FROM audit ORDER BY rowid DESC LIMIT ?').all(n).map(r => ({ ...r })) }
  /** Removes runs, hazards, and procedures not seen again, that are older than the limit. */
  expire(now = Date.now()) {
    if (!this.retention) return 0
    const old = now - this.retention * DAY, ids = this.db.prepare("SELECT id FROM procedures WHERE updated<? AND source=''").all(old)
    for (const { id } of ids) this.remove(id)
    this.db.prepare('DELETE FROM recalls WHERE at<?').run(old)
    this.db.prepare('DELETE FROM vectors WHERE at<?').run(old)
    const hz = Number(this.db.prepare('DELETE FROM hazards WHERE updated<?').run(old).changes)
    return ids.length + hz + Number(this.db.prepare('DELETE FROM runs WHERE ended<?').run(old).changes)
  }
  backup(file) {
    if (fs.existsSync(file)) throw new Error(`${file} exists already. Choose another name.`)
    this.db.prepare('VACUUM INTO ?').run(file); fs.chmodSync(file, 0o600)
  }
  get holdout() { return Number(this.get('holdout', '0.1')) }

  /** trace: {session_id, task_description, harness?, cwd?, tool_calls, started?, ended?, tokens?, cost?, model?, run_id?, git_head?} */
  record(trace, vector = null) {
    if (this.consent !== 'on') return { refused: 'Learning is off. Run "roadbook enable" to turn it on.', stored: false }
    if (this.excluded(trace.cwd)) return { refused: 'This folder is excluded from memory.', stored: false }
    const { root, project } = projectOf(trace.cwd)
    const task = firstLine(trace.task_description), key = taskKey(task)
    const x = extract(trace.tool_calls, root)
    const id = trace.run_id || `${trace.session_id}`, ended = trace.ended || Date.now()
    if (!key) x.refused ||= 'The task text is empty, so it could never be found again.'
    const old = this.db.prepare('SELECT procedure_id FROM runs WHERE id=?').get(id)
    const pid = x.refused ? null : `${slug(task)}-${hash(project + key + x.signature, 6)}`
    const rawHead = typeof trace.git_head === 'string' && SHA.test(trace.git_head) ? trace.git_head.toLowerCase() : readGitHead(root)
    const pKey = pid ? patternKey(x.kept, x.writes, x.makes, x.verify) : ''
    const hazards = !x.refused ? extractHazards(x.steps, project, root, id) : []

    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT OR REPLACE INTO runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
        id, String(trace.session_id), scrub(trace.harness || 'unknown', 60), project, root, task, key, trace.started ?? null, ended,
        x.steps.length, trace.tokens ?? null, trace.cost ?? null, trace.model ?? null, x.outcome, x.refused || null, pid, JSON.stringify(x.steps))
      if (pid) this.db.prepare(`INSERT INTO procedures(id,project,root,task_key,title,kept,needs,writes,makes,verify,proof,proof_note,source_run,created,updated,vector,avoid,pattern_key,git_head) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET updated=max(updated,excluded.updated), proof=excluded.proof, proof_note=excluded.proof_note, vector=coalesce(excluded.vector,vector), avoid=excluded.avoid, pattern_key=excluded.pattern_key, git_head=CASE WHEN excluded.git_head<>'' THEN excluded.git_head ELSE git_head END`).run(
        pid, project, root, key, task, JSON.stringify(x.kept), JSON.stringify(x.needs), JSON.stringify(x.writes), JSON.stringify(x.makes),
        x.verify, x.proof, x.proofNote, id, ended, ended, vector ? new Uint8Array(vector.buffer) : null, JSON.stringify(x.avoid), pKey, rawHead)
      // A task that is still going is recorded again and again. Remove the half-finished version of itself.
      if (old?.procedure_id && old.procedure_id !== pid) this.db.prepare(`DELETE FROM procedures WHERE id=? AND source_run=? AND NOT EXISTS(SELECT 1 FROM runs WHERE procedure_id=?) AND NOT EXISTS(SELECT 1 FROM recalls WHERE procedure_id=?)`).run(old.procedure_id, id, old.procedure_id, old.procedure_id)
      const upsertHz = this.db.prepare(`INSERT INTO hazards(id,project,root,error_hash,error_code,error_sig,failed_cmd,fix_steps,verify,proof,source_run,seen,recalled,created,updated)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,1,0,?,?)
        ON CONFLICT(id) DO UPDATE SET updated=max(updated,excluded.updated), proof=CASE WHEN excluded.proof='strong' THEN 'strong' ELSE proof END,
        seen=CASE WHEN source_run<>excluded.source_run THEN seen+1 ELSE seen END, source_run=excluded.source_run,
        verify=CASE WHEN excluded.verify<>'' THEN excluded.verify ELSE verify END`)
      for (const h of hazards) {
        upsertHz.run(h.id, h.project, h.root, h.errorHash, h.errorCode, h.errorSig, h.failedCmd, JSON.stringify(h.fixSteps), h.verify, h.proof, h.sourceRun, ended, ended)
      }
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    this.expire()
    return { stored: !!pid, procedure: pid, refused: x.refused, run: id, hazards: hazards.length, ...x }
  }

  procedures(project = null) {
    const rows = this.db.prepare(`SELECT * FROM procedures ${project ? 'WHERE project=?' : ''} ORDER BY updated DESC`).all(...(project ? [project] : []))
    const uses = new Map(this.db.prepare(`SELECT c.procedure_id id, count(*) recalled, sum(r.outcome='passed') passes, sum(r.outcome='failed') fails
      FROM recalls c LEFT JOIN runs r ON r.session=c.session AND r.task_key=c.task_key WHERE c.arm='memory' GROUP BY 1`).all().map(u => [u.id, u]))
    const seen = new Map(this.db.prepare('SELECT procedure_id id, count(*) n FROM runs WHERE procedure_id IS NOT NULL GROUP BY 1').all().map(r => [r.id, r.n]))
    const harnesses = new Map(this.db.prepare('SELECT procedure_id id, harness FROM runs WHERE procedure_id IS NOT NULL ORDER BY ended ASC').all().map(r => [r.id, r.harness]))
    const byRun = new Map(this.db.prepare('SELECT id, harness FROM runs').all().map(r => [r.id, r.harness]))
    const marks = new Map(this.db.prepare('SELECT * FROM marks').all().map(m => [m.procedure_id, m.mark]))
    return rows.map(r => {
      const u = uses.get(r.id) || {}, passes = u.passes || 0, fails = u.fails || 0
      const p = {
        id: r.id, project: r.project, root: r.root, taskKey: r.task_key, title: r.title, kept: JSON.parse(r.kept), needs: JSON.parse(r.needs), writes: JSON.parse(r.writes), makes: JSON.parse(r.makes),
        verify: r.verify, proof: r.proof, proofNote: r.proof_note, sourceRun: r.source_run, created: r.created, updated: r.updated,
        vector: r.vector ? new Float32Array(r.vector.slice().buffer) : null, recalled: u.recalled || 0, passes, fails, trust: (passes + 1) / (passes + fails + 2),
        seen: seen.get(r.id) || 0, proven: r.proof === 'strong' || (seen.get(r.id) || 0) >= 2 || passes > 0,
        avoid: JSON.parse(r.avoid || '[]'), note: r.note || '', source: r.source || '',
        aliases: JSON.parse(r.aliases || '[]'), patternKey: r.pattern_key || '', gitHead: r.git_head || '',
        harness: r.source === 'team' ? 'team' : (harnesses.get(r.id) || byRun.get(r.source_run) || 'unknown'),
        mark: marks.get(r.id) || '', missing: [], retired: passes + fails >= MIN_USES && fails > passes ? `Retired: ${fails} of ${passes + fails} later runs failed.` : '',
      }
      if (r.root && fs.existsSync(r.root)) p.missing = p.writes.filter(f => !f.startsWith('~') && !fs.existsSync(path.resolve(r.root, f)))
      return p
    })
  }
  has(id) { return !!this.db.prepare('SELECT 1 FROM procedures WHERE id=?').get(id) }
  /** Finds a procedure by exact id or unambiguous id prefix. */
  findProcedure(idOrPrefix, project = null) {
    if (!idOrPrefix) return null
    const ps = this.procedures(project)
    const exact = ps.find(p => p.id === idOrPrefix)
    if (exact) return exact
    const matches = ps.filter(p => p.id.startsWith(idOrPrefix))
    return matches.length === 1 ? matches[0] : null
  }
  /** A sentence from a person, handed over with the procedure. */
  setNote(id, text) { return this.db.prepare('UPDATE procedures SET note=? WHERE id=?').run(scrub(String(text).replace(/\s+/g, ' ').trim(), 300), id).changes > 0 }
  /** Alternative task phrasings that help recall find this procedure. */
  setAliases(id, list) {
    const clean = [...new Set((Array.isArray(list) ? list : [list]).map(x => scrub(String(x ?? '').replace(/\s+/g, ' ').trim(), 160)).filter(Boolean))].slice(0, 20)
    return this.db.prepare('UPDATE procedures SET aliases=? WHERE id=?').run(JSON.stringify(clean), id).changes > 0
  }
  hazards(project = null) {
    const rows = this.db.prepare(`SELECT * FROM hazards ${project ? 'WHERE project=?' : ''} ORDER BY seen DESC, updated DESC`).all(...(project ? [project] : []))
    return rows.map(r => {
      const fixSteps = JSON.parse(r.fix_steps || '[]')
      const missing = r.root && fs.existsSync(r.root)
        ? fixSteps.filter(s => s.class === 'write' && s.target && !s.target.startsWith('~') && !fs.existsSync(path.resolve(r.root, s.target))).map(s => s.target)
        : []
      return {
        id: r.id, project: r.project, root: r.root, errorHash: r.error_hash, errorCode: r.error_code, errorSig: r.error_sig,
        failedCmd: r.failed_cmd, fixSteps, verify: r.verify, proof: r.proof, sourceRun: r.source_run,
        seen: r.seen, recalled: r.recalled, created: r.created, updated: r.updated,
        missing, proven: r.proof === 'strong' || r.seen >= 2, retired: false,
      }
    })
  }
  removeHazard(id) { return this.db.prepare('DELETE FROM hazards WHERE id=?').run(id).changes > 0 }
  markHazardRecalled(id) { return this.db.prepare('UPDATE hazards SET recalled=recalled+1 WHERE id=?').run(id).changes > 0 }
  putTeam(p) {
    const pKey = patternKey(p.kept, p.writes, p.makes, p.verify)
    const aliases = JSON.stringify(Array.isArray(p.aliases) ? p.aliases : [])
    this.db.prepare(`INSERT INTO procedures(id,project,root,task_key,title,kept,needs,writes,makes,verify,proof,proof_note,source_run,created,updated,avoid,note,source,aliases,pattern_key) VALUES(?,?,?,?,?,?,?,?,?,?,?,'','',?,?,?,?,'team',?,?)
      ON CONFLICT(id) DO UPDATE SET root=excluded.root, vector=CASE WHEN title=excluded.title THEN vector END, title=excluded.title, task_key=excluded.task_key, kept=excluded.kept, needs=excluded.needs, writes=excluded.writes, makes=excluded.makes, verify=excluded.verify, proof=excluded.proof, updated=excluded.updated, avoid=excluded.avoid, note=excluded.note, aliases=excluded.aliases, pattern_key=excluded.pattern_key`)
      .run(p.id, p.project, p.root, p.taskKey, p.title, JSON.stringify(p.kept), JSON.stringify(p.needs), JSON.stringify(p.writes), JSON.stringify(p.makes), p.verify, p.proof, p.created, p.created, JSON.stringify(p.avoid), p.note, aliases, pKey)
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
  version() { return Object.values(this.db.prepare("SELECT (SELECT count(*) || '.' || coalesce(max(ended),0) || '.' || coalesce(sum(calls),0) FROM runs) a, (SELECT count(*) FROM recalls) b, (SELECT count(*) FROM procedures) c, coalesce((SELECT group_concat(procedure_id || mark) FROM marks), '') || (SELECT count(*) FROM audit) d, (SELECT group_concat(k || v) FROM config WHERE k<>'key') e, (SELECT count(*) || '.' || coalesce(max(updated),0) FROM hazards) f, coalesce((SELECT group_concat(id || aliases) FROM procedures WHERE aliases<>'[]'), '') g").get()).join('|') }
  remove(id) {
    this.db.prepare('DELETE FROM marks WHERE procedure_id=?').run(id)
    this.db.prepare('DELETE FROM recalls WHERE procedure_id=?').run(id)
    this.db.prepare('UPDATE runs SET procedure_id=NULL WHERE procedure_id=?').run(id)
    return this.db.prepare('DELETE FROM procedures WHERE id=?').run(id).changes > 0
  }
  logRecall(r) {
    this.db.prepare('INSERT OR IGNORE INTO recalls VALUES(?,?,?,?,?,?,?,?,?)').run(r.session, r.project, r.task_key || taskKey(firstLine(r.task)), firstLine(r.task), r.procedure, r.arm, r.reason, r.ms, r.at ?? Date.now())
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
  try { if (from.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('damaged'); from.prepare('SELECT count(*) FROM procedures').get() } catch { throw new Error(`${file} is not a usable Roadbook copy.`) } finally { from.close() }
  const now = path.join(dir, 'roadbook.db'), kept = `${now}.before-restore`
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.copyFileSync(file, now + '.new'); fs.chmodSync(now + '.new', 0o600)
  for (const end of ['', '-wal', '-shm']) { fs.rmSync(kept + end, { force: true }); if (fs.existsSync(now + end)) fs.renameSync(now + end, kept + end) }
  fs.renameSync(now + '.new', now)
  return kept
}
export function wipe(dir = home()) { for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (/^(roadbook\.db|hook-errors\.log)/.test(f)) fs.rmSync(path.join(dir, f)) }
