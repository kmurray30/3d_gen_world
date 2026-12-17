/**
 * The chain sentences (tests/unit/chains-cases.ts) through the real command model, then judged (design "As built
 * (chains, preconditions and agendas)"; modelled on the pairing harness, src/server/gen/pairing.ts).
 *
 *   npx tsx scripts/chains-live.ts                 offline: plays each case's own goal-style program, prints traces
 *   XAI_API_KEY=... npx tsx scripts/chains-live.ts --live [--n 50] [--batch 10] [--out report.md]
 *       each sentence's world is set up in the lab, the model writes the steps (the server's system and user
 *       prompts, the world line from the engine, the server's validator), the engine plays them with the case's
 *       later commands, and a judge model says, from a trace of what happened, whether the sentence was carried
 *       out (implied steps done, failures said, timing kept). Prints the pass count and each failure.
 *
 * Only the main sentence goes to the model: a case's later commands (an interruption, the sky changing) are played
 * as the case writes them. Never run by the tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Engine } from '../src/shared/engine/index';
import { compactWorld } from '../src/client/net/api';
import { OpenAICompatProvider, type LlmProvider } from '../src/server/llm/provider';
import { buildSystemPrompt, buildUserPrompt } from '../src/server/llm/prompt';
import { StepStreamParser } from '../src/server/llm/stream-parser';
import { CommandValidator } from '../src/server/llm/validate';
import { readVerdicts } from '../src/server/llm/judge-prompt';
import { Vocab } from '../src/server/vocab';
import { env } from '../src/server/env';
import { StructureResolver } from '../src/server/structures';
import { HeuristicClassifier } from '../src/server/llm/classify';
import { CASES, perform, prepare, type Case, type Log } from '../tests/unit/chains-cases';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** What happened, in a few lines a judge can read: who said what, what failed, where things ended up. */
function trace(e: Engine, log: Log): string[] {
  const out: string[] = [];
  for (const s of log.says.slice(0, 10)) out.push(`${s.t.toFixed(1)}s ${s.id ?? 'narrator'} says "${s.text}"`);
  for (const f of log.fails) out.push(`${f.t.toFixed(1)}s ${f.actor} could not ${f.verb}: ${f.reason}`);
  for (const a of log.anims.slice(0, 6)) out.push(`${a.t.toFixed(1)}s ${a.id} ${a.name}`);
  for (const x of e.world.list()) {
    if (x.parent) out.push(`end: ${x.id} is on/in ${x.parent} at ${x.anchor ?? 'its top'}`);
    else out.push(`end: ${x.id} stands at ${x.pos.map((v) => v.toFixed(1)).join(', ')}`);
  }
  for (const g of e.world.agenda) out.push(`goal ${g.id} of ${g.who}: ${g.state}, ran ${g.runs} times`);
  for (const w of log.warns.slice(0, 4)) out.push(`engine: ${w.slice(0, 120)}`);
  return out.slice(0, 30);
}

const JUDGE_SYSTEM = [
  'You judge Paper World, a cartoon world of paper-cutout people, animals and things, where a player types sentences and the game acts them out.',
  'Each item is a typed sentence and a trace of what the game did (what was said, what failed and why, where things ended up, the goals actors kept).',
  'Say whether the sentence was carried out sensibly: the actions happened in order with the steps they imply (picking something up before swinging it, getting off a horse before picking something up, freeing a hand),',
  'an impossible part (too heavy, not there) was refused with a fitting line while the rest went on, and timing words (then, after, at noon, every, until, when) were kept.',
  'Answer with JSON only: {"verdicts":[{"id":<item id>,"sensible":true|false,"why":"<at most 12 words>"}]}.',
].join('\n');

async function live(cases: Case[]): Promise<void> {
  const key = process.env.XAI_API_KEY;
  if (!key) throw new Error('XAI_API_KEY missing (the live run needs the model)');
  const vocab = Vocab.load(path.resolve('assets/manifest.json'));
  const structures = new StructureResolver(vocab, new HeuristicClassifier());
  const provider: LlmProvider = new OpenAICompatProvider(env.llmModel, key, env.llmBaseUrl);
  const system = buildSystemPrompt(vocab);
  const batch = Number(arg('batch') ?? 10);
  const items: Array<{ id: number; text: string; trace: string[] }> = [];
  for (const [i, c] of cases.entries()) {
    const e = prepare(c);
    const context = compactWorld(e, undefined, 40);
    const validator = new CommandValidator(vocab, context, structures, c.text);
    const parser = new StepStreamParser();
    const steps: Array<{ step: unknown; res?: unknown }> = [];
    try {
      for await (const chunk of provider.stream({ system, user: buildUserPrompt(c.text, context), command: c.text, context, signal: new AbortController().signal })) {
        for (const text of parser.push(chunk)) {
          const v = await validator.handle(JSON.parse(text));
          if (v.step) steps.push({ step: v.step, ...(v.res ? { res: v.res } : {}) });
        }
      }
    } catch (err) {
      console.log(`#${i + 1} ${c.text}: the model failed: ${(err as Error).message}`);
    }
    const log = perform(e, c, steps);
    items.push({ id: i + 1, text: c.text, trace: [`steps: ${JSON.stringify(steps.map((s) => s.step)).slice(0, 1200)}`, ...trace(e, log)] });
    console.log(`#${i + 1} ${c.text}: ${steps.length} steps`);
  }
  if (!provider.complete) throw new Error('the provider cannot judge');
  const verdicts = new Map<number, { sensible: boolean; why: string }>();
  for (let i = 0; i < items.length; i += batch) {
    const part = items.slice(i, i + batch);
    const user = `Judge these ${part.length} sentences.\n\n${part.map((it) => `${it.id}. "${it.text}"\n${it.trace.map((t) => `    - ${t}`).join('\n')}`).join('\n\n')}`;
    const res = await provider.complete({ system: JUDGE_SYSTEM, messages: [{ role: 'user', content: user }], maxTokens: 2000, temperature: 0, signal: new AbortController().signal, meta: { job: 'judge', items: [], attempt: 0 } });
    for (const [id, v] of readVerdicts(res.text)) verdicts.set(id, v);
  }
  const passed = items.filter((it) => verdicts.get(it.id)?.sensible).length;
  const lines = [`# Chain sentences through the model`, '', `${passed} of ${items.length} judged sensible.`, ''];
  for (const it of items) {
    const v = verdicts.get(it.id);
    lines.push(`- ${v?.sensible ? 'ok' : 'NO'} #${it.id} ${it.text}${v ? ` (${v.why})` : ' (no verdict)'}`);
  }
  const report = lines.join('\n');
  console.log(`\n${report}`);
  const out = arg('out');
  if (out) fs.writeFileSync(out, report + '\n');
}

function offline(cases: Case[]): void {
  for (const [i, c] of cases.entries()) {
    const e = prepare(c);
    const log = perform(e, c, c.steps.map((step) => ({ step })));
    console.log(`#${i + 1} ${c.text}\n${trace(e, log).map((t) => `    ${t}`).join('\n')}\n`);
  }
}

const cases = CASES.slice(0, Number(arg('n') ?? CASES.length));
if (process.argv.includes('--live')) await live(cases);
else offline(cases);
