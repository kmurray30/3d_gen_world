/**
 * The props batch on the MVP set (design §2.2 step 2): fifty words a request with their size, part kinds and
 * anchor names; two passes (the second in reverse order), compared field by field; a third, tie-break pass on the
 * words they disagree on, shown both answers. Each word's `conf` is the share of fields (flags one by one) the
 * two passes agreed on. Writes src/shared/props/props.gen.json, one word a line.
 *
 * With --kinds it asks the kinds questions instead (kinds-prompt.ts: opening candidates, named parts with no kind),
 * the same way, and writes the answers for review next to the raw responses; reviewed answers go into
 * src/shared/figure/kinds.overrides.json by hand.
 *
 * Raw responses and the run log go to data/props-batch/<run>/ (git-ignored), never into the repo. Any
 * OpenAI-compatible endpoint: LLM_BASE_URL and LLM_MODEL as for the server (src/server/env.ts), the key in
 * LLM_API_KEY (else XAI_API_KEY); LLM_TEMPERATURE when the model takes one.
 *
 *   npx tsx scripts/gen-props.ts [--kinds] [--only word,word] [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';
import OpenAI from 'openai';
import '../src/shared/figure/catalog/index';
import { env } from '../src/server/env';
import { compareProps, parseProps, propsItem, propsSystem, propsTieBreakUser, propsUser, type LlmProps, type PropsItem } from '../src/server/llm/props-prompt';
import { kindQuestions, kindsSystem, kindsTieBreakUser, kindsUser, parseKinds, type KindQuestion } from '../src/server/llm/kinds-prompt';
import { getFigure } from '../src/shared/figure/items';
import { PropsSchema, type Props } from '../src/shared/props/schema';
import { ruleFacts } from '../src/shared/props/infer';

const args = process.argv.slice(2);
const kindsMode = args.includes('--kinds');
const dry = args.includes('--dry');
const onlyArg = args[args.indexOf('--only') + 1];
const only = args.includes('--only') && onlyArg ? new Set(onlyArg.split(',').map((w) => w.trim())) : null;
const BATCH = 50;

const SET = (JSON.parse(fs.readFileSync(path.resolve('scripts/mvp-set.json'), 'utf8')) as Array<{ word: string }>).map((e) => e.word);
const words = SET.filter((w) => !only || only.has(w));

const apiKey = process.env.LLM_API_KEY || env.xaiApiKey;
const model = env.llmModel;
const temperature = process.env.LLM_TEMPERATURE ? Number(process.env.LLM_TEMPERATURE) : undefined;
const run = new Date().toISOString().replace(/[:.]/g, '-');
const dir = path.resolve('data/props-batch', `${kindsMode ? 'kinds' : 'props'}-${run}`);
const log: { model: string; baseUrl: string; temperature?: number; calls: Array<{ name: string; ms: number; prompt?: number; completion?: number; ok: boolean; error?: string }> } = {
  model,
  baseUrl: env.llmBaseUrl,
  ...(temperature !== undefined ? { temperature } : {}),
  calls: [],
};

async function ask(client: OpenAI, name: string, system: string, user: string): Promise<string> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const t0 = Date.now();
    try {
      const res = await client.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        response_format: { type: 'json_object' },
        ...(temperature !== undefined ? { temperature } : {}),
      });
      const text = res.choices[0]?.message?.content ?? '';
      log.calls.push({ name, ms: Date.now() - t0, prompt: res.usage?.prompt_tokens, completion: res.usage?.completion_tokens, ok: true });
      fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ request: { system, user }, response: text, usage: res.usage ?? null }, null, 1));
      return text;
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300);
      log.calls.push({ name, ms: Date.now() - t0, ok: false, error: msg });
      console.warn(`${name}: attempt ${attempt} failed: ${msg}`);
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  return '';
}

const chunks = <T>(l: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n));

async function props(client: OpenAI): Promise<void> {
  const items = words.map(propsItem).filter((x): x is PropsItem => !!x);
  const byWord = new Map(items.map((i) => [i.word, i]));
  const system = propsSystem(SET);
  const mended: string[] = [];
  if (dry) {
    console.log(system);
    console.log(propsUser(items.slice(0, 5)));
    return;
  }
  const pass = async (label: string, list: PropsItem[]): Promise<Map<string, LlmProps>> => {
    const got = new Map<string, LlmProps>();
    let k = 0;
    for (const batch of chunks(list, BATCH)) {
      const text = await ask(client, `${label}-${k++}`, system, propsUser(batch));
      const { ok, bad, fixed } = parseProps(text, batch);
      for (const [w, p] of ok) got.set(w, p);
      for (const b of bad) console.warn(`${label}: ${b.word}: ${b.why}`);
      for (const f of fixed) mended.push(`${label}: ${f.word}: dropped ${f.dropped.join(', ')}`);
    }
    return got;
  };
  const p1 = await pass('p1', items);
  const p2 = await pass('p2', [...items].reverse());
  const final = new Map<string, { p: LlmProps; conf: number; how: string }>();
  const disputes: Array<{ item: PropsItem; a: LlmProps; b: LlmProps; diff: string[]; agree: number }> = [];
  let agreeSum = 0;
  let compared = 0;
  for (const it of items) {
    const a = p1.get(it.word);
    const b = p2.get(it.word);
    if (a && b) {
      const { diff, agree } = compareProps(a, b);
      agreeSum += agree;
      compared++;
      if (!diff.length) final.set(it.word, { p: a, conf: 1, how: 'agreed' });
      else disputes.push({ item: it, a, b, diff, agree });
    } else if (a || b) final.set(it.word, { p: (a ?? b)!, conf: 0.5, how: 'one pass' });
  }
  const p3 = new Map<string, LlmProps>();
  let k = 0;
  for (const batch of chunks(disputes, BATCH)) {
    const text = await ask(client, `p3-${k++}`, system, propsTieBreakUser(batch));
    const { ok, bad, fixed } = parseProps(
      text,
      batch.map((d) => d.item),
    );
    for (const [w, p] of ok) p3.set(w, p);
    for (const f of fixed) mended.push(`p3: ${f.word}: dropped ${f.dropped.join(', ')}`);
    for (const b of bad) console.warn(`p3: ${b.word}: ${b.why}`);
  }
  for (const d of disputes) {
    const t = p3.get(d.item.word);
    final.set(d.item.word, { p: t ?? d.a, conf: Math.round(d.agree * 100) / 100, how: t ? 'tie-break' : 'pass 1 (tie-break failed)' });
  }
  // a `becomes` must name a thing the world can draw
  const out: Record<string, Props> = {};
  const dropped: string[] = [];
  for (const it of items) {
    const f = final.get(it.word);
    if (!f) continue;
    const p: LlmProps = { ...f.p };
    if (p.becomes) {
      const b = Object.fromEntries(Object.entries(p.becomes).filter(([k2, v]) => {
        const keep = !!getFigure(String(v));
        if (!keep) dropped.push(`${it.word}: becomes.${k2} "${v}" has no figure`);
        return keep;
      }));
      if (Object.keys(b).length) p.becomes = b;
      else delete p.becomes;
    }
    const fig = getFigure(it.word)!;
    const entry = PropsSchema.parse({ ...p, size: ruleFacts(fig).props.size, conf: f.conf });
    out[it.word] = entry;
  }
  const file = path.resolve('src/shared/props/props.gen.json');
  const prev = only && fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Props>) : {};
  const merged = { ...prev, ...out };
  const order = SET.filter((w) => merged[w]);
  fs.writeFileSync(file, `{\n${order.map((w) => `  ${JSON.stringify(w)}: ${JSON.stringify(merged[w])}`).join(',\n')}\n}\n`);
  const agreedWords = [...final.values()].filter((f) => f.how === 'agreed').length;
  const summary = {
    words: items.length,
    answered: final.size,
    agreedWords,
    disputes: disputes.length,
    meanFieldAgreement: compared ? Math.round((agreeSum / compared) * 1000) / 1000 : null,
    dropped,
    mended,
    disputesDetail: disputes.map((d) => ({ word: d.item.word, diff: d.diff, final: final.get(d.item.word)!.how })),
  };
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  console.log(`props: ${items.length} words, ${final.size} answered, ${agreedWords} agreed in both passes, ${disputes.length} to the tie-break; mean field agreement ${summary.meanFieldAgreement}`);
  for (const d of dropped) console.log(`  dropped ${d}`);
  console.log(`  ${mended.length} answers mended (values outside the schema dropped; see summary.json)`);
  console.log(`wrote ${path.relative(process.cwd(), file)} (${fs.statSync(file).size} bytes)`);
}

async function kinds(client: OpenAI): Promise<void> {
  const qs = words.flatMap(kindQuestions);
  const system = kindsSystem();
  if (dry) {
    console.log(system);
    console.log(kindsUser(qs));
    return;
  }
  const byId = new Map(qs.map((q) => [q.id, q]));
  const pass = async (label: string, list: KindQuestion[]) => parseKinds(await ask(client, label, system, kindsUser(list)), list);
  const a = await pass('k1', qs);
  const b = await pass('k2', [...qs].reverse());
  const disputes = qs.filter((q) => a.get(q.id) !== b.get(q.id) && a.has(q.id) && b.has(q.id));
  const c = disputes.length ? parseKinds(await ask(client, 'k3', system, kindsTieBreakUser(disputes.map((q) => ({ q, a: a.get(q.id)!, b: b.get(q.id)! })))), disputes) : new Map<string, string>();
  const answers: Array<{ id: string; q: string; about: string; answer: string | null; conf: number; how: string }> = [];
  for (const q of qs) {
    const x = a.get(q.id);
    const y = b.get(q.id);
    const agreed = x !== undefined && x === y;
    const answer = agreed ? x! : (c.get(q.id) ?? x ?? y ?? null);
    answers.push({ id: q.id, q: q.q, about: byId.get(q.id)!.about, answer, conf: agreed ? 1 : 0.5, how: agreed ? 'agreed' : c.has(q.id) ? 'tie-break' : 'one pass' });
  }
  fs.writeFileSync(path.join(dir, 'kinds-answers.json'), JSON.stringify(answers, null, 1));
  const agreed = answers.filter((x) => x.how === 'agreed').length;
  console.log(`kinds: ${qs.length} questions, ${agreed} agreed in both passes, ${disputes.length} to the tie-break`);
  for (const x of answers) if (x.answer && x.answer !== 'no' && x.answer !== 'none') console.log(`  ${x.id} [${x.q}] -> ${x.answer} (${x.how})`);
  console.log(`answers for review: ${path.relative(process.cwd(), path.join(dir, 'kinds-answers.json'))}`);
}

async function main(): Promise<void> {
  if (!dry && !apiKey) throw new Error('no key: set LLM_API_KEY or XAI_API_KEY');
  fs.mkdirSync(dir, { recursive: true });
  const client = new OpenAI({ apiKey: apiKey || 'none', baseURL: env.llmBaseUrl });
  const t0 = Date.now();
  try {
    await (kindsMode ? kinds(client) : props(client));
  } finally {
    const prompt = log.calls.reduce((s, c) => s + (c.prompt ?? 0), 0);
    const completion = log.calls.reduce((s, c) => s + (c.completion ?? 0), 0);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ...log, prompt, completion, ms: Date.now() - t0 }, null, 1));
    if (!dry) console.log(`${log.calls.length} calls, ${prompt} prompt and ${completion} completion tokens, ${((Date.now() - t0) / 1000).toFixed(1)} s; log in ${path.relative(process.cwd(), dir)}`);
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
