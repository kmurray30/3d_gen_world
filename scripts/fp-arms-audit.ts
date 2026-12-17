/**
 * The first-person arms report: every act the recorder plays (scripts/lib/fp-arms.ts), measured as the client draws
 * the arms, with every crazy thing counted. `npx tsx scripts/fp-arms-audit.ts out.md [probes...]` (default probes:
 * a sword, a cup, a phone, a bucket and a candle). AVATAR=boy plays it as another avatar (default: the man).
 */
import fs from 'node:fs';
import { recordActs, reportMd, viewmodelArms } from './lib/fp-arms';

const out = process.argv[2] ?? 'fp-arms.md';
const probes = process.argv.length > 3 ? process.argv.slice(3) : ['sword', 'cup', 'smart phone', 'bucket', 'candle'];
const t0 = Date.now();
const rows = recordActs(() => viewmodelArms(), { probes, avatar: process.env.AVATAR });
fs.writeFileSync(out, reportMd('First-person arms (engine/viewmodel.ts)', rows));
console.log(`${rows.length} acts in ${((Date.now() - t0) / 1000).toFixed(0)} s -> ${out}`);
