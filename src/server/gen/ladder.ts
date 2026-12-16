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
 *
 * Votes (1f, §4.5, gen/votes.ts): a retired program is served by no rung (a retired builtin is skipped at rung 0,
 * so the ladder climbs to its regenerated challenger). When a key holds several live programs (a challenger beside
 * the program before it), rung 1 picks one by their traffic weights from the command's seed, so the choice is the
 * server's and the client replays the program it was sent. `regenerate` writes a new program for a retired one's
 * key, from the cast stored when it was written (or a set word that meets its needs, for a builtin).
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
import { peersFor, SET_WORDS } from './subjects';
import { hash32 } from '../../shared/engine/math';
import { labEngine, labThing } from '../../shared/engine/lab';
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
  /** The command's seed, for the A/B pick among several live programs on a key (1f); default a counter. */
  seed?: string;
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
  /** Builtins the votes retired (1f), by verb then hash. */
  private retiredLib: Map<string, Set<string>> | null = null;
  /** Regenerations running, by the hash they replace. */
  private readonly regens = new Map<string, { jobId: string; done: Promise<CallResolution> }>();
  private seq = 0;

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

  /** Forget what the votes changed (retired builtins, cached verbs), after a vote or a regeneration. */
  invalidate(): void {
    this.retiredLib = null;
    this.verbsCache = null;
  }

  private retiredBuiltins(): Map<string, Set<string>> {
    if (this.retiredLib) return this.retiredLib;
    const m = new Map<string, Set<string>>();
    for (const h of this.deps.db.retiredBuiltins()) {
      const p = LIBRARY.find((x) => programHash(x) === h);
      if (p) m.set(p.verb, (m.get(p.verb) ?? new Set()).add(h));
    }
    return (this.retiredLib = m);
  }

  /** Rung 0: a library verb whose needs the roles meet, unless the votes retired the program it would choose. */
  private rung0(req: CallRequest, t0: number): CallResolution | null {
    if (!isLibraryVerb(req.verb)) return null;
    const ids = Object.fromEntries(Object.entries(req.roles).map(([r, v]) => [r, v.split('.')[0]]));
    // the request's world holds the library alone (requestEngine), so what it chooses is a library program
    const p = req.engine.programs.choose(req.engine, req.verb, ids);
    if (!p) return null;
    const retired = this.retiredBuiltins().get(req.verb);
    if (retired && retired.has(programHash(p))) return null;
    return { ok: true, rung: 0, verb: req.verb, library: true, ms: performance.now() - t0 };
  }

  /** The order to try a key's live programs in: with several of the best rank (an A/B), one picked by their
   *  traffic weights from the seed first, then the rest as ranked (§4.5). */
  private abOrder<T extends { hash: string; rank: number; traffic: number }>(hits: T[], key: string, seed: string): T[] {
    const top = hits.filter((h) => h.rank === hits[0]?.rank);
    if (top.length < 2) return hits;
    const total = top.reduce((n, h) => n + Math.max(0, h.traffic), 0);
    if (total <= 0) return hits;
    let u = (hash32('ab', seed, key) / 4294967296) * total;
    let pick = top[top.length - 1];
    for (const h of top) {
      u -= Math.max(0, h.traffic);
      if (u < 0) {
        pick = h;
        break;
      }
    }
    return [pick, ...hits.filter((h) => h !== pick)];
  }

  /** Rung 1: the exact cache, by key on each distinct read set of the verb's cached programs. */
  private rung1(req: CallRequest, t0: number): CallResolution | null {
    const cached = this.deps.db.programsByKeyPrefix(keyPrefix(req.verb), CONTRACT);
    const tried = new Set<string>();
    const seed = req.seed ?? `seq:${this.seq++}`;
    for (const c of cached) {
      const rs = this.readSet(c.hash, c.body as Program);
      const id = readSetId(rs);
      if (tried.has(id)) continue;
      tried.add(id);
      const key = programKey(req.engine, req.verb, req.roles, rs);
      for (const hit of this.abOrder(this.deps.db.programsForKey(key, CONTRACT), key, seed)) {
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
  private async write(req: CallRequest, phrase: string, regen?: Regen): Promise<CallResolution> {
    const t0 = performance.now();
    const db = this.deps.db;
    const jobId = db.startJob('program', `${req.verb}|${partitionOf(req.engine, req.roles)}`);
    regen?.onJob(jobId);
    const fail = (error: string, attempts: number): CallResolution => {
      db.finishJob(jobId, 'failed', { attempts, error: error.slice(0, 2000) });
      this.deps.log?.(`[ladder] job ${jobId} for "${phrase}" failed: ${error.slice(0, 300)}`);
      return { ok: false, verb: req.verb, error, jobId, ms: performance.now() - t0 };
    };
    const cast = this.castOf(req);
    if (typeof cast === 'string') return fail(`cannot write "${phrase}": ${cast}`, 0);
    const verbs = [...new Set([...LIBRARY.map((p) => p.verb), ...this.cachedVerbs()])].filter((v) => v !== req.verb).sort();
    const system = buildProgramSystemPrompt(verbs);
    let user = buildProgramUserPrompt(req.verb, phrase, [{ label: 'The requester', roles: Object.keys(cast).map((r) => this.view(req, r, cast[r].word)) }]);
    if (regen) user += `\n\n${retiredNote(regen.body)}`;
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: user }];
    // the program this job replaces, or one the answer repeats that the votes retired: the next answer must differ
    let avoid = regen?.parent;
    const model = this.deps.model ?? this.deps.provider.name;
    let report: ValidationReport | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      let text: string;
      try {
        const res = await this.deps.provider.complete!({ system, messages, maxTokens: 3000, temperature: 0.2, signal: AbortSignal.timeout(this.deps.jobTimeoutMs ?? 25000), meta: { job: 'program', verb: req.verb, phrase, attempt, ...(avoid ? { regen: avoid } : {}) } });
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
      // a program the votes retired is never served again, so writing it once more is a failure to repair
      const old = v.program ? db.programInfo(programHash(v.program)) : null;
      if (v.program && old?.retired) {
        avoid = old.hash;
        report = null;
        messages.push({ role: 'assistant', content: text }, { role: 'user', content: retiredNote(v.program) });
        continue;
      }
      if (v.program) return this.store(req, phrase, v.program, v.report, cast, jobId, attempt, t0, regen);
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: buildRepairPrompt(reportText(v.report)) });
    }
    return fail(report ? reportText(report) : 'it wrote a program the votes retired', 2);
  }

  private async store(req: CallRequest, phrase: string, prog: Program, report: ValidationReport, cast: Record<string, LabRole>, jobId: string, attempts: number, t0: number, regen?: Regen): Promise<CallResolution> {
    const db = this.deps.db;
    const hash = programHash(prog);
    const key = programKey(req.engine, req.verb, req.roles, this.readSet(hash, prog));
    db.putProgram({ hash, verb: prog.verb, cls: prog.class, contract: CONTRACT, body: prog, source: 'llm', ...(regen ? { parent: regen.parent } : {}) });
    // a program entering a key that has a live one already, or replacing one, is a challenger (§4.5 A/B)
    const challenger = !!regen || db.programsForKey(key, CONTRACT).some((h) => h.hash !== hash);
    if (challenger) db.putProgramKeyTraffic(key, hash, CHALLENGER_TRAFFIC);
    else db.putProgramKey(key, hash);
    if (regen?.key && regen.key !== key) db.putProgramKeyTraffic(regen.key, hash, CHALLENGER_TRAFFIC);
    db.putCast({ key, verb: req.verb, phrase, cast });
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

  /* ----- regeneration (1f, §4.5) ----- */

  /** Whether a regeneration of a program is running, and its job. */
  regenerating(hash: string): string | null {
    return this.regens.get(hash)?.jobId ?? null;
  }

  /**
   * Write a new program for the key a (retired) program served: a rung-4 job on the cast it was written for, told
   * what it replaces, stored as a challenger (traffic 0.5) with `parent` the old hash. A builtin, or a program
   * stored before casts were, is written for set words that meet its needs. One job per program at a time.
   * Returns the job's id and its end, or why it cannot start.
   */
  regenerate(hash: string): { jobId: string; done: Promise<CallResolution> } | { error: string } {
    const running = this.regens.get(hash);
    if (running) return running;
    const db = this.deps.db;
    const info = db.programInfo(hash);
    if (!info) return { error: `no program ${hash}` };
    if (!this.deps.provider.complete) return { error: 'no provider to write programs' };
    const parsed = ProgramSchema.safeParse(info.body);
    if (!parsed.success) return { error: `program ${hash} does not parse` };
    const prog = parsed.data;
    const keys = db.keysOf(hash);
    const stored = keys.map((k) => db.castOf(k.key)).find((c) => !!c) ?? null;
    const cast = (stored?.cast as Record<string, LabRole> | undefined) ?? stockCast(prog);
    if (!cast) return { error: `no set thing meets the needs of ${prog.verb}, so there is nothing to write it for` };
    const roles: Record<string, string> = {};
    const engine = labEngine(
      Object.entries(cast).map(([role, r], i) => {
        roles[role] = `r_${role}`;
        return labThing(`r_${role}`, r.word, [i * 4, 0, 0], { ...(r.scale && r.scale !== 1 ? { scale: r.scale } : {}), ...(r.state ? { state: { ...r.state } } : {}) });
      }),
    );
    const req: CallRequest = { verb: prog.verb, roles, phrase: stored?.phrase ?? phraseOf(prog.verb), engine };
    let jobId = '';
    const done = this.write(req, req.phrase!, { parent: hash, body: prog, key: keys[0]?.key, onJob: (id) => (jobId = id) })
      .catch((err: Error): CallResolution => {
        if (jobId) db.finishJob(jobId, 'failed', { error: err.message.slice(0, 2000) });
        this.deps.log?.(`[ladder] regenerating ${hash} failed: ${err.message}`);
        return { ok: false, verb: prog.verb, error: err.message, ms: 0 };
      })
      .finally(() => {
        this.regens.delete(hash);
        this.invalidate();
      });
    const entry = { jobId, done };
    this.regens.set(hash, entry);
    return entry;
  }
}

/** A regenerated program enters its key at this traffic weight (§4.5). */
export const CHALLENGER_TRAFFIC = 0.5;

/** What a regeneration job knows: the program it replaces, that program's key, and how to report its job id. */
interface Regen {
  parent: string;
  body: Program;
  key?: string;
  onJob: (jobId: string) => void;
}

/** The job prompt's note on a program the votes retired. */
function retiredNote(body: Program): string {
  return `Players voted this program for "${body.verb}" down, so it was retired:\n${JSON.stringify(body).slice(0, 2500)}\nWrite a different program that acts it out better. Answer with the JSON object only.`;
}

/** Set words to write a program for when no cast was stored (a builtin): for each role, the first set word, in an
 *  order fixed by the verb, that meets its needs; null when a role has none or the whole does not bind. */
function stockCast(prog: Program): Record<string, LabRole> | null {
  const cast: Record<string, LabRole> = {};
  const order = [...SET_WORDS].sort((a, b) => hash32('regen', prog.verb, a) - hash32('regen', prog.verb, b));
  for (const [role, need] of Object.entries(prog.roles)) {
    const word = order.find((w) => {
      const e = labEngine([labThing('probe', w, [0, 0, 0])]);
      return needsMissing(e, e.world.get('probe')!, need).length === 0;
    });
    if (!word) return null;
    cast[role] = { word };
  }
  const roles: Record<string, string> = {};
  const engine = labEngine(Object.entries(cast).map(([role, r], i) => ((roles[role] = `r_${role}`), labThing(`r_${role}`, r.word, [i * 4, 0, 0]))));
  return dryBind(engine, prog, roles) === null ? cast : null;
}
