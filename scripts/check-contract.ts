/**
 * The contract test (design §9): builds the MVP set and its eight structures (appendix A), diffs their anchors
 * against src/shared/figure/anchors.lock.json, checks class contracts and clip coverage per rig, then binds and
 * simulates every program fixture with its postconditions (§4.4) on the stock figures and five variants
 * (re-proportioned, mirrored, renamed, scale 0.25, scale 3). A fixture no case covers (a verb the library gains)
 * gets the generic case: it binds to set things, ends, and warns nothing §4.4 forbids.
 *
 * The cases live in scripts/lib/contract.ts; tests/unit/contract.test.ts runs the program matrix and the clip
 * coverage under vitest, and `npm test` already diffs the lock (check-anchors).
 *
 * Usage: npx tsx scripts/check-contract.ts [--quiet]
 */
import { lockDiff, lockSet } from './lib/set-anchors';
import { CASES, CONTRACT_VARIANTS, genericCase, runCase, setClipCoverage, uncovered, type ContractCase } from './lib/contract';

process.env.ANCHORS_STRICT = '1';
const quiet = process.argv.includes('--quiet');
const t0 = performance.now();
const problems: string[] = [];
const todos: string[] = [];

// anchors: the lock and the class contracts (the set's figures and its structures)
const lock = lockSet();
problems.push(...lock.errors.map((e) => `contract: ${e}`));
problems.push(...lockDiff(lock).map((d) => `lock: ${d}`));
const tLock = performance.now();

// clip coverage per rig
problems.push(...setClipCoverage().map((m) => `clips: ${m}`));
const tClips = performance.now();

// every program on every variant
const cases: ContractCase[] = [...CASES];
for (const [name, prog] of uncovered()) {
  const c = genericCase(name, prog);
  if ('unbound' in c) problems.push(`${name}: ${c.unbound}`);
  else cases.push(c);
}
let runs = 0;
for (const c of cases) {
  for (const v of CONTRACT_VARIANTS) {
    const r = runCase(c, v);
    runs++;
    const todo = c.todo?.[v];
    if (todo) {
      todos.push(`[${v}] ${c.name}: ${todo}${r.failures.length ? '' : ' (passes now: drop the todo)'}`);
      continue;
    }
    for (const f of r.failures) problems.push(`[${v}] ${c.name}: ${f}`);
    if (!quiet) console.log(`${r.failures.length ? 'FAIL' : 'ok  '} [${v}] ${c.name} (${r.ms.toFixed(0)} ms)`);
  }
}
const tEnd = performance.now();

console.log(
  `contract: ${Object.keys(lock.figures).length} figures and ${Object.keys(lock.structures).length} structures locked (${((tLock - t0) / 1000).toFixed(1)} s), clip coverage (${((tClips - tLock) / 1000).toFixed(1)} s), ` +
    `${cases.length} cases x ${CONTRACT_VARIANTS.length} variants = ${runs} runs (${((tEnd - tClips) / 1000).toFixed(1)} s)`,
);
for (const t of todos) console.log(`todo ${t}`);
if (problems.length) {
  for (const p of problems) console.error(`FAIL ${p}`);
  console.error(`${problems.length} contract failure(s)`);
  process.exit(1);
}
console.log('contract test passed');
