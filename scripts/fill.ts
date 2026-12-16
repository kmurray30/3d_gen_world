/**
 * Offer coverage and the bulk fill, locally (design §8.4 1f; src/server/gen/fill.ts): every set word's offers to a
 * man (and a dog, for a quadruped's verbs), the program each plays and whether it is validated on that cast; with
 * `--fill`, rung-4 jobs for the failing ones on the MOCK provider. Real fills run on the server, through
 * POST /api/admin/fill: this script never calls a real provider.
 *
 *   npx tsx scripts/fill.ts                         coverage of the whole set, in memory
 *   npx tsx scripts/fill.ts --words toaster,horse   some words
 *   npx tsx scripts/fill.ts --fill --max-jobs 20    and fill the failing offers with the mock
 *   npx tsx scripts/fill.ts --db data/fill.db       keep the validations and programs in a file (resumable)
 *   npx tsx scripts/fill.ts --json                  rows and totals as JSON
 */
import '../src/shared/figure/catalog/index';
import { Db } from '../src/server/db';
import { MockProvider } from '../src/server/llm/provider';
import { Ladder } from '../src/server/gen/ladder';
import { Filler, type OfferRow } from '../src/server/gen/fill';
import { SET_WORDS } from '../src/server/gen/subjects';
import { LIBRARY } from '../src/shared/program/library';
import { CONTRACT, programHash } from '../src/shared/program/schema';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

process.env.ANCHORS_STRICT ??= '1';
const db = new Db(value('db') ?? ':memory:');
db.syncPrograms(
  CONTRACT,
  LIBRARY.map((p) => ({ hash: programHash(p), verb: p.verb, cls: p.class, body: p })),
);
const ladder = new Ladder({ db, provider: new MockProvider(0) });
const filler = new Filler({ db, ladder });
const words = value('words')?.split(',').map((w) => w.trim()) ?? [...SET_WORDS];
const unknown = words.filter((w) => !SET_WORDS.includes(w));
if (unknown.length) {
  console.error(`not set words (code-drawn, in the lock file): ${unknown.join(', ')}`);
  process.exit(1);
}

const t0 = performance.now();
let rows: OfferRow[] = filler.coverage(words);
const covMs = performance.now() - t0;
let fill: Awaited<ReturnType<Filler['run']>> | null = null;
if (flag('fill')) {
  fill = await filler.run({ words, maxJobs: Number(value('max-jobs') ?? 50), maxUsd: Number(value('max-usd') ?? 1), retryFailed: flag('retry') });
  rows = filler.coverage(words);
}
const totals = Filler.totals(rows);

if (flag('json')) {
  console.log(JSON.stringify({ totals, fill, rows: rows.map(({ body: _b, ...r }) => r) }, null, 1));
} else {
  const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '~' : s.padEnd(n));
  console.log(`${pad('word', 22)} ${pad('actor', 5)} ${pad('verb', 10)} ${pad('cast', 44)} rung  ok   problem`);
  for (const r of rows) {
    const verb = r.click !== undefined ? `click#${r.click}` : r.verb;
    console.log(`${pad(r.word, 22)} ${pad(r.actor, 5)} ${pad(verb, 10)} ${pad(r.subject, 44)} ${pad(String(r.rung ?? '-'), 5)} ${r.validated ? 'yes ' : 'NO  '} ${r.problems?.[0]?.slice(0, 120) ?? ''}`);
  }
  const byVerb = new Map<string, number>();
  for (const f of totals.failing) byVerb.set(f.verb.replace(/#\d+$/, ''), (byVerb.get(f.verb.replace(/#\d+$/, '')) ?? 0) + 1);
  console.log(`\n${totals.words} words, ${totals.offers} offers, ${totals.withProgram} with a program, ${totals.validated} validated, ${totals.failing.length} failing (coverage in ${(covMs / 1000).toFixed(1)} s)`);
  console.log(`failing by verb: ${[...byVerb].sort((a, b) => b[1] - a[1]).map(([v, n]) => `${v} ${n}`).join(', ') || 'none'}`);
  if (fill) console.log(`fill (mock): ${fill.queued} queued, ${fill.done} filled, ${fill.failed} failed, ${fill.skipped} skipped, $${fill.usd.toFixed(4)}${fill.errors.length ? `\n  ${fill.errors.slice(0, 10).join('\n  ')}` : ''}`);
}
db.close();
