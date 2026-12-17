import path from 'node:path';

/** All server configuration comes from the environment; defaults suit local development. */
export const env = {
  port: Number(process.env.PORT ?? 8787),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  dbPath: process.env.DB_PATH ?? path.resolve('data/world.db'),
  passcode: process.env.APP_PASSCODE ?? '',
  /** The owner's own passcode (§4.5): its cookie makes votes a veto and allows regeneration. Empty = no owner. */
  ownerPasscode: process.env.OWNER_PASSCODE ?? '',
  cookieSecret: process.env.COOKIE_SECRET ?? 'dev-insecure-cookie-secret-change-me',
  xaiApiKey: process.env.XAI_API_KEY ?? '',
  llmModel: process.env.LLM_MODEL ?? 'grok-4-1-fast-non-reasoning',
  llmBaseUrl: process.env.LLM_BASE_URL ?? 'https://api.x.ai/v1',
  mockLlm: process.env.MOCK_LLM === '1',
  /** Model repair of a chain that failed part way (design "As built (chains, preconditions and agendas)"): the
   *  client asks for a few steps of what the actor does instead. Off unless REPAIR_LLM=1. */
  repairLlm: process.env.REPAIR_LLM === '1',
  /** Rung 2 of the program ladder: OpenAI embeddings (text-embedding-3-small, 256 dims). Empty = the rung is skipped. */
  openaiApiKey: process.env.OPENAI_API_KEY ?? '',
  /** TypeSafe Jev: decides whether a novel word is a building. Empty = keyword heuristic. */
  typesafeApiKey: process.env.TYPESAFE_API_KEY ?? '',
  typesafeModel: process.env.TYPESAFE_MODEL ?? 'jev-latest',
  typesafeUrl: process.env.TYPESAFE_URL ?? 'https://api.typesafe.ai/v1/systemone',
  avatarWord: process.env.AVATAR_WORD ?? 'boy',
  dailyCommandCap: Number(process.env.DAILY_COMMAND_CAP ?? 500),
  clientDir: path.resolve('dist/client'),
  assetsDir: path.resolve('assets'),
  get isProd() {
    return this.nodeEnv === 'production';
  },
};
