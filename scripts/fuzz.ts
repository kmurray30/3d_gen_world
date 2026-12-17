/**
 * The 1,000-command fuzz (design §9, 1g): `npx tsx scripts/fuzz.ts [--commands N] [--seed S]`. Prints each crash
 * and a summary; exits 1 when anything crashed. tests/unit/fuzz.test.ts runs a fast subset of the same harness.
 */
import { runFuzz } from './lib/fuzz';

const arg = (name: string, d: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? Number(process.argv[i + 1]) : d;
};

const res = await runFuzz({ commands: arg('commands', 1000), seed: arg('seed', 1), log: (l) => console.log(l), ...(process.argv.includes('--only') ? { only: arg('only', 0) } : {}) });
for (const c of res.crashes) console.log(`\n[${c.kind}] session ${c.session} (${c.world}): ${c.msg}\n  after: ${c.recent.join('\n         ')}`);
console.log(`\n${res.commands} commands in ${res.sessions} sessions (${Math.round(res.simSeconds)} s simulated, ${(res.ms / 1000).toFixed(1)} s real): ${res.crashes.length} crashes`);
console.log(`kinds: ${JSON.stringify(res.kinds)}`);
console.log(`save/load round trips: ${res.saves}; log replays compared: ${res.replays}`);
console.log(`warnings: ${JSON.stringify(Object.fromEntries(Object.entries(res.warns).sort((a, b) => b[1] - a[1])))}`);
process.exit(res.crashes.length ? 1 : 0);
