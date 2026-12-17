import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { Db } from './db';
import { env } from './env';
import { MockProvider, OpenAICompatProvider, type LlmProvider } from './llm/provider';
import { makeClassifier, makeJev } from './llm/classify';
import { makeEmbedder } from './gen/embed';
import { Vocab } from './vocab';

const vocab = Vocab.load(path.join(env.assetsDir, 'manifest.json'));
const db = new Db(env.dbPath);

let provider: LlmProvider;
if (env.mockLlm || !env.xaiApiKey) {
  provider = new MockProvider();
  console.log(env.mockLlm ? '[llm] MOCK_LLM=1: playing canned scripts' : '[llm] no XAI_API_KEY: playing canned scripts');
} else {
  provider = new OpenAICompatProvider(env.llmModel, env.xaiApiKey, env.llmBaseUrl);
  console.log(`[llm] ${env.llmModel} via ${env.llmBaseUrl}`);
}
if (!env.passcode) console.log('[auth] APP_PASSCODE not set: the app is open to anyone who can reach it');
const classifier = makeClassifier({ typesafeApiKey: env.typesafeApiKey, model: env.typesafeModel, url: env.typesafeUrl, log: (m) => console.log(m) });
console.log(env.typesafeApiKey ? `[classify] Jev (${env.typesafeModel}) decides whether novel words are buildings` : '[classify] no TYPESAFE_API_KEY: keyword heuristic decides whether novel words are buildings');

const embedder = makeEmbedder(env.openaiApiKey);
const jev = makeJev({ typesafeApiKey: env.typesafeApiKey, model: env.typesafeModel, url: env.typesafeUrl });
console.log(`[ladder] rung 2 (embeddings) ${embedder ? 'on: text-embedding-3-small, 256 dims' : 'skipped: no OPENAI_API_KEY'}; rung 3 (Jev) ${jev ? 'on' : 'skipped: no TYPESAFE_API_KEY'}`);

const app = createApp({
  vocab,
  provider,
  db,
  version: process.env.npm_package_version ?? '0.1.0',
  auth: { passcode: env.passcode, ownerPasscode: env.ownerPasscode, secret: env.cookieSecret, secure: env.isProd },
  dailyCap: env.dailyCommandCap,
  log: !env.isProd || process.env.LOG_REQUESTS === '1',
  repair: env.repairLlm,
  classifier,
  avatarWord: env.avatarWord,
  prebuildTown: true,
  embedder,
  jev,
});

serve({ fetch: app.fetch, port: env.port, hostname: '0.0.0.0' }, (info) => {
  console.log(`[server] listening on http://0.0.0.0:${info.port} (${env.nodeEnv}); db ${env.dbPath}; ${vocab.counts.withSprite}/${vocab.counts.words} words have sprites`);
});
