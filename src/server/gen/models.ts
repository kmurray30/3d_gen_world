/**
 * Generated models on the server (design §4.6, §4.8, decision 3): the model job that writes one for an unknown
 * word, the store of models made, who sees which, and what a command, `GET /api/models/:word` and a world's load
 * deliver.
 *
 * The job: the LLM writes the model as JSON (model-prompt.ts); it is read, checked for shape (figure/model.ts
 * checkModel: parts, connection, height, pivots, the class contract, anchors and their names) and run in the engine
 * (model-lab.ts: the shared verbs its offers and classes list, and its own clicks). A model that fails gets one
 * repair turn with the report. One that passes is stored in `gen_models` as `trial`, with its anchors and its
 * requester, and registered here, so this server validates later steps against it. Each job writes a `gen_jobs`
 * row with its tokens and cost (§4.3).
 *
 * Who sees a trial model (decision 3, recommendation (b): the requester only, until promoted): there are no
 * accounts (one shared passcode), so the requester is the world it was asked for in. Everyone in that world sees
 * it, on every client (the stream, a world's load, `GET /api/models/:word?world=`); other worlds get the
 * placeholder card for the word, and no second job, until it is live. Promotion (the owner's thumbs-up, device
 * votes) is 1f.
 */
import { anchorsOf, type AnchorSet } from '../../shared/figure/anchors';
import { checkModel, compileModel, isGeneratedWord, mendModel, MODEL_VERSION, modelHash, modelKey, ModelSchema, type Model, type ModelDelivery } from '../../shared/figure/model';
import { DEFAULT_HEIGHT_M, defaultSprite } from '../../shared/engine/sizing';
import { resolveFigureWord } from '../../shared/props/units';
import type { WordResolution } from '../../shared/schema';
import type { Db, GenModelRow } from '../db';
import type { JobRequest, JobResult, LlmProvider } from '../llm/provider';
import { costUsd } from '../llm/usage';
import { modelRepair, modelSystem, modelUser, readModelAnswer } from '../llm/model-prompt';
import { offerChecks } from './model-lab';
import { Vocab } from '../vocab';

/** §4.7: model jobs get 4,000 output tokens at temperature 0.2. */
const MAX_TOKENS = 4000;
const TEMPERATURE = 0.2;
const TIMEOUT_MS = 25000;
/** The first answer and one repair turn (§4.4). */
const ATTEMPTS = 2;

interface Stored {
  hash: string;
  word: string;
  body: Model;
  anchors: AnchorSet;
  status: GenModelRow['status'];
  requester: string | null;
  at: number;
}

export interface ModelJobResult {
  delivery: ModelDelivery | null;
  attempts: number;
  problems: string[];
}

/** What a command's validator asks about the words its steps spawn or morph into (validate.ts). */
export interface ModelHook {
  /** A word's generated model for this world (with its resolution and the model to send before the step), a
   *  placeholder when its model is not this world's to see, or null to keep the vocabulary's answer. May run a
   *  model job for an unknown word. */
  forWord(word: string, alt?: readonly string[]): Promise<{ res: WordResolution; model?: ModelDelivery } | null>;
  /** A word whose model exists but is not this world's to see (its things are pictures here). */
  hidden(word: string): boolean;
}

export const requesterOf = (slug: string) => `world:${slug}`;

/** A fuzzy vocabulary hit counts for a model word only when it looks like a typo (one letter more or less): a
 *  jackalope is not a jackal. Stands in for Jev's yes or no on fuzzy hits (§2.7) until the ladder wires it. */
const typoLike = (a: string, b: string) => Math.abs(a.length - b.length) <= 1;

export class ModelService {
  /** Each word's models not retired, newest first. */
  private readonly byWord = new Map<string, Stored[]>();
  private readonly inflight = new Map<string, Promise<ModelJobResult>>();
  /** Regenerations running (1f), by the hash of the model they replace. */
  private readonly regens = new Map<string, { jobId: string; done: Promise<ModelJobResult> }>();
  private seq = 0;

  constructor(
    private readonly db: Db,
    private readonly provider: LlmProvider,
    private readonly vocab: Vocab,
    private readonly log: (msg: string) => void = () => undefined,
  ) {
    this.load();
  }

  /** Read the store and register each word's current model (its newest live one, else its newest trial). */
  private load(): void {
    for (const row of this.db.genModels(MODEL_VERSION)) {
      const r = ModelSchema.safeParse(JSON.parse(row.body));
      if (!r.success) continue;
      this.remember({ hash: row.hash, word: row.word, body: r.data, anchors: JSON.parse(row.anchors) as AnchorSet, status: row.status, requester: row.requester, at: row.created_at });
    }
    for (const word of this.byWord.keys()) this.registerCurrent(word);
  }

  private remember(s: Stored): void {
    const list = (this.byWord.get(s.word) ?? []).filter((x) => x.hash !== s.hash);
    list.push(s);
    list.sort((a, b) => b.at - a.at || (a.hash < b.hash ? -1 : 1));
    this.byWord.set(s.word, list);
  }

  /** The model this process registers for a word: the newest live one, else the newest trial. */
  private registerCurrent(word: string): void {
    const list = this.byWord.get(word) ?? [];
    const cur = list.find((s) => s.status === 'live') ?? list[0];
    if (!cur) return;
    try {
      compileModel(cur.body);
    } catch (e) {
      this.log(`[model] ${word} ${cur.hash} does not build: ${(e as Error).message}`);
    }
  }

  /** Whether any model of the word exists (live or trial, for anyone). */
  has(word: string): boolean {
    return !!this.byWord.get(modelKey(word))?.length;
  }

  /** The model of a word a world sees: the newest live one, else the newest trial that world asked for. */
  visible(word: string, slug: string): Stored | null {
    const list = this.byWord.get(modelKey(word)) ?? [];
    return list.find((s) => s.status === 'live') ?? list.find((s) => s.status === 'trial' && s.requester === requesterOf(slug)) ?? null;
  }

  delivery(word: string, slug: string): ModelDelivery | null {
    const s = this.visible(word, slug);
    return s ? { word: s.word, hash: s.hash, body: s.body, anchors: s.anchors } : null;
  }

  /** Every model not retired, live or trial, for anyone (the viewer's models list, 1f): newest first by word. */
  list(): Array<ModelDelivery & { status: GenModelRow['status']; requester: string | null; at: number }> {
    const out: Array<ModelDelivery & { status: GenModelRow['status']; requester: string | null; at: number }> = [];
    for (const word of [...this.byWord.keys()].sort())
      for (const s of this.byWord.get(word) ?? []) if (s.status !== 'retired') out.push({ word: s.word, hash: s.hash, body: s.body, anchors: s.anchors, status: s.status, requester: s.requester, at: s.at });
    return out;
  }

  /** The models a world's things need (every generated word it contains that it may see), for its load. */
  deliveriesFor(words: Iterable<string>, slug: string): ModelDelivery[] {
    const out: ModelDelivery[] = [];
    const seen = new Set<string>();
    for (const w of words) {
      const key = modelKey(w);
      if (seen.has(key) || !this.byWord.has(key)) continue;
      seen.add(key);
      const d = this.delivery(key, slug);
      if (d) out.push(d);
    }
    return out;
  }

  /** Promote or retire a model (the 1f votes, gen/votes.ts); the word's current model is registered again. */
  setStatus(hash: string, status: GenModelRow['status']): void {
    this.db.setGenModelStatus(hash, status);
    // one brought back from retirement (the owner's thumbs-up, 1f) is read from the store again
    const row = status !== 'retired' && ![...this.byWord.values()].some((l) => l.some((x) => x.hash === hash)) ? this.db.genModel(hash) : null;
    const body = row ? ModelSchema.safeParse(JSON.parse(row.body)) : null;
    if (row && body?.success) this.remember({ hash, word: row.word, body: body.data, anchors: JSON.parse(row.anchors) as AnchorSet, status, requester: row.requester, at: row.created_at });
    for (const [word, list] of this.byWord) {
      const s = list.find((x) => x.hash === hash);
      if (!s) continue;
      s.status = status;
      this.byWord.set(word, list.filter((x) => x.status !== 'retired'));
      this.registerCurrent(word);
    }
  }

  /** The hook a command's validator uses, for one world and command. */
  hook(slug: string, command?: string): ModelHook {
    return {
      hidden: (word) => this.has(word) && !this.visible(word, slug),
      forWord: async (word, alt = []) => {
        const key = modelKey(Vocab.normalize(word) || word);
        if (!key) return null;
        if (this.has(key)) {
          const d = this.delivery(key, slug);
          const res = d ? resolveFigureWord(key) : null;
          return d && res ? { res, model: d } : { res: placeholder(key) };
        }
        if (!this.unknown(word, alt)) return null;
        const job = await this.generate(key, slug, command);
        const res = job.delivery ? resolveFigureWord(key) : null;
        return job.delivery && res ? { res, model: job.delivery } : null;
      },
    };
  }

  /** A word nothing draws: no rung of the vocabulary has it (a fuzzy hit only if it looks like a typo), nor an
   *  alternate. */
  private unknown(word: string, alt: readonly string[]): boolean {
    const hit = this.vocab.resolveWordHow(word);
    // a generated model registered here is no vocabulary word (this service has none of it: asked by has() first)
    if (hit && !isGeneratedWord(hit.word) && !(hit.how === 'fuzzy' && !typoLike(Vocab.normalize(word), hit.word))) return false;
    return !alt.some((a) => {
      const h = this.vocab.resolveWordHow(a);
      return h && h.how !== 'fuzzy' && h.how !== 'tail';
    });
  }

  /** Run a model job for a word (one at a time per word), for a world. */
  generate(word: string, slug: string, command?: string): Promise<ModelJobResult> {
    const key = modelKey(word);
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.run(key, requesterOf(slug), command).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /** Whether a regeneration of a model is running, and its job. */
  regenerating(hash: string): string | null {
    return this.regens.get(hash)?.jobId ?? null;
  }

  /**
   * Retire a model and write a fresh one for its word (1f, §4.5), for the same requester, told not to repeat it.
   * The new one is a trial like any other. One job per word at a time; returns the job's id and its end.
   */
  regenerate(hash: string): { jobId: string; done: Promise<ModelJobResult> } | { error: string } {
    const running = this.regens.get(hash);
    if (running) return running;
    const row = this.db.genModel(hash);
    if (!row) return { error: `no model ${hash}` };
    if (row.status !== 'retired') this.setStatus(hash, 'retired');
    const word = row.word;
    if (this.inflight.has(word)) return { error: `a model job for "${word}" is running already` };
    const id = this.jobId(word);
    const done = this.run(word, row.requester ?? 'owner', undefined, id, hash)
      .catch((e: Error): ModelJobResult => {
        this.log(`[model] regenerating ${word} failed: ${e.message}`);
        return { delivery: null, attempts: 0, problems: [e.message] };
      })
      .finally(() => {
        this.inflight.delete(word);
        this.regens.delete(hash);
      });
    this.inflight.set(word, done);
    const entry = { jobId: id, done };
    this.regens.set(hash, entry);
    return entry;
  }

  private jobId(word: string): string {
    return `model:${word}:${Date.now().toString(36)}${(this.seq++).toString(36)}`;
  }

  private async run(word: string, requester: string, command?: string, jobId?: string, regen?: string): Promise<ModelJobResult> {
    const id = jobId ?? this.jobId(word);
    const job = { id, kind: 'model', key: word, state: 'running' as const, attempts: 0, error: null as string | null, tokens_in: 0, tokens_out: 0, cost_usd: 0, at: Date.now() };
    this.db.putGenJob(job);
    const complete = this.provider.complete?.bind(this.provider);
    if (!complete) {
      this.db.putGenJob({ ...job, state: 'failed', error: 'the provider cannot run jobs', at: Date.now() });
      return { delivery: null, attempts: 0, problems: ['the provider cannot run jobs'] };
    }
    const system = modelSystem();
    const user = modelUser(word, command);
    const messages: JobRequest['messages'] = [{ role: 'user', content: regen ? `${user}\n${retiredNote(regen)}` : user }];
    let avoid = regen;
    let problems: string[] = [];
    const started = Date.now();
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      job.attempts = attempt;
      let r: JobResult;
      try {
        r = await complete({ system, messages, maxTokens: MAX_TOKENS, temperature: TEMPERATURE, signal: AbortSignal.timeout(TIMEOUT_MS), meta: { job: 'model', word, attempt, ...(avoid ? { regen: avoid } : {}) } });
      } catch (e) {
        problems = [`the model call failed: ${(e as Error).message}`];
        break;
      }
      job.tokens_in += r.usage.tokensIn;
      job.tokens_out += r.usage.tokensOut;
      job.cost_usd += costUsd(this.provider.name, r.usage.tokensIn, r.usage.tokensOut);
      const answer = readModelAnswer(r.text, word);
      // where a kit puts its joints is the builder's: extras floating off them are slid on (mendModel)
      const read = answer.error ? answer : { ...answer, raw: mendModel(answer.raw) };
      const model = read.error ? null : ModelSchema.safeParse(read.raw);
      if (read.error) problems = [read.error];
      else {
        const check = checkModel(read.raw);
        problems = check.problems;
        if (check.ok && model?.success && check.fig) problems = offerChecks(model.data, check.fig).problems;
        // a model the votes retired is never sent again, so writing it once more is a failure to repair (1f)
        const again = !problems.length && model?.success ? this.db.genModel(modelHash(model.data)) : null;
        if (again?.status === 'retired') {
          avoid = again.hash;
          problems = [retiredNote(again.hash)];
        }
        if (!problems.length && model?.success) {
          const delivery = this.accept(model.data, requester);
          this.db.putGenJob({ ...job, state: 'done', error: null, at: Date.now() });
          this.log(`[model] ${word}: ${delivery.hash} after ${attempt} attempt(s) in ${Date.now() - started} ms (${job.tokens_in}+${job.tokens_out} tokens, $${job.cost_usd.toFixed(4)})`);
          return { delivery, attempts: attempt, problems: [] };
        }
      }
      if (attempt < ATTEMPTS) messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: modelRepair(problems) });
    }
    this.db.putGenJob({ ...job, state: 'failed', error: problems.join('; ').slice(0, 2000), at: Date.now() });
    this.log(`[model] ${word}: no model (${problems.slice(0, 3).join('; ')})`);
    return { delivery: null, attempts: job.attempts, problems };
  }

  /** Store a passing model as a trial for its requester, and register it here. */
  private accept(model: Model, requester: string): ModelDelivery {
    const c = compileModel(model);
    const s: Stored = { hash: c.hash, word: c.word, body: model, anchors: anchorsOf(c.fig), status: 'trial', requester, at: Date.now() };
    this.db.putGenModel({ hash: s.hash, word: s.word, contract: MODEL_VERSION, body: JSON.stringify(model), anchors: JSON.stringify(s.anchors), status: 'trial', requester, created_at: s.at });
    this.remember(s);
    return { word: s.word, hash: s.hash, body: s.body, anchors: s.anchors };
  }
}

/** The job prompt's note on a model the votes retired. */
function retiredNote(hash: string): string {
  return `Players voted a model for this word down (${hash}), so it was retired: write a clearly different one.`;
}

/** The placeholder card for a word (vocab.ts resolve's last resort). */
function placeholder(word: string): WordResolution {
  return { word, sprite: defaultSprite('object'), kind: 'object', heightM: DEFAULT_HEIGHT_M.object, solid: true, huge: false, placeholder: true };
}
