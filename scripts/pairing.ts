/**
 * The pairing harness (design §8.4, 1f): N random (actor, verb, target) triples from the MVP set, played in the
 * lab and judged (src/server/gen/pairing.ts). Prints the report as text; 1f passes at 372 of 400 sensible.
 *
 *   npx tsx scripts/pairing.ts [--n 400] [--seed 1] [--batch 20] [--db data/world.db] [--out report.md] [--json file]
 *       Locally, on the mock provider (its judge calls every pairing sensible but obvious absurd ones), with the
 *       ladder's rungs 0 and 1 over the given database (default an empty one in memory: the library alone).
 *   npx tsx scripts/pairing.ts --remote https://<host> [--n 400] [--seed 1] [--out report.md]
 *       On the server, with its real provider and judge: POST /api/admin/pairing, then waits for the report. The
 *       owner's cookies come from the environment variable PW_COOKIE (the browser's Cookie header for the site,
 *       with the owner cookie); they are never printed.
 */
import fs from 'node:fs';
import '../src/shared/figure/catalog/index';
import { Db } from '../src/server/db';
import { MockProvider } from '../src/server/llm/provider';
import { Ladder } from '../src/server/gen/ladder';
import { brief, DEFAULT_BATCH, DEFAULT_N, DEFAULT_SEED, ladderResolver, pairingSummary, runPairing, type PairingReport } from '../src/server/gen/pairing';
import { LIBRARY } from '../src/shared/program/library';
import { CONTRACT, programHash } from '../src/shared/program/schema';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const num = (name: string, d: number) => {
  const v = arg(name);
  return v === undefined ? d : Number(v);
};

const n = num('n', DEFAULT_N);
const seed = num('seed', DEFAULT_SEED);
const batch = num('batch', DEFAULT_BATCH);
const remote = arg('remote');
const out = arg('out');
const jsonOut = arg('json');

async function local(): Promise<{ report: Omit<PairingReport, 'cases'>; cases?: PairingReport['cases'] }> {
  const db = new Db(arg('db') ?? ':memory:');
  db.syncPrograms(
    CONTRACT,
    LIBRARY.map((p) => ({ hash: programHash(p), verb: p.verb, cls: p.class, body: p })),
  );
  const provider = new MockProvider(0);
  const ladder = new Ladder({ db, provider });
  const r = await runPairing({ n, seed, batch, provider, resolve: ladderResolver(ladder), log: (m) => console.error(m) });
  db.close();
  return { report: brief(r), cases: r.cases };
}

async function viaServer(base: string): Promise<{ report: Omit<PairingReport, 'cases'>; cases?: PairingReport['cases'] }> {
  const cookie = process.env.PW_COOKIE ?? '';
  if (!cookie) throw new Error('set PW_COOKIE to the Cookie header of a browser signed in as the owner');
  const url = `${base.replace(/\/+$/, '')}/api/admin/pairing`;
  const headers = { 'content-type': 'application/json', cookie };
  const start = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ n, seed, batch, wait: false }) });
  if (start.status !== 202) throw new Error(`the server said ${start.status}: ${((await start.json().catch(() => ({}))) as { error?: string }).error ?? ''}`);
  console.error(`[pairing] running on ${new URL(base).host}...`);
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const res = await fetch(`${url}?cases=1`, { headers });
    if (!res.ok) throw new Error(`the server said ${res.status}`);
    const j = (await res.json()) as { running: boolean; last: Omit<PairingReport, 'cases'> | null; error: string | null; cases?: PairingReport['cases'] };
    if (j.running) continue;
    if (j.error) throw new Error(`the run failed: ${j.error}`);
    if (!j.last) throw new Error('the server has no report');
    return { report: j.last, cases: j.cases };
  }
}

const { report, cases } = remote ? await viaServer(remote) : await local();
const text = pairingSummary(report);
console.log(text);
if (out) fs.writeFileSync(out, `${text}\n`);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ ...report, cases }, null, 1));
process.exitCode = report.pass ? 0 : 1;
