import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { World } from '../shared/types';

export interface CommandLog {
  slug: string;
  text: string;
  steps: number;
  ms: number;
  model: string;
  errors: string[];
}

/** A verdict on one click entry of a word's act, from the animation viewer. */
export interface AnimRating {
  word: string;
  /** Which click entry, from 0. */
  click: number;
  /** -1 thumbs down, 0 neutral, 1 thumbs up; null when only a comment was left. */
  score: number | null;
  comment: string;
  /** ms since the epoch. */
  updated_at: number;
  /** A short hash of the act (its setup and this click's steps) when the rating was last changed. */
  act_hash: string;
}

/**
 * A verdict on how a word's model looks (its visuals, whatever it is doing), from the animation viewer: one per
 * word, the same on every click entry of it.
 */
export interface AnimLook {
  word: string;
  /** -1 thumbs down, 0 neutral, 1 thumbs up; null when only a comment was left. */
  score: number | null;
  comment: string;
  /** ms since the epoch. */
  updated_at: number;
  /** A short hash of the model's figure (everything but its act) when the verdict was last changed. */
  look_hash: string;
}

/** SQLite via node:sqlite (no native build step). One file, WAL mode, opened at startup. */
export class Db {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS worlds (
        slug TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        rev INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS commands (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL,
        text TEXT NOT NULL,
        steps INTEGER NOT NULL,
        ms INTEGER NOT NULL,
        model TEXT NOT NULL,
        errors TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      -- the animation viewer's verdicts: one per click entry of a word's act (score -1, 0, 1, or null for a comment alone)
      CREATE TABLE IF NOT EXISTS anim_ratings (
        word TEXT NOT NULL,
        click INTEGER NOT NULL,
        score INTEGER,
        comment TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        act_hash TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (word, click)
      );
      -- the animation viewer's verdicts on how each word's model looks: one per word (anim_ratings is the motion)
      CREATE TABLE IF NOT EXISTS anim_looks (
        word TEXT PRIMARY KEY,
        score INTEGER,
        comment TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        look_hash TEXT NOT NULL DEFAULT ''
      );
    `);
    this.initGenModels();
    // databases made before ratings remembered which version of the act they judged
    const cols = this.db.prepare('PRAGMA table_info(anim_ratings)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'act_hash')) this.db.exec("ALTER TABLE anim_ratings ADD COLUMN act_hash TEXT NOT NULL DEFAULT ''");
  }

  getWorld(slug: string): World | null {
    const row = this.db.prepare('SELECT json FROM worlds WHERE slug = ?').get(slug) as { json: string } | undefined;
    return row ? (JSON.parse(row.json) as World) : null;
  }

  hasWorld(slug: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM worlds WHERE slug = ?').get(slug);
  }

  createWorld(world: World): void {
    const now = Date.now();
    this.db
      .prepare('INSERT INTO worlds (slug, json, rev, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(world.slug, JSON.stringify(world), world.rev, now, now);
  }

  /** Store a newer revision. Returns the stored world on a conflict (incoming rev not newer), null on success. */
  saveWorld(world: World): World | null {
    const row = this.db.prepare('SELECT rev, json FROM worlds WHERE slug = ?').get(world.slug) as { rev: number; json: string } | undefined;
    if (!row) {
      this.createWorld(world);
      return null;
    }
    if (world.rev <= row.rev) return JSON.parse(row.json) as World;
    this.db.prepare('UPDATE worlds SET json = ?, rev = ?, updated_at = ? WHERE slug = ?').run(JSON.stringify(world), world.rev, Date.now(), world.slug);
    return null;
  }

  /** Overwrite regardless of revision (reset). */
  replaceWorld(world: World): void {
    this.db
      .prepare('INSERT INTO worlds (slug, json, rev, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(slug) DO UPDATE SET json = excluded.json, rev = excluded.rev, updated_at = excluded.updated_at')
      .run(world.slug, JSON.stringify(world), world.rev, world.createdAt, Date.now());
  }

  /** Increment today's command counter and return the new count. */
  bumpUsage(day = today()): number {
    this.db.prepare('INSERT INTO usage (day, count) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1').run(day);
    const row = this.db.prepare('SELECT count FROM usage WHERE day = ?').get(day) as { count: number };
    return row.count;
  }

  usage(day = today()): number {
    const row = this.db.prepare('SELECT count FROM usage WHERE day = ?').get(day) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  logCommand(c: CommandLog): void {
    this.db
      .prepare('INSERT INTO commands (slug, text, steps, ms, model, errors, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(c.slug, c.text, c.steps, c.ms, c.model, JSON.stringify(c.errors), Date.now());
  }

  /** Every animation rating, by word and click. */
  animRatings(): AnimRating[] {
    const rows = this.db.prepare('SELECT word, click, score, comment, updated_at, act_hash FROM anim_ratings ORDER BY word, click').all() as unknown as AnimRating[];
    return rows.map((r) => ({ word: r.word, click: r.click, score: r.score, comment: r.comment, updated_at: r.updated_at, act_hash: r.act_hash }));
  }

  /**
   * Change a rating: only the fields given (a missing score or comment keeps what is stored). When nothing is left
   * (no score and no comment) the row goes. Returns what is stored now, or null.
   */
  putAnimRating(r: { word: string; click: number; score?: number | null; comment?: string; act_hash: string }): AnimRating | null {
    const old = this.db.prepare('SELECT score, comment FROM anim_ratings WHERE word = ? AND click = ?').get(r.word, r.click) as { score: number | null; comment: string } | undefined;
    const score = r.score !== undefined ? r.score : (old?.score ?? null);
    const comment = r.comment !== undefined ? r.comment : (old?.comment ?? '');
    if (score === null && !comment) {
      this.db.prepare('DELETE FROM anim_ratings WHERE word = ? AND click = ?').run(r.word, r.click);
      return null;
    }
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO anim_ratings (word, click, score, comment, updated_at, act_hash) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(word, click) DO UPDATE SET score = excluded.score, comment = excluded.comment, updated_at = excluded.updated_at, act_hash = excluded.act_hash',
      )
      .run(r.word, r.click, score, comment, now, r.act_hash);
    return { word: r.word, click: r.click, score, comment, updated_at: now, act_hash: r.act_hash };
  }

  /** Every verdict on how a model looks, by word. */
  animLooks(): AnimLook[] {
    const rows = this.db.prepare('SELECT word, score, comment, updated_at, look_hash FROM anim_looks ORDER BY word').all() as unknown as AnimLook[];
    return rows.map((r) => ({ word: r.word, score: r.score, comment: r.comment, updated_at: r.updated_at, look_hash: r.look_hash }));
  }

  /** Change a word's look verdict, like putAnimRating: only the fields given; nothing left removes it. */
  putAnimLook(r: { word: string; score?: number | null; comment?: string; look_hash: string }): AnimLook | null {
    const old = this.db.prepare('SELECT score, comment FROM anim_looks WHERE word = ?').get(r.word) as { score: number | null; comment: string } | undefined;
    const score = r.score !== undefined ? r.score : (old?.score ?? null);
    const comment = r.comment !== undefined ? r.comment : (old?.comment ?? '');
    if (score === null && !comment) {
      this.db.prepare('DELETE FROM anim_looks WHERE word = ?').run(r.word);
      return null;
    }
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO anim_looks (word, score, comment, updated_at, look_hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT(word) DO UPDATE SET score = excluded.score, comment = excluded.comment, updated_at = excluded.updated_at, look_hash = excluded.look_hash',
      )
      .run(r.word, score, comment, now, r.look_hash);
    return { word: r.word, score, comment, updated_at: now, look_hash: r.look_hash };
  }

  /* ===== 1e generated models (design §4.3, §4.6): gen_models, and gen_jobs rows for model jobs ===== */

  private initGenModels(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS gen_models (hash TEXT PRIMARY KEY, word TEXT NOT NULL, contract INTEGER NOT NULL,
        body TEXT NOT NULL, anchors TEXT NOT NULL, status TEXT NOT NULL /* trial|live|retired */, requester TEXT, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS gen_models_word ON gen_models (word);
      CREATE TABLE IF NOT EXISTS gen_jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, error TEXT, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0, at INTEGER NOT NULL);
    `);
  }

  /** Store a model (a hash already stored keeps its row). */
  putGenModel(r: GenModelRow): void {
    this.db
      .prepare('INSERT OR IGNORE INTO gen_models (hash, word, contract, body, anchors, status, requester, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(r.hash, r.word, r.contract, r.body, r.anchors, r.status, r.requester, r.created_at);
  }

  /** Every model not retired, oldest first (so the newest of a word is registered last). */
  genModels(contract?: number): GenModelRow[] {
    const rows = (contract === undefined
      ? this.db.prepare("SELECT * FROM gen_models WHERE status != 'retired' ORDER BY created_at, hash").all()
      : this.db.prepare("SELECT * FROM gen_models WHERE status != 'retired' AND contract = ? ORDER BY created_at, hash").all(contract)) as unknown as GenModelRow[];
    return rows.map((r) => ({ ...r }));
  }

  /** A word's models, newest first. */
  genModelsFor(word: string): GenModelRow[] {
    return (this.db.prepare('SELECT * FROM gen_models WHERE word = ? ORDER BY created_at DESC, hash').all(word) as unknown as GenModelRow[]).map((r) => ({ ...r }));
  }

  setGenModelStatus(hash: string, status: GenModelRow['status']): void {
    this.db.prepare('UPDATE gen_models SET status = ? WHERE hash = ?').run(status, hash);
  }

  /** A job's row: written when it starts and again when it ends, with what its calls cost. */
  putGenJob(j: GenJobRow): void {
    this.db
      .prepare(
        'INSERT INTO gen_jobs (id, kind, key, state, attempts, error, tokens_in, tokens_out, cost_usd, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, attempts = excluded.attempts, error = excluded.error, tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out, cost_usd = excluded.cost_usd, at = excluded.at',
      )
      .run(j.id, j.kind, j.key, j.state, j.attempts, j.error, j.tokens_in, j.tokens_out, j.cost_usd, j.at);
  }

  genJobs(kind?: string): GenJobRow[] {
    const rows = (kind ? this.db.prepare('SELECT * FROM gen_jobs WHERE kind = ? ORDER BY at, id').all(kind) : this.db.prepare('SELECT * FROM gen_jobs ORDER BY at, id').all()) as unknown as GenJobRow[];
    return rows.map((r) => ({ ...r }));
  }

  /* ===== end 1e generated models ===== */

  close(): void {
    this.db.close();
  }
}

/** A generated model (design §4.3): its body and anchors as JSON, who asked for it, and whether it is live. */
export interface GenModelRow {
  hash: string;
  word: string;
  contract: number;
  body: string;
  anchors: string;
  status: 'trial' | 'live' | 'retired';
  /** Who sees it while it is a trial (decision 3): the world it was asked for in, `world:<slug>`. */
  requester: string | null;
  created_at: number;
}

/** A generation job (design §4.3): what it was for, how it ended, and what its LLM calls cost. */
export interface GenJobRow {
  id: string;
  kind: string;
  key: string;
  state: 'running' | 'done' | 'failed';
  attempts: number;
  error: string | null;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  at: number;
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}
