/**
 * Writes the animation audit (scripts/lib/animated.ts): `npx tsx scripts/animated-audit.ts <out.md> [title]`.
 */
import { writeFileSync } from 'node:fs';
import { auditButtons, auditClicks, auditOffers, report } from './lib/animated';

const out = process.argv[2] ?? 'animated-audit.md';
const t0 = performance.now();
const rows = [...auditButtons(), ...auditClicks(), ...auditOffers()];
writeFileSync(out, report(process.argv[3] ?? 'Animation audit', rows));
console.log(`${rows.length} rows in ${((performance.now() - t0) / 1000).toFixed(1)} s -> ${out}`);
