import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { World } from '../shared/types';
import { costUsd } from './llm/usage';

export interface CommandLog {
  slug: string;
  text: string;
  steps: number;
  ms: number;
  model: string;
  errors: string[];
  /** Tokens the command LLM read and wrote, and what they cost (§4.3); none for the router's commands. */
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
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
      -- every LLM call's cost (llm/meter.ts): its kind, world and command
      CREATE TABLE IF NOT EXISTS llm_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        day TEXT NOT NULL,
        kind TEXT NOT NULL,
        slug TEXT NOT NULL DEFAULT '',
        cmd TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL,
        tokens_in INTEGER NOT NULL,
        tokens_out INTEGER NOT NULL,
        cost_usd REAL NOT NULL
      );
      CREATE INDEX IF NOT EXISTS llm_calls_day ON llm_calls (day);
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
    this.initLadder();
    this.initVotes();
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
      .prepare('INSERT INTO commands (slug, text, steps, ms, model, errors, created_at, tokens_in, tokens_out, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.slug, c.text, c.steps, c.ms, c.model, JSON.stringify(c.errors), Date.now(), c.tokensIn ?? 0, c.tokensOut ?? 0, c.costUsd ?? 0);
  }

  /** One LLM call's cost (llm/meter.ts). */
  logLlmCall(r: { at: number; day: string; kind: string; slug: string; cmd: string; model: string; tokensIn: number; tokensOut: number; costUsd: number }): void {
    this.db
      .prepare('INSERT INTO llm_calls (at, day, kind, slug, cmd, model, tokens_in, tokens_out, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(r.at, r.day, r.kind, r.slug, r.cmd, r.model, r.tokensIn, r.tokensOut, r.costUsd);
  }

  /** LLM calls on or after a day (YYYY-MM-DD), oldest first. */
  llmCalls(fromDay: string): Array<{ at: number; day: string; kind: string; slug: string; cmd: string; model: string; tokens_in: number; tokens_out: number; cost_usd: number }> {
    return this.db.prepare('SELECT at, day, kind, slug, cmd, model, tokens_in, tokens_out, cost_usd FROM llm_calls WHERE day >= ? ORDER BY id').all(fromDay) as never;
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

  /* ======================================================================================================== */
  /* 1e: the program ladder's tables (design §4.3): programs, their cache keys and phrase vectors, validation   */
  /* reports, generation jobs with their token costs, and token costs on commands. Everything for the ladder    */
  /* lives in this block.                                                                                        */
  /* ======================================================================================================== */

  private initLadder(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS programs (hash TEXT PRIMARY KEY, verb TEXT NOT NULL, class TEXT NOT NULL,
        contract INTEGER NOT NULL, body TEXT NOT NULL, source TEXT NOT NULL, parent TEXT, created_at INTEGER NOT NULL,
        retired INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS program_keys (key TEXT NOT NULL, hash TEXT NOT NULL, rank INTEGER NOT NULL DEFAULT 0,
        traffic REAL NOT NULL DEFAULT 1, PRIMARY KEY (key, hash));
      CREATE INDEX IF NOT EXISTS program_keys_hash ON program_keys (hash);
      CREATE TABLE IF NOT EXISTS program_vecs (hash TEXT PRIMARY KEY, part TEXT NOT NULL, phrase TEXT NOT NULL, vec BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS program_vecs_part ON program_vecs (part);
      CREATE TABLE IF NOT EXISTS validations (hash TEXT NOT NULL, subject TEXT NOT NULL, contract INTEGER NOT NULL, ok INTEGER NOT NULL,
        report TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (hash, subject, contract));
      CREATE TABLE IF NOT EXISTS gen_jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, error TEXT, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0, at INTEGER NOT NULL);
    `);
    const cmd = this.db.prepare('PRAGMA table_info(commands)').all() as Array<{ name: string }>;
    for (const [col, type] of [
      ['tokens_in', 'INTEGER'],
      ['tokens_out', 'INTEGER'],
      ['cost_usd', 'REAL'],
    ] as const) {
      if (!cmd.some((c) => c.name === col)) this.db.exec(`ALTER TABLE commands ADD COLUMN ${col} ${type} NOT NULL DEFAULT 0`);
    }
  }

  /**
   * At start (§4.3): drop every non-builtin program and validation stored under another contract, with their keys
   * and vectors, and re-insert the builtins from source. Returns how many stale programs went.
   */
  syncPrograms(contract: number, builtins: ReadonlyArray<{ hash: string; verb: string; cls: string; body: unknown }>): number {
    const stale = this.db.prepare("SELECT hash FROM programs WHERE source != 'builtin' AND contract != ?").all(contract) as Array<{ hash: string }>;
    for (const { hash } of stale) {
      this.db.prepare('DELETE FROM program_keys WHERE hash = ?').run(hash);
      this.db.prepare('DELETE FROM program_vecs WHERE hash = ?').run(hash);
      this.db.prepare('DELETE FROM programs WHERE hash = ?').run(hash);
      this.db.prepare("DELETE FROM program_votes WHERE target = 'program' AND hash = ?").run(hash);
    }
    this.db.prepare('DELETE FROM validations WHERE contract != ?').run(contract);
    // a builtin the votes retired or pinned (1f) stays so while its source is unchanged (the same hash)
    const flags = this.db.prepare("SELECT hash, retired, pinned FROM programs WHERE source = 'builtin' AND (retired = 1 OR pinned = 1)").all() as Array<{ hash: string; retired: number; pinned: number }>;
    this.db.prepare("DELETE FROM programs WHERE source = 'builtin'").run();
    const now = Date.now();
    const put = this.db.prepare("INSERT OR REPLACE INTO programs (hash, verb, class, contract, body, source, parent, created_at) VALUES (?, ?, ?, ?, ?, 'builtin', NULL, ?)");
    for (const b of builtins) put.run(b.hash, b.verb, b.cls, contract, JSON.stringify(b.body), now);
    for (const f of flags) this.db.prepare("UPDATE programs SET retired = ?, pinned = ? WHERE hash = ? AND source = 'builtin'").run(f.retired, f.pinned, f.hash);
    return stale.length;
  }

  /** Store a validated program (a no-op for one stored already). */
  putProgram(p: { hash: string; verb: string; cls: string; contract: number; body: unknown; source: 'builtin' | 'llm' | 'human'; parent?: string }): void {
    this.db
      .prepare('INSERT OR IGNORE INTO programs (hash, verb, class, contract, body, source, parent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p.hash, p.verb, p.cls, p.contract, JSON.stringify(p.body), p.source, p.parent ?? null, Date.now());
  }

  getProgram(hash: string): { hash: string; verb: string; body: unknown; source: string; retired: boolean; contract: number } | null {
    const r = this.db.prepare('SELECT hash, verb, body, source, retired, contract FROM programs WHERE hash = ?').get(hash) as
      | { hash: string; verb: string; body: string; source: string; retired: number; contract: number }
      | undefined;
    return r ? { hash: r.hash, verb: r.verb, body: JSON.parse(r.body), source: r.source, retired: !!r.retired, contract: r.contract } : null;
  }

  /** Cache a program under a key (rank orders several for one key, best first). */
  putProgramKey(key: string, hash: string, rank = 0): void {
    this.db.prepare('INSERT OR IGNORE INTO program_keys (key, hash, rank) VALUES (?, ?, ?)').run(key, hash, rank);
  }

  /** The live (validated under this contract, unretired) programs cached under a key, best-ranked first, with their
   *  A/B traffic weights (1f). */
  programsForKey(key: string, contract: number): Array<{ hash: string; body: unknown; rank: number; traffic: number }> {
    const rows = this.db
      .prepare('SELECT p.hash, p.body, k.rank, k.traffic FROM program_keys k JOIN programs p ON p.hash = k.hash WHERE k.key = ? AND p.retired = 0 AND p.contract = ? ORDER BY k.rank DESC, k.traffic DESC, p.created_at, p.hash')
      .all(key, contract) as Array<{ hash: string; body: string; rank: number; traffic: number }>;
    return rows.map((r) => ({ hash: r.hash, body: JSON.parse(r.body), rank: r.rank, traffic: r.traffic }));
  }

  /** The live programs cached under any key starting with a prefix (a verb's, `verb|`), each once. */
  programsByKeyPrefix(prefix: string, contract: number): Array<{ hash: string; body: unknown }> {
    const rows = this.db
      .prepare("SELECT DISTINCT p.hash, p.body FROM program_keys k JOIN programs p ON p.hash = k.hash WHERE k.key >= ? AND k.key < ? AND p.retired = 0 AND p.contract = ? ORDER BY p.created_at")
      .all(prefix, prefix + '￿', contract) as Array<{ hash: string; body: string }>;
    return rows.map((r) => ({ hash: r.hash, body: JSON.parse(r.body) }));
  }

  /** The verbs that have a live cached program (the router's cached verb phrases). */
  cachedVerbs(contract: number): string[] {
    const rows = this.db.prepare('SELECT DISTINCT k.key FROM program_keys k JOIN programs p ON p.hash = k.hash WHERE p.retired = 0 AND p.contract = ?').all(contract) as Array<{ key: string }>;
    return [...new Set(rows.map((r) => r.key.slice(0, r.key.indexOf('|'))))];
  }

  /** A program's phrase vector, in a partition (§4.1 rung 2). */
  putProgramVec(hash: string, part: string, phrase: string, vec: Float32Array): void {
    this.db.prepare('INSERT OR REPLACE INTO program_vecs (hash, part, phrase, vec) VALUES (?, ?, ?, ?)').run(hash, part, phrase, new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength));
  }

  /** Every live program's vector in a partition. */
  programVecs(part: string, contract: number): Array<{ hash: string; phrase: string; vec: Float32Array; body: unknown }> {
    const rows = this.db
      .prepare('SELECT v.hash, v.phrase, v.vec, p.body FROM program_vecs v JOIN programs p ON p.hash = v.hash WHERE v.part = ? AND p.retired = 0 AND p.contract = ?')
      .all(part, contract) as Array<{ hash: string; phrase: string; vec: Uint8Array; body: string }>;
    return rows.map((r) => ({ hash: r.hash, phrase: r.phrase, vec: new Float32Array(r.vec.buffer.slice(r.vec.byteOffset, r.vec.byteOffset + r.vec.byteLength)), body: JSON.parse(r.body) }));
  }

  /** One subject's validation report for a program (§4.4). */
  putValidation(v: { hash: string; subject: string; contract: number; ok: boolean; report: unknown }): void {
    this.db
      .prepare('INSERT OR REPLACE INTO validations (hash, subject, contract, ok, report, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(v.hash, v.subject, v.contract, v.ok ? 1 : 0, JSON.stringify(v.report), Date.now());
  }

  validationsOf(hash: string): Array<{ subject: string; ok: boolean; report: unknown }> {
    const rows = this.db.prepare('SELECT subject, ok, report FROM validations WHERE hash = ? ORDER BY subject').all(hash) as Array<{ subject: string; ok: number; report: string }>;
    return rows.map((r) => ({ subject: r.subject, ok: !!r.ok, report: JSON.parse(r.report) }));
  }

  /** A generation job starts (kind: 'program', 'model'...; key: what it is for). Returns its id. */
  startJob(kind: string, key: string): string {
    const id = `${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    this.db.prepare("INSERT INTO gen_jobs (id, kind, key, state, at) VALUES (?, ?, ?, 'running', ?)").run(id, kind, key, Date.now());
    return id;
  }

  /** A job ends: its state ('done', 'failed'), attempts and why it failed. */
  finishJob(id: string, state: string, o: { attempts?: number; error?: string } = {}): void {
    this.db.prepare('UPDATE gen_jobs SET state = ?, attempts = COALESCE(?, attempts), error = ? WHERE id = ?').run(state, o.attempts ?? null, o.error ?? null, id);
  }

  job(id: string): { id: string; kind: string; key: string; state: string; attempts: number; error: string | null; tokens_in: number; tokens_out: number; cost_usd: number } | null {
    return (this.db.prepare('SELECT id, kind, key, state, attempts, error, tokens_in, tokens_out, cost_usd FROM gen_jobs WHERE id = ?').get(id) as never) ?? null;
  }

  jobs(kind?: string): Array<{ id: string; kind: string; key: string; state: string; attempts: number; tokens_in: number; tokens_out: number; cost_usd: number }> {
    const sql = 'SELECT id, kind, key, state, attempts, tokens_in, tokens_out, cost_usd FROM gen_jobs' + (kind ? ' WHERE kind = ?' : '') + ' ORDER BY at';
    return (kind ? this.db.prepare(sql).all(kind) : this.db.prepare(sql).all()) as never;
  }

  /** Add tokens and their cost to a job. */
  addJobUsage(id: string, tokensIn: number, tokensOut: number, cost: number): void {
    this.db.prepare('UPDATE gen_jobs SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, cost_usd = cost_usd + ? WHERE id = ?').run(tokensIn, tokensOut, cost, id);
  }

  /** The commands logged, newest last, with their token costs. */
  commandCosts(): Array<{ text: string; model: string; tokens_in: number; tokens_out: number; cost_usd: number }> {
    return this.db.prepare('SELECT text, model, tokens_in, tokens_out, cost_usd FROM commands ORDER BY id').all() as never;
  }

  /* ===================================== end of the 1e ladder block ======================================= */

  /* ======================================================================================================== */
  /* 1f votes (design §4.5): one vote per voter per program or model, the casts a regeneration is written for, */
  /* and the flags and A/B traffic the votes change. Everything for the votes lives in this block.               */
  /* ======================================================================================================== */

  private initVotes(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS program_votes (voter TEXT NOT NULL /* 'owner' | 'dev:<id>' */, target TEXT NOT NULL /* program|model */,
        hash TEXT NOT NULL, vote REAL NOT NULL /* 1 up, 0.5 meh, 0 down */, at INTEGER NOT NULL, PRIMARY KEY (voter, target, hash));
      CREATE INDEX IF NOT EXISTS program_votes_hash ON program_votes (target, hash);
      -- what a key's program was written for (its verb phrase and the words playing its roles), so a regeneration
      -- can be queued from a program's hash alone
      CREATE TABLE IF NOT EXISTS program_casts (key TEXT PRIMARY KEY, verb TEXT NOT NULL, phrase TEXT NOT NULL, roles TEXT NOT NULL /* role -> {word, scale, state} */, at INTEGER NOT NULL);
    `);
  }

  /** A voter's vote on a program or model (a second vote replaces the first). */
  putVote(v: { voter: string; target: VoteTarget; hash: string; vote: number }): void {
    this.db
      .prepare('INSERT INTO program_votes (voter, target, hash, vote, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(voter, target, hash) DO UPDATE SET vote = excluded.vote, at = excluded.at')
      .run(v.voter, v.target, v.hash, v.vote, Date.now());
  }

  /** Every vote on a program or model. */
  votesOn(target: VoteTarget, hash: string): Array<{ voter: string; vote: number; at: number }> {
    return (this.db.prepare('SELECT voter, vote, at FROM program_votes WHERE target = ? AND hash = ? ORDER BY at, voter').all(target, hash) as Array<{ voter: string; vote: number; at: number }>).map((r) => ({ ...r }));
  }

  /** A program's lineage and flags, or null. */
  programInfo(hash: string): { hash: string; verb: string; source: string; parent: string | null; retired: boolean; pinned: boolean; contract: number; body: unknown } | null {
    const r = this.db.prepare('SELECT hash, verb, source, parent, retired, pinned, contract, body FROM programs WHERE hash = ?').get(hash) as
      | { hash: string; verb: string; source: string; parent: string | null; retired: number; pinned: number; contract: number; body: string }
      | undefined;
    return r ? { hash: r.hash, verb: r.verb, source: r.source, parent: r.parent, retired: !!r.retired, pinned: !!r.pinned, contract: r.contract, body: JSON.parse(r.body) } : null;
  }

  setProgramFlags(hash: string, f: { retired?: boolean; pinned?: boolean }): void {
    if (f.retired !== undefined) this.db.prepare('UPDATE programs SET retired = ? WHERE hash = ?').run(f.retired ? 1 : 0, hash);
    if (f.pinned !== undefined) this.db.prepare('UPDATE programs SET pinned = ? WHERE hash = ?').run(f.pinned ? 1 : 0, hash);
  }

  /** The builtin programs the votes retired. */
  retiredBuiltins(): string[] {
    return (this.db.prepare("SELECT hash FROM programs WHERE source = 'builtin' AND retired = 1").all() as Array<{ hash: string }>).map((r) => r.hash);
  }

  /** The keys a program is cached under, best-ranked first. */
  keysOf(hash: string): Array<{ key: string; rank: number; traffic: number }> {
    return (this.db.prepare('SELECT key, rank, traffic FROM program_keys WHERE hash = ? ORDER BY rank DESC, key').all(hash) as Array<{ key: string; rank: number; traffic: number }>).map((r) => ({ ...r }));
  }

  /** Cache a program under a key with an A/B traffic weight (a challenger enters at 0.5); an existing row keeps its rank. */
  putProgramKeyTraffic(key: string, hash: string, traffic: number, rank = 0): void {
    this.db.prepare('INSERT INTO program_keys (key, hash, rank, traffic) VALUES (?, ?, ?, ?) ON CONFLICT(key, hash) DO UPDATE SET traffic = excluded.traffic').run(key, hash, rank, traffic);
  }

  /** The live programs on a key with their flags and weights (the A/B, §4.5). */
  liveOnKey(key: string, contract: number): Array<{ hash: string; rank: number; traffic: number; pinned: boolean; created_at: number }> {
    const rows = this.db
      .prepare('SELECT p.hash, k.rank, k.traffic, p.pinned, p.created_at FROM program_keys k JOIN programs p ON p.hash = k.hash WHERE k.key = ? AND p.retired = 0 AND p.contract = ? ORDER BY k.rank DESC, k.traffic DESC, p.created_at, p.hash')
      .all(key, contract) as Array<{ hash: string; rank: number; traffic: number; pinned: number; created_at: number }>;
    return rows.map((r) => ({ hash: r.hash, rank: r.rank, traffic: r.traffic, pinned: !!r.pinned, created_at: r.created_at }));
  }

  /** What a key's program was written for (the first cast stays). */
  putCast(c: { key: string; verb: string; phrase: string; cast: unknown }): void {
    this.db.prepare('INSERT OR IGNORE INTO program_casts (key, verb, phrase, roles, at) VALUES (?, ?, ?, ?, ?)').run(c.key, c.verb, c.phrase, JSON.stringify(c.cast), Date.now());
  }

  castOf(key: string): { key: string; verb: string; phrase: string; cast: unknown } | null {
    const r = this.db.prepare('SELECT key, verb, phrase, roles FROM program_casts WHERE key = ?').get(key) as { key: string; verb: string; phrase: string; roles: string } | undefined;
    return r ? { key: r.key, verb: r.verb, phrase: r.phrase, cast: JSON.parse(r.roles) } : null;
  }

  /** One generated model's row, or null. */
  genModel(hash: string): GenModelRow | null {
    const r = this.db.prepare('SELECT * FROM gen_models WHERE hash = ?').get(hash) as unknown as GenModelRow | undefined;
    return r ? { ...r } : null;
  }

  /* ===================================== end of the 1f votes block ======================================== */

  close(): void {
    this.db.close();
  }
}

/** What a vote is on (1f): a program by its hash, or a generated model by its hash. */
export type VoteTarget = 'program' | 'model';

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

/**
 * Record what an LLM call cost (§4.3): its tokens, priced at the model's rates (llm/usage.ts), on a generation
 * job. With `jobId` the tokens add to that job (a program or model job calls this once per provider call); without
 * one a finished job row of its own is written for (kind, key). Returns the job id and the cost in US dollars.
 */
export function recordUsage(db: Db, u: { kind: string; key: string; tokensIn: number; tokensOut: number; model?: string; jobId?: string }): { jobId: string; costUsd: number } {
  const cost = costUsd(u.model ?? '', u.tokensIn, u.tokensOut);
  let id = u.jobId && db.job(u.jobId) ? u.jobId : undefined;
  if (!id) {
    id = db.startJob(u.kind, u.key);
    db.finishJob(id, 'done');
  }
  db.addJobUsage(id, u.tokensIn, u.tokensOut, cost);
  return { jobId: id, costUsd: cost };
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}
