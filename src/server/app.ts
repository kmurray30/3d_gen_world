import '../shared/figure/catalog/index';
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { checkOwnerPasscode, checkPasscode, clearOwnerCookie, isAuthed, isOwner, issueCookie, issueOwnerCookie, requireAuth, type AuthConfig } from './auth';
import { today, type Db } from './db';
import type { LlmProvider } from './llm/provider';
import { RateLimiter, clientIp } from './ratelimit';
import { commandRoutes } from './routes/command';
import { talkRoutes } from './routes/talk';
import { worldsRoutes } from './routes/worlds';
import { animRatingsRoutes } from './routes/anim-ratings';
import { modelsRoutes } from './routes/models';
import { votesRoutes } from './routes/votes';
import { VoteService } from './gen/votes';
import { fillRoutes, offersRoutes } from './routes/offers';
import { Filler } from './gen/fill';
import { setOwnerCheck } from './owner';
import { pairingRoutes } from './routes/pairing';
import { ladderResolver } from './gen/pairing';
import { ModelService } from './gen/models';
import { townWorld } from '../shared/city/town';
import { extraWords, type TownWord, type Tag } from '../shared/city/items';
import TOWN_TAGS from '../shared/city/tags.json';
import { compress } from 'hono/compress';
import { mountStatic } from './static';
import { HeuristicClassifier, type StructureClassifier } from './llm/classify';
import { StructureResolver } from './structures';
import type { Vocab } from './vocab';
import { Ladder } from './gen/ladder';
import { Router } from './gen/router';
import type { Embedder } from './gen/embed';
import { costUsd } from './llm/usage';
import { CostMeter } from './llm/meter';
import type { JevAsk } from './llm/classify';
import { LIBRARY } from '../shared/program/library';
import { CONTRACT, programHash } from '../shared/program/schema';

export interface AppDeps {
  vocab: Vocab;
  provider: LlmProvider;
  db: Db;
  version: string;
  auth: AuthConfig;
  dailyCap: number;
  /** Suggestion calls to the model a day (talk, cache misses only); default four times the command cap. */
  talkCap?: number;
  limits?: { perIpPerMin: number; perSlugPerMin: number; talkPerIpPerMin?: number };
  log?: boolean;
  /** Answer `[repair]` commands (REPAIR_LLM=1). */
  repair?: boolean;
  /** Decides whether novel words are buildings; defaults to the keyword heuristic. */
  classifier?: StructureClassifier;
  /** Vocabulary word drawn as the player's own cutout in third person. */
  avatarWord?: string;
  /** Build the town right after start (the real server), not when first asked for (tests). */
  prebuildTown?: boolean;
  /** Rung 2 of the ladder: phrase embeddings (OPENAI_API_KEY); none skips the rung. */
  embedder?: Embedder | null;
  /** Rung 3 of the ladder: Jev's questions (TYPESAFE_API_KEY); none skips the rung. */
  jev?: JevAsk | null;
  /** The router before the command LLM (decision 14); default on. */
  router?: boolean;
  /** Each command's LLM budget (llm/meter.ts; tests lower it). */
  llmBudget?: { calls: number; tokens: number; costUsd: number };
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  if (deps.log) app.use(logger());
  const perIp = new RateLimiter(deps.limits?.perIpPerMin ?? 10);
  const perSlug = new RateLimiter(deps.limits?.perSlugPerMin ?? 30);
  const talkPerIp = new RateLimiter(deps.limits?.talkPerIpPerMin ?? 40);
  const talkCap = deps.talkCap ?? deps.dailyCap * 4;
  const classifier = deps.classifier ?? new HeuristicClassifier();
  // every LLM call is counted (and a command's calls held to its budget) through the metered provider (llm/meter.ts)
  const meter = new CostMeter(deps.db);
  const provider = meter.provider(deps.provider);
  const embedder = deps.embedder ? meter.embedder(deps.embedder) : null;
  const structures = new StructureResolver(deps.vocab, classifier);
  // generated models (§4.6): the stored ones are registered now, so steps naming them validate
  const models = new ModelService(deps.db, provider, deps.vocab, process.env.VITEST ? undefined : (m) => console.log(m));
  // the program ladder (§4.1): programs stored under another contract go, the builtins are stored again from source
  const stale = deps.db.syncPrograms(
    CONTRACT,
    LIBRARY.map((p) => ({ hash: programHash(p), verb: p.verb, cls: p.class, body: p })),
  );
  if (stale && deps.log) console.log(`[ladder] dropped ${stale} programs stored under an older contract`);
  const ladder = new Ladder({ db: deps.db, provider, model: deps.provider.name, embedder, jev: deps.jev ?? null, log: process.env.VITEST ? undefined : (m) => console.log(m) });
  const router = deps.router === false ? undefined : new Router(ladder);
  // offers on the set and the bulk fill (§8.4 1f)
  const filler = new Filler({ db: deps.db, ladder, warm: !process.env.VITEST, log: process.env.VITEST ? undefined : (m) => console.log(m) });
  const avatarHit = deps.vocab.resolveWord(deps.avatarWord ?? 'boy', 'human');
  const avatarRes = avatarHit ? deps.vocab.entry(avatarHit) : null;
  const avatar = avatarRes ? { word: avatarRes.word, sprite: avatarRes.sprite, heightM: avatarRes.heightM } : undefined;

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      sprites: deps.vocab.counts.withSprite,
      words: deps.vocab.counts.words,
      version: deps.version,
      llm: deps.provider.name,
      classifier: classifier.name,
      commandsToday: deps.db.usage(),
      talkToday: deps.db.usage(`talk:${today()}`),
    }),
  );
  app.get('/api/config', (c) =>
    c.json({ spriteVersion: deps.vocab.version, llm: deps.provider.name, needsPasscode: !!deps.auth.passcode, authed: isAuthed(c, deps.auth), avatar }),
  );
  app.post('/api/auth', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { passcode?: string };
    if (!perIp.take(`auth:${clientIp(c)}`)) return c.json({ error: 'too many attempts, wait a minute' }, 429);
    // the owner's passcode (§4.5) gives the session cookie and the owner cookie; the shared one drops the owner's
    const owner = checkOwnerPasscode(body.passcode ?? '', deps.auth);
    if (!owner && !checkPasscode(body.passcode ?? '', deps.auth)) return c.json({ error: 'wrong passcode' }, 401);
    issueCookie(c, deps.auth);
    if (owner) issueOwnerCookie(c, deps.auth);
    else clearOwnerCookie(c);
    return c.json({ ok: true, owner });
  });

  app.use('/api/worlds/*', requireAuth(deps.auth));
  app.use('/api/worlds', requireAuth(deps.auth));
  app.use('/api/models/*', requireAuth(deps.auth));
  app.use('/api/models', requireAuth(deps.auth));
  // the animation viewer's ratings (see README, "Animation viewer")
  app.use('/api/anim-ratings', requireAuth(deps.auth));
  app.use('/api/anim-ratings/*', requireAuth(deps.auth));
  app.route('/api/anim-ratings', animRatingsRoutes(deps.db));
  for (const path of ['/api/town', '/api/atlas']) {
    app.use(path, requireAuth(deps.auth));
    app.use(path, compress());
  }

  // The Town: every word, real size, where you would find it. Built once (deterministic, a few seconds) and
  // cached; read-only. Built in the background as soon as the server is up, so the first visitor does not wait.
  let townJson: string | null = null;
  const buildTown = (): string => {
    if (townJson) return townJson;
    const words: TownWord[] = [];
    for (const [kind, list] of Object.entries(deps.vocab.byType()) as Array<[TownWord['kind'], string[]]>) for (const word of list) words.push({ word, kind, hm: deps.vocab.entry(word).heightM });
    words.push(...extraWords(new Set(words.map((w) => w.word))));
    const sprite = (word: string, kind: TownWord['kind']) => {
      const hit = deps.vocab.resolveWord(word, kind);
      return hit ? deps.vocab.entry(hit).sprite : null;
    };
    const decal = (word: string) => {
      const hit = deps.vocab.resolveWord(word);
      return hit ? deps.vocab.entry(hit).sprite : null;
    };
    townJson = JSON.stringify({ world: townWorld(words, TOWN_TAGS as Record<string, Tag>, sprite, decal, 0) });
    return townJson;
  };
  if (deps.prebuildTown)
    setTimeout(() => {
      // a failure here must not take the server down: the town route reports it instead
      try {
        buildTown();
      } catch (err) {
        console.error('[town] build failed', err);
      }
    }, 50).unref?.();
  for (const path of ['/api/town', '/api/atlas']) {
    app.get(path, (c) => {
      c.header('Content-Type', 'application/json');
      c.header('Cache-Control', 'no-cache');
      return c.body(buildTown());
    });
  }

  // Command budget: per-IP and per-world rate limits, then the global daily cap.
  app.use('/api/worlds/:slug/command', async (c, next) => {
    if (!perIp.take(clientIp(c))) return c.json({ error: 'Slow down a little: ten commands a minute per player.' }, 429);
    if (!perSlug.take(c.req.param('slug'))) return c.json({ error: 'This world is busy: thirty commands a minute at most.' }, 429);
    if (deps.db.usage(today()) >= deps.dailyCap) return c.json({ error: 'The daily command budget is used up. Try again tomorrow.' }, 429);
    deps.db.bumpUsage(today());
    await next();
  });

  app.route('/api/worlds', worldsRoutes(deps.db, deps.vocab, models));
  app.route('/api/models', modelsRoutes(models));
  // votes, retirement, regeneration and A/B (§4.5, 1f)
  app.route('/api', votesRoutes({ auth: deps.auth, votes: new VoteService(deps.db, ladder, models, process.env.VITEST ? undefined : (m) => console.log(m)) }));
  app.use('/api/offers', requireAuth(deps.auth));
  app.use('/api/offers/*', requireAuth(deps.auth));
  app.route('/api/offers', offersRoutes(filler));
  // the owner's routes (bulk fill, the pairing run) use the owner cookie (§4.5)
  setOwnerCheck((c) => isOwner(c, deps.auth));
  app.route('/api/admin/fill', fillRoutes(filler));
  // the owner's cost meter: today, the last 7 days, by kind and the top worlds (llm/meter.ts)
  app.use('/api/admin/costs', requireAuth(deps.auth));
  app.get('/api/admin/costs', (c) => (isOwner(c, deps.auth) ? c.json(meter.summary()) : c.json({ error: 'owner only' }, 403)));
  // the pairing harness (§8.4 1f): owner only
  app.use('/api/admin/pairing', requireAuth(deps.auth));
  app.route('/api/admin/pairing', pairingRoutes({ isOwner: (c) => isOwner(c, deps.auth), provider, model: deps.provider.name, resolve: ladderResolver(ladder), log: process.env.VITEST ? undefined : (m) => console.log(m) }));
  // talking to characters: a turn spends from the command budget (it is a command), suggestions from their own
  app.route(
    '/api/worlds',
    talkRoutes({
      vocab: deps.vocab,
      provider,
      structures,
      models,
      ladder,
      budget: (c, mode) => {
        if (mode === 'say') {
          if (!perIp.take(clientIp(c))) return 'Slow down a little: ten commands a minute per player.';
          if (!perSlug.take(c.req.param('slug') ?? '')) return 'This world is busy: thirty commands a minute at most.';
          if (deps.db.usage(today()) >= deps.dailyCap) return 'The daily command budget is used up. Try again tomorrow.';
          deps.db.bumpUsage(today());
          return null;
        }
        if (!talkPerIp.take(clientIp(c))) return 'too many suggestions a minute';
        if (deps.db.usage(`talk:${today()}`) >= talkCap) return 'the daily suggestion budget is used up';
        deps.db.bumpUsage(`talk:${today()}`);
        return null;
      },
      onTalk: (info) => {
        const tokensIn = info.usage?.tokensIn ?? 0;
        const tokensOut = info.usage?.tokensOut ?? 0;
        const text = info.mode === 'say' ? `[talk] ${info.word}: ${info.line ?? ''}` : `[suggest] ${info.word}`;
        deps.db.logCommand({ slug: info.slug, text, steps: info.steps, ms: info.ms, model: info.model, errors: info.errors, tokensIn, tokensOut, costUsd: costUsd(info.model, tokensIn, tokensOut) });
        if (!process.env.VITEST) console.log(`[talk] ${info.slug} ${text}${info.source ? ` (${info.source})` : ''} -> ${info.steps} steps in ${info.ms}ms (${info.model}, ${tokensIn}+${tokensOut} tokens)${info.errors.length ? ` (${info.errors.join('; ').slice(0, 200)})` : ''}`);
      },
    }),
  );
  app.route(
    '/api/worlds',
    commandRoutes({
      vocab: deps.vocab,
      provider,
      structures,
      models,
      ladder,
      router,
      repair: deps.repair ?? false,
      ...(deps.llmBudget ? { budget: deps.llmBudget } : {}),
      onCommand: (info) => {
        const tokensIn = info.usage?.tokensIn ?? 0;
        const tokensOut = info.usage?.tokensOut ?? 0;
        // the command's cost is every call it made: its stream, and rung-4 writes and repairs (llm/meter.ts)
        deps.db.logCommand({ slug: info.slug, text: info.command, steps: info.steps, ms: info.ms, model: info.model, errors: info.errors, tokensIn, tokensOut, costUsd: info.llm?.costUsd ?? costUsd(info.model, tokensIn, tokensOut) });
        const rungs = info.calls?.length ? ` [${info.calls.map((x) => `${x.verb}: ${x.ok ? `rung ${x.rung}` : 'failed'} ${x.ms}ms`).join(', ')}]` : '';
        console.log(`[cmd] ${info.slug} "${info.command}" -> ${info.steps} steps in ${info.ms}ms (first ${Math.round(info.firstStepMs ?? -1)}ms, ${info.model}, ${tokensIn}+${tokensOut} tokens)${rungs}${info.errors.length ? ` (${info.errors.length} skipped: ${info.errors.join('; ').slice(0, 200)})` : ''}`);
        if (process.env.LLM_DEBUG === '1') console.log(`[raw] ${info.raw.slice(0, 3000)}`);
      },
    }),
  );

  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));
  mountStatic(app);
  return app;
}
