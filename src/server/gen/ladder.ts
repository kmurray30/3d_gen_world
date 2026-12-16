/**
 * The ladder (design §4.1): how a `call` of verb V with roles R finds a program, cheapest rung first.
 *
 *  0. **Library**: a built-in shared verb (program/library.ts) whose needs the roles meet. Skipped for a verb the
 *     library lacks, or when none of its programs' needs are met (the ladder climbs on).
 *  1. **Exact cache**: a validated, unretired program stored under the request's `ProgramKey` (§4.2,
 *     program/key.ts). The request's roles are projected on each distinct read set among the programs cached for
 *     the verb, and the best-ranked hit that binds on the request's world is taken. One SQLite lookup per read set.
 *  2. **Embedding**: only with an embedder (OPENAI_API_KEY): the nearest cached program for a similar verb phrase
 *     in the same partition (the roles' names and body plans), cosine >= 0.92, that binds. The hit is cached under
 *     the request's key, so the next request is rung 1. If the embedding call fails the rung is skipped; it is never
 *     replaced by lexical matching.
 *  3. **Jev**: only when Jev is configured (TYPESAFE_API_KEY) and rung 2 found candidates at cosine 0.80-0.92: Jev
 *     picks among the top three, p >= 0.7, that binds.
 *  4. **Program job**: the LLM writes a program (llm/program-prompt.ts), validated (gen/validate.ts) with one
 *     repair turn, stored with its key, vector and validation reports. While it runs, the actor thinks
 *     (`onJob`). A second request for the same key while the job runs waits for it.
 *
 * Every rung's answer is dry-bound on the request's world before it is taken, so an unbindable program fails
 * loudly on the server (§4.8).
 */
import { LIBRARY } from '../../shared/program/library';
import { bindProgram, needsMissing, rigOf } from '../../shared/program/bind';
import { CONTRACT, ProgramSchema, programHash, type Program } from '../../shared/program/schema';
import { keyPrefix, programKey, readSetId, readSetOf, type ReadSet } from '../../shared/program/key';
import { anchorsOf } from '../../shared/figure/anchors';
import { figureOfEntity } from '../../shared/engine/transform';
import { sizeOf } from '../../shared/engine/world-line';
import type { Engine } from '../../shared/engine/index';
import type { LabRole } from '../../shared/engine/lab';
import type { WarnCode } from '../../shared/engine/codes';
import type { Db } from '../db';
import type { LlmProvider } from '../llm/provider';
import { costUsd } from '../llm/usage';
import type { JevAsk } from '../llm/classify';
import { buildProgramSystemPrompt, buildProgramUserPrompt, buildRepairPrompt, type RoleView } from '../llm/program-prompt';
import { cosine, type Embedder } from './embed';
import { peersFor } from './subjects';
import { callsOf, reportText, validateProgram, type ValidationReport } from './validate';

export type Rung = 0 | 1 | 2 | 3 | 4;

/** A `call` to resolve: its verb, its roles (entity ids, or `player`) and the words it was asked in. */
export interface CallRequest {
  verb: string;
  roles: Record<string, string>;
  /** The verb phrase ("rain dance"); default the verb's words. */
  phrase?: string;
  /** The request's world (gen/world.ts). */
  engine: Engine;
}

export interface CallResolution {
  ok: boolean;
  rung?: Rung;
  /** The verb the call runs (rung 2 and 3 may find a program for another verb). */
  verb: string;
  /** A library verb: the receiving engine chooses among its own programs, nothing is pinned or sent. */
  library?: boolean;
  /** The program to pin and send (rungs 1 to 4). */
  program?: Program;
  hash?: string;
  /** Cached programs it calls, which the client must learn too (sent before it). */
  deps?: Array<{ hash: string; body: Program }>;
  key?: string;
  jobId?: string;
  error?: string;
  ms: number;
}

export interface LadderDeps {
  db: Db;
  provider: LlmProvider;
  /** The model whose rates price the jobs (llm/usage.ts). */
  model?: string;
  embedder?: Embedder | null;
  jev?: JevAsk | null;
  log?: (msg: string) => void;
  /** Each job call's timeout (default 25 s). */
  jobTimeoutMs?: number;
}

/** Rung 2 accepts at this cosine, and offers Jev candidates from rung 3's floor up to it (§4.1). */
export const EMBED_ACCEPT = 0.92;
export const JEV_FLOOR = 0.8;
export const JEV_ACCEPT = 0.7;

const LIBRARY_VERBS = new Set(LIBRARY.map((p) => p.verb));
export const isLibraryVerb = (verb: string): boolean => LIBRARY_VERBS.has(verb);

/** A verb's words ("rain_dance" is "rain dance"). */
export const phraseOf = (verb: string): string => verb.replace(/_/g, ' ');

/** The rung-2 partition a request falls in: its roles' names and body plans. */
export function partitionOf(engine: Engine, roles: Record<string, string>): string {
  return Object.keys(roles)
    .sort()
    .map((r) => {
      const id = roles[r].split('.')[0];
      const e = id === 'player' ? null : engine.world.get(id);
      return `${r}:${e ? rigOf(e) : 'player'}`;
    })
    .join('|');
}

/** Whether a program binds on the request's world with no coded warning (a dry bind, §4.8). Returns why not. */
export function dryBind(engine: Engine, prog: Program, roles: Record<string, string>): string | null {
  const ids: Record<string, string> = {};
  const hints: Record<string, string> = {};
  for (const [r, v] of Object.entries(roles)) {
    const [id, hint] = v.split('.');
    ids[r] = id;
    if (hint) hints[r] = hint;
  }
  for (const [role, need] of Object.entries(prog.roles)) {
    const id = ids[role];
    if (id === undefined) return `role ${role} is not given`;
    const e = id === 'player' ? null : engine.world.get(id);
    if (e === undefined) return `no thing "${id}"`;
    const miss = needsMissing(engine, e, need);
    if (miss.length) return `${role} (${e?.word ?? 'player'}) lacks ${miss.join(', ')}`;
  }
  const warns: Array<{ code: WarnCode; msg: string }> = [];
  const off = engine.on((ev) => {
    if (ev.type === 'warn') warns.push({ code: ev.code, msg: ev.msg });
  });
  try {
    const b = bindProgram(engine, prog, ids, { strict: false, hints, label: `call ${prog.verb}` });
    if (!b) return warns[0]?.msg ?? 'it does not bind';
    const bad = warns.find((w) => w.code !== 'EMPTY' && w.code !== 'NO_SLOT');
    return bad ? bad.msg : null;
  } finally {
    off();
  }
}

export class Ladder {
  private readonly readSets = new Map<string, ReadSet>();
  private readonly inflight = new Map<string, Promise<CallResolution>>();
  private readonly phraseVecs = new Map<string, Float32Array>();
  private verbsCache: Set<string> | null = null;

  constructor(private readonly deps: LadderDeps) {}

  get db(): Db {
    return this.deps.db;
  }

  /** The verbs with a live cached program (the router's cached verb phrases). */
  cachedVerbs(): Set<string> {
    this.verbsCache ??= new Set(this.deps.db.cachedVerbs(CONTRACT));
    return this.verbsCache;
  }

  /** The programs a call to a verb may run: the library's, then the cache's. */
  callables(verb: string): Program[] {
    const lib = LIBRARY.filter((p) => p.verb === verb);
    const cached = this.deps.db.programsByKeyPrefix(keyPrefix(verb), CONTRACT).map((r) => r.body as Program);
    return [...lib, ...cached.filter((p) => p.verb === verb)];
  }

  /** The cached (non-library) programs a program calls, transitively, each once, callees first. */
  depsOf(prog: Program, seen = new Set<string>()): Array<{ hash: string; body: Program }> {
    const out: Array<{ hash: string; body: Program }> = [];
    for (const verb of callsOf(prog)) {
      if (isLibraryVerb(verb)) continue;
      for (const p of this.callables(verb)) {
        const h = programHash(p);
        if (seen.has(h)) continue;
        seen.add(h);
        out.push(...this.depsOf(p, seen), { hash: h, body: p });
      }
    }
    return out;
  }

  private readSet(hash: string, p: Program): ReadSet {
    let rs = this.readSets.get(hash);
    if (!rs) this.readSets.set(hash, (rs = readSetOf(p)));
    return rs;
  }

  private hit(rung: Rung, req: CallRequest, prog: Program, hash: string, key: string, t0: number): CallResolution {
    return { ok: true, rung, verb: prog.verb, program: prog, hash, deps: this.depsOf(prog), key, ms: performance.now() - t0 };
  }

  /** Rung 0: a library verb whose needs the roles meet. */
  private rung0(req: CallRequest, t0: number): CallResolution | null {
    if (!isLibraryVerb(req.verb)) return null;
    const ids = Object.fromEntries(Object.entries(req.roles).map(([r, v]) => [r, v.split('.')[0]]));
    // the request's world holds the library alone (requestEngine), so what it chooses is a library program
    const p = req.engine.programs.choose(req.engine, req.verb, ids);
    return p ? { ok: true, rung: 0, verb: req.verb, library: true, ms: performance.now() - t0 } : null;
  }

  /** Rung 1: the exact cache, by key on each distinct read set of the verb's cached programs. */
  private rung1(req: CallRequest, t0: number): CallResolution | null {
    const cached = this.deps.db.programsByKeyPrefix(keyPrefix(req.verb), CONTRACT);
    const tried = new Set<string>();
    for (const c of cached) {
      const rs = this.readSet(c.hash, c.body as Program);
      const id = readSetId(rs);
      if (tried.has(id)) continue;
      tried.add(id);
      const key = programKey(req.engine, req.verb, req.roles, rs);
      for (const hit of this.deps.db.programsForKey(key, CONTRACT)) {
        const prog = hit.body as Program;
        if (dryBind(req.engine, prog, req.roles) === null) return this.hit(1, req, prog, hit.hash, key, t0);
      }
    }
    return null;
  }

  /** Rung 1 alone: a validated cached program for the request's key, whatever the library has (the offers' serving,
   *  gen/fill.ts, takes it over a library program that fails validation on the word). */
  exact(req: CallRequest): CallResolution | null {
    return this.rung1(req, performance.now());
  }

  /** A rung-4 job for the request whatever the lower rungs hold (the bulk fill, §8.4 1f: a library program that
   *  fails validation on a word gets a written one under that word's key). Shares a running job like `resolve`. */
  async job(req: CallRequest): Promise<CallResolution> {
    const t0 = performance.now();
    if (!this.deps.provider.complete) return { ok: false, verb: req.verb, error: 'no provider to write programs', ms: performance.now() - t0 };
    const jobKey = `${req.verb}|${partitionOf(req.engine, req.roles)}|${this.castKey(req)}`;
    let job = this.inflight.get(jobKey);
    if (!job) {
      job = this.write(req, req.phrase ?? phraseOf(req.verb)).finally(() => this.inflight.delete(jobKey));
      this.inflight.set(jobKey, job);
    }
    return { ...(await job), ms: performance.now() - t0 };
  }

  /** Rungs 0 and 1 only: what the router may take without waiting (§4.1). */
  fast(req: CallRequest): CallResolution | null {
    const t0 = performance.now();
    return this.rung0(req, t0) ?? this.rung1(req, t0);
  }

  private async vecOf(phrase: string): Promise<Float32Array | null> {
    const hit = this.phraseVecs.get(phrase);
    if (hit) return hit;
    const em = this.deps.embedder;
    if (!em) return null;
    const { vecs } = await em.embed([phrase]);
    this.phraseVecs.set(phrase, vecs[0]);
    if (this.phraseVecs.size > 500) this.phraseVecs.delete(this.phraseVecs.keys().next().value!);
    return vecs[0];
  }

  /** Rungs 2 and 3: the nearest cached phrase in the partition; Jev among the near misses. */
  private async rung23(req: CallRequest, phrase: string, t0: number): Promise<CallResolution | null> {
    if (!this.deps.embedder) return null;
    let vec: Float32Array | null;
    try {
      vec = await this.vecOf(phrase);
    } catch (err) {
      this.deps.log?.(`[ladder] embedding failed, rung 2 skipped: ${(err as Error).message}`);
      return null;
    }
    if (!vec) return null;
    const part = partitionOf(req.engine, req.roles);
    const scored = this.deps.db
      .programVecs(part, CONTRACT)
      .map((r) => ({ ...r, cos: cosine(vec!, r.vec) }))
      .sort((a, b) => b.cos - a.cos);
    const take = (rung: 2 | 3, r: (typeof scored)[number]): CallResolution | null => {
      const prog = r.body as Program;
      if (!Object.keys(prog.roles).every((role) => role in req.roles)) return null;
      if (dryBind(req.engine, prog, req.roles) !== null) return null;
      // cached under the request's own key too, so the next such request is rung 1
      const key = programKey(req.engine, req.verb, req.roles, this.readSet(r.hash, prog));
      this.deps.db.putProgramKey(key, r.hash, -1);
      this.verbsCache = null;
      return this.hit(rung, req, prog, r.hash, key, t0);
    };
    for (const r of scored) {
      if (r.cos < EMBED_ACCEPT) break;
      const got = take(2, r);
      if (got) return got;
    }
    const near = scored.filter((r) => r.cos >= JEV_FLOOR && r.cos < EMBED_ACCEPT).slice(0, 3);
    if (!this.deps.jev || !near.length) return null;
    try {
      const questions = Object.fromEntries(near.map((r, i) => [`c${i}`, `Is "${r.phrase}" a good way to act out "${phrase}"?`]));
      const ps = await this.deps.jev.ask({ request: phrase, candidates: near.map((r) => r.phrase) }, questions);
      const best = near.map((r, i) => ({ r, p: ps[`c${i}`] ?? 0 })).sort((a, b) => b.p - a.p);
      for (const b of best) {
        if (b.p < JEV_ACCEPT) break;
        const got = take(3, b.r);
        if (got) return got;
      }
    } catch (err) {
      this.deps.log?.(`[ladder] jev failed, rung 3 skipped: ${(err as Error).message}`);
    }
    return null;
  }

  /** Climb the ladder for one call. `onJob` runs before a rung-4 job starts (the actor thinks meanwhile). */
  async resolve(req: CallRequest, hooks: { onJob?: () => Promise<void> | void } = {}): Promise<CallResolution> {
    const t0 = performance.now();
    const phrase = req.phrase ?? phraseOf(req.verb);
    const fast = this.fast(req);
    if (fast) return fast;
    const near = await this.rung23(req, phrase, t0);
    if (near) return near;
    if (!this.deps.provider.complete) return { ok: false, verb: req.verb, error: `no program for "${phrase}" and no provider to write one`, ms: performance.now() - t0 };
    const jobKey = `${req.verb}|${partitionOf(req.engine, req.roles)}|${this.castKey(req)}`;
    let job = this.inflight.get(jobKey);
    if (!job) {
      await hooks.onJob?.();
      job = this.write(req, phrase).finally(() => this.inflight.delete(jobKey));
      this.inflight.set(jobKey, job);
    }
    const res = await job;
    // a waiter re-checks that the stored program binds on its own world
    if (res.ok && res.program && dryBind(req.engine, res.program, req.roles) !== null) return { ok: false, verb: req.verb, error: `the program written for "${phrase}" does not bind here`, ms: performance.now() - t0 };
    return { ...res, ms: performance.now() - t0 };
  }

  /** The words playing the roles, so two requests share a job only when they would write the same program. */
  private castKey(req: CallRequest): string {
    return Object.keys(req.roles)
      .sort()
      .map((r) => req.engine.world.get(req.roles[r].split('.')[0])?.word ?? 'player')
      .join(',');
  }

  /** The roles' things as the lab plays them (null: one is not a code-drawn figure, which the lab cannot run). */
  private castOf(req: CallRequest): Record<string, LabRole> | string {
    const cast: Record<string, LabRole> = {};
    for (const [role, v] of Object.entries(req.roles)) {
      const e = req.engine.world.get(v.split('.')[0]);
      if (!e) return `${role} is ${v === 'player' ? 'the player' : `"${v}", which is not there`}`;
      if (e.structure || !figureOfEntity(e)) return `${role} (${e.word}) is not a code-drawn figure`;
      cast[role] = { word: e.word, scale: e.scale, ...(Object.keys(e.state).length ? { state: { ...e.state } } : {}) };
    }
    return cast;
  }

  /** How a role's thing looks to the job prompt. */
  private view(req: CallRequest, role: string, word: string): RoleView {
    const e = req.engine.world.get(req.roles[role]?.split('.')[0] ?? '');
    const probe = e && e.word === word ? e : null;
    const fig = probe ? figureOfEntity(probe) : null;
    const list = fig ? anchorsOf(fig).list : [];
    return {
      role,
      word,
      rig: probe ? rigOf(probe) : '?',
      size: probe ? sizeOf(probe) : [0, 0, 0],
      anchors: list.map((a) => (a.name === a.type ? a.name : `${a.name}(${a.type})`)).slice(0, 24),
      flags: [...((probe ? req.engine.props(probe)?.flags : undefined) ?? [])].slice(0, 12),
    };
  }

  /** Rung 4: a program job (§4.1, §4.4, §6.3): write, validate, repair once, store. */
  private async write(req: CallRequest, phrase: string): Promise<CallResolution> {
    const t0 = performance.now();
    const db = this.deps.db;
    const jobId = db.startJob('program', `${req.verb}|${partitionOf(req.engine, req.roles)}`);
    const fail = (error: string, attempts: number): CallResolution => {
      db.finishJob(jobId, 'failed', { attempts, error: error.slice(0, 2000) });
      this.deps.log?.(`[ladder] job ${jobId} for "${phrase}" failed: ${error.slice(0, 300)}`);
      return { ok: false, verb: req.verb, error, jobId, ms: performance.now() - t0 };
    };
    const cast = this.castOf(req);
    if (typeof cast === 'string') return fail(`cannot write "${phrase}": ${cast}`, 0);
    const verbs = [...new Set([...LIBRARY.map((p) => p.verb), ...this.cachedVerbs()])].filter((v) => v !== req.verb).sort();
    const system = buildProgramSystemPrompt(verbs);
    const user = buildProgramUserPrompt(req.verb, phrase, [{ label: 'The requester', roles: Object.keys(cast).map((r) => this.view(req, r, cast[r].word)) }]);
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: user }];
    const model = this.deps.model ?? this.deps.provider.name;
    let report: ValidationReport | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      let text: string;
      try {
        const res = await this.deps.provider.complete!({ system, messages, maxTokens: 3000, temperature: 0.2, signal: AbortSignal.timeout(this.deps.jobTimeoutMs ?? 25000), meta: { job: 'program', verb: req.verb, phrase, attempt } });
        db.addJobUsage(jobId, res.usage.tokensIn, res.usage.tokensOut, costUsd(model, res.usage.tokensIn, res.usage.tokensOut));
        text = res.text;
      } catch (err) {
        return fail(`the provider failed: ${(err as Error).message}`, attempt);
      }
      let raw: unknown;
      try {
        const json = JSON.parse(text) as { program?: unknown };
        raw = json && typeof json === 'object' && 'program' in json ? json.program : json;
      } catch {
        raw = null;
      }
      // the verb is the request's, whatever the model called it
      if (raw && typeof raw === 'object' && (raw as { verb?: unknown }).verb !== req.verb) raw = { ...(raw as object), verb: req.verb };
      const parsed = ProgramSchema.safeParse(raw);
      const peers = parsed.success ? peersFor(parsed.data, cast.self) : [];
      const v = validateProgram(raw, { cast, peers, callables: (verb) => this.callables(verb), programs: parsed.success ? this.depsOf(parsed.data).map((d) => d.body) : [] });
      report = v.report;
      if (v.program) return this.store(req, phrase, v.program, v.report, cast, jobId, attempt, t0);
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: buildRepairPrompt(reportText(v.report)) });
    }
    return fail(reportText(report!), 2);
  }

  private async store(req: CallRequest, phrase: string, prog: Program, report: ValidationReport, cast: Record<string, LabRole>, jobId: string, attempts: number, t0: number): Promise<CallResolution> {
    const db = this.deps.db;
    const hash = programHash(prog);
    const key = programKey(req.engine, req.verb, req.roles, this.readSet(hash, prog));
    db.putProgram({ hash, verb: prog.verb, cls: prog.class, contract: CONTRACT, body: prog, source: 'llm' });
    db.putProgramKey(key, hash);
    for (const s of report.subjects) db.putValidation({ hash, subject: s.subject, contract: CONTRACT, ok: s.ok, report: { codes: s.codes, ms: s.ms, requester: cast.self.word } });
    if (this.deps.embedder) {
      try {
        const { vecs, usage } = await this.deps.embedder.embed([phrase]);
        db.putProgramVec(hash, partitionOf(req.engine, req.roles), phrase, vecs[0]);
        db.addJobUsage(jobId, usage.tokensIn, 0, costUsd(this.deps.embedder.name, usage.tokensIn, 0));
      } catch (err) {
        this.deps.log?.(`[ladder] could not embed "${phrase}": ${(err as Error).message}`);
      }
    }
    db.finishJob(jobId, 'done', { attempts });
    this.verbsCache = null;
    this.deps.log?.(`[ladder] wrote ${prog.verb} (${hash}) for ${cast.self.word} in ${attempts} attempt(s), ${Math.round(performance.now() - t0)} ms; key ${key}`);
    return { ok: true, rung: 4, verb: prog.verb, program: prog, hash, deps: this.depsOf(prog), key, jobId, ms: performance.now() - t0 };
  }
}
