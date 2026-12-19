/** Project + stage-run index (SQLite via Node's built-in node:sqlite). Artifacts live on disk. */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const DATA_DIR = process.env.DATA_DIR ?? join(process.cwd(), 'data')

let db: DatabaseSync | null = null

export function getDb(): DatabaseSync {
  if (db) return db
  mkdirSync(DATA_DIR, { recursive: true })
  db = new DatabaseSync(join(DATA_DIR, 'protoforge.db'))
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      prompt TEXT NOT NULL,
      answers TEXT NOT NULL DEFAULT '{}',
      custom TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'running',
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stage_runs (
      project_id TEXT NOT NULL,
      stage TEXT NOT NULL,
      status TEXT NOT NULL,
      cache_key TEXT,
      cached INTEGER NOT NULL DEFAULT 0,
      provider TEXT,
      error TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      PRIMARY KEY (project_id, stage)
    );
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      qty INTEGER NOT NULL,
      contact TEXT NOT NULL,
      quote TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'received',
      created_at INTEGER NOT NULL
    );
  `)
  // Older databases predate customization.
  const cols = db.prepare('PRAGMA table_info(projects)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'custom')) db.exec("ALTER TABLE projects ADD COLUMN custom TEXT NOT NULL DEFAULT '{}'")
  // ...and chat edits: the edited spec replaces the model's first spec.
  if (!cols.some((c) => c.name === 'spec_override')) db.exec('ALTER TABLE projects ADD COLUMN spec_override TEXT')
  if (!cols.some((c) => c.name === 'edits')) db.exec("ALTER TABLE projects ADD COLUMN edits TEXT NOT NULL DEFAULT '[]'")
  return db
}

export interface ProjectRow { id: string; prompt: string; answers: string; custom: string; status: string; created_at: number; spec_override: string | null; edits: string }

export function createProject(id: string, prompt: string): void {
  getDb().prepare('INSERT INTO projects (id, prompt, created_at) VALUES (?, ?, ?)').run(id, prompt, Date.now())
}

export function getProject(id: string): ProjectRow | undefined {
  return getDb().prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined
}

export function setProjectStatus(id: string, status: string): void {
  getDb().prepare('UPDATE projects SET status = ? WHERE id = ?').run(status, id)
}

export function recordStage(r: {
  project_id: string; stage: string; status: string; cache_key?: string | null; cached?: boolean
  provider?: string | null; error?: string | null; started_at: number; finished_at?: number | null
}): void {
  getDb()
    .prepare(
      `INSERT INTO stage_runs (project_id, stage, status, cache_key, cached, provider, error, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, stage) DO UPDATE SET status=excluded.status, cache_key=excluded.cache_key,
         cached=excluded.cached, provider=excluded.provider, error=excluded.error,
         started_at=excluded.started_at, finished_at=excluded.finished_at`,
    )
    .run(r.project_id, r.stage, r.status, r.cache_key ?? null, r.cached ? 1 : 0, r.provider ?? null,
      r.error ?? null, r.started_at, r.finished_at ?? null)
}

export function setProjectCustom(id: string, custom: unknown): void {
  getDb().prepare('UPDATE projects SET custom = ? WHERE id = ?').run(JSON.stringify(custom), id)
}

export function setProjectAnswers(id: string, answers: unknown): void {
  getDb().prepare('UPDATE projects SET answers = ? WHERE id = ?').run(JSON.stringify(answers), id)
}

export function setProjectEdit(id: string, spec: unknown, edits: unknown): void {
  getDb().prepare('UPDATE projects SET spec_override = ?, edits = ? WHERE id = ?').run(JSON.stringify(spec), JSON.stringify(edits), id)
}

export interface OrderRow { id: string; project_id: string; qty: number; contact: string; quote: string; snapshot: string; status: string; created_at: number }

export function createOrder(o: Omit<OrderRow, 'status' | 'created_at'>): void {
  getDb().prepare('INSERT INTO orders (id, project_id, qty, contact, quote, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(o.id, o.project_id, o.qty, o.contact, o.quote, o.snapshot, Date.now())
}

export function ordersFor(projectId: string): OrderRow[] {
  return getDb().prepare('SELECT * FROM orders WHERE project_id = ? ORDER BY created_at DESC').all(projectId) as unknown as OrderRow[]
}

export function allOrders(limit = 200): OrderRow[] {
  return getDb().prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT ?').all(limit) as unknown as OrderRow[]
}
