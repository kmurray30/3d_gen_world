/**
 * The pairing judge's prompt (design §8.4 1f, gen/pairing.ts): a batch of (actor, verb, target) triples, each with
 * a short trace of what happened when it played in the lab, and one question per triple: does this pairing and its
 * outcome make sense in a playful toy world? The answer is JSON, one verdict per triple, by id.
 */
import type { JudgeItem } from './provider';

export function judgeSystem(): string {
  return [
    'You judge animations in Paper World, a playful 3D toy world of paper-cutout people, animals and things.',
    'Each item is a pairing: an actor, a verb and a target, as a game would offer it (a button, or a character deciding what to do),',
    'with a short trace of what happened when it played (what moved, what states changed, what was said).',
    'Say whether each pairing is sensible: the actor could plausibly do this verb to this target in a light-hearted cartoon world,',
    'AND the trace shows an outcome that fits the verb (a sit ends seated, an open opens something, an eat removes or bites the food).',
    'Walk and run mean going over to the target: anything that gets about may walk or run to anything, however big or small the target (a butterfly flutters over, a baby toddles over, a horse trots up to a man or over to a cup, a man runs over to a goldfish); arriving beside the target is the whole outcome, nothing need happen to it.',
    'When the target does the verb by itself and the actor only sets it off (a tap, a nudge, a call), judge whether the target doing it makes sense and whether that actor could plausibly set it off.',
    'Be generous about cartoon physics and size (a dog may sit on a sofa, a boy may pick up a cat, a giant may push a hat), strict about absurd pairings',
    '(a goldfish opening a door, a baby picking up a car) and about outcomes that do not match the verb (nothing happened, the wrong thing moved).',
    'Answer with JSON only: {"verdicts":[{"id":<item id>,"sensible":true|false,"why":"<at most 12 words>"}]}, one verdict per item, in any order.',
  ].join('\n');
}

export function judgeUser(items: readonly JudgeItem[]): string {
  const lines = items.map((it) => {
    const trace = it.trace.length ? it.trace.map((t) => `    - ${t}`).join('\n') : '    (nothing happened)';
    return `${it.id}. actor: ${it.actor}; verb: ${it.verb.replace(/_/g, ' ')}; target: ${it.target}${it.what ? ` (${it.what})` : ''}\n${trace}`;
  });
  return `Judge these ${items.length} pairings.\n\n${lines.join('\n\n')}`;
}

/** The verdicts in an answer, by id; ids missing or malformed are left out. */
export function readVerdicts(text: string): Map<number, { sensible: boolean; why: string }> {
  const out = new Map<number, { sensible: boolean; why: string }>();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // a model that wraps its JSON in prose: take the outermost object
    const a = text.indexOf('{');
    const b = text.lastIndexOf('}');
    if (a < 0 || b <= a) return out;
    try {
      json = JSON.parse(text.slice(a, b + 1));
    } catch {
      return out;
    }
  }
  const list = (json as { verdicts?: unknown })?.verdicts;
  if (!Array.isArray(list)) return out;
  for (const v of list) {
    const x = v as { id?: unknown; sensible?: unknown; why?: unknown };
    const id = typeof x.id === 'number' ? x.id : typeof x.id === 'string' ? Number(x.id) : NaN;
    if (!Number.isInteger(id) || typeof x.sensible !== 'boolean') continue;
    out.set(id, { sensible: x.sensible, why: typeof x.why === 'string' ? x.why.slice(0, 200) : '' });
  }
  return out;
}
