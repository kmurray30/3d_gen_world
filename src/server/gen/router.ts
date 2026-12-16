/**
 * The command router (design §4.1, decision 14): before the command LLM, a typed command that reads as
 * "subject verb [object]" is answered with one `call` step at once, with no LLM call, when
 *  - the subject, and the object if there is one, each resolve to exactly one thing in the request's world line;
 *  - the verb is a library verb or a cached verb phrase;
 *  - the verb has a program with `self` and exactly one other role when there is an object, or `self` alone when
 *    there is none (the object plays that role);
 *  - the ladder's fast rungs (0, library; 1, exact cache) find a program that binds on the request's world.
 * Anything else falls through to the LLM unchanged.
 *
 * The grammar, on the command lowercased with its end punctuation dropped:
 *
 *   command  = subject verb-phrase [object]
 *   subject  = [determiner] noun-words          ("the dog", "dog_1", "the old man")
 *   object   = [preposition] [determiner] noun-words
 *   verb-phrase = [do-word [a|an|the]] verb-words [particle]
 *   determiner  = the | a | an | my | that | this | his | her | its | their
 *   do-word     = does | do | performs | starts
 *   particle    = up | down | on | off | in | out | at | to | into | onto | with | over | from
 *
 * A noun phrase names a thing when it equals its word or its id (spaces for underscores, "dog_1" or "dog 1"); a
 * subject "I", "me" or "myself" is the player, whose body the client's engine moves ("I pick up the cheese"). The
 * verb words are joined with `_` after the first one is made a stem ("eats" -> eat, "carries" -> carry,
 * "picks up" -> pick_up, "does a rain dance" -> rain_dance); a trailing particle is tried with and without
 * ("sits on" -> sit_on, then sit).
 */
import type { CompactWorld } from '../../shared/schema';
import type { Program, Step2 } from '../../shared/program/schema';
import { LIBRARY } from '../../shared/program/library';
import { bodyRoles, factsOf, requestEngine } from './world';
import { isLibraryVerb, type CallResolution, type Ladder } from './ladder';

const DETERMINERS = new Set(['the', 'a', 'an', 'my', 'that', 'this', 'his', 'her', 'its', 'their', 'some']);
const DO_WORDS = new Set(['does', 'do', 'performs', 'perform', 'starts', 'start']);
const PARTICLES = new Set(['up', 'down', 'on', 'off', 'in', 'out', 'at', 'to', 'into', 'onto', 'with', 'over', 'from', 'by', 'around']);
/** Words that are never a verb: a sentence with these is not "subject verb object" (it goes to the LLM). */
/** A subject that is the player ("you" is not: a command to the game is not about the game). */
const ME = new Set(['i', 'me', 'myself']);
const NOT_VERBS = new Set(['and', 'then', 'while', 'but', 'is', 'are', 'was', 'becomes', 'turns', 'gets', 'very', 'slowly', 'quickly', 'happily']);

/** A verb's stem from its third-person or plain form: eats -> eat, carries -> carry, catches -> catch. */
export function stem(w: string): string {
  if (/[^aeiou]ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(ss|sh|ch|x|zz|o)es$/.test(w)) return w.slice(0, -2);
  if (/[^su]s$/.test(w)) return w.slice(0, -1);
  return w;
}

/** One way to read a command: subject words, verb words, object words (maybe none). */
export interface Parse {
  subject: string;
  verbs: string[];
  object?: string;
}

const strip = (words: string[]) => (words.length && DETERMINERS.has(words[0]) ? words.slice(1) : words);

/** Every split of a command into subject, verb phrase and object that the grammar allows, most words in the
 *  subject first. Each verb phrase is given as its candidate verb names. */
export function parses(text: string): Parse[] {
  const words = text
    .toLowerCase()
    .replace(/[.!?,;:]+\s*$/g, '')
    .replace(/[^a-z0-9_\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 2 || words.length > 12 || words.some((w) => NOT_VERBS.has(w))) return [];
  const out: Parse[] = [];
  for (let i = 1; i < words.length; i++) {
    const subject = strip(words.slice(0, i)).join(' ');
    if (!subject) continue;
    for (let j = words.length; j > i; j--) {
      let vp = words.slice(i, j);
      let obj = words.slice(j);
      // a preposition before the object belongs to the verb phrase's particle
      if (obj.length && PARTICLES.has(obj[0])) {
        vp = [...vp, obj[0]];
        obj = obj.slice(1);
      }
      obj = strip(obj);
      if (words.slice(j).length && !obj.length) continue;
      const verbs = verbNames(vp);
      if (verbs.length) out.push({ subject, verbs, ...(obj.length ? { object: obj.join(' ') } : {}) });
    }
  }
  return out;
}

/** The verb names a verb phrase may mean, best first. */
export function verbNames(vp: string[]): string[] {
  let w = vp.map((x) => x.replace(/-/g, '_'));
  if (w.length > 1 && DO_WORDS.has(w[0])) {
    w = strip(w.slice(1));
    if (!w.length) return [];
  } else {
    w = [stem(w[0]), ...w.slice(1)];
  }
  if (w.some((x) => !/^[a-z][a-z0-9_]*$/.test(x))) return [];
  const names = [w.join('_')];
  if (w.length > 1 && PARTICLES.has(w[w.length - 1])) names.push(w.slice(0, -1).join('_'));
  return names.filter((n) => /^[a-z][a-z0-9_]{1,31}$/.test(n));
}

export interface Routed {
  step: Step2;
  programs: Array<{ hash: string; body: Program }>;
  resolution: CallResolution;
  ms: number;
}

/** The role names a verb's programs give the object: one per program with self and exactly one other role (or
 *  'self' alone when there is no object). */
function objectRoles(programs: Program[], withObject: boolean): string[] {
  const out = new Set<string>();
  for (const p of programs) {
    const others = Object.keys(p.roles).filter((r) => r !== 'self');
    if (withObject && others.length === 1) out.add(others[0]);
    if (!withObject && others.length === 0) out.add('');
  }
  return [...out];
}

export class Router {
  constructor(private readonly ladder: Ladder) {}

  /** One `call` step for a command the router reads, or null to let the LLM have it. `seed` is the command's, for
   *  the ladder's A/B pick (1f). */
  route(text: string, ctx: CompactWorld, seed?: string): Routed | null {
    const t0 = performance.now();
    const ps = parses(text);
    if (!ps.length) return null;
    // things by the words that name them
    const byName = new Map<string, string[]>();
    const add = (name: string, id: string) => byName.set(name, [...(byName.get(name) ?? []), id]);
    for (const e of ctx.entities) {
      add(e.word.toLowerCase(), e.id);
      if (e.id.toLowerCase() !== e.word.toLowerCase()) add(e.id.toLowerCase().replace(/_/g, ' '), e.id);
    }
    const one = (phrase: string): string | null => {
      const ids = [...new Set(byName.get(phrase.replace(/_/g, ' ')) ?? [])];
      return ids.length === 1 ? ids[0] : null;
    };
    const cached = this.ladder.cachedVerbs();
    let engine: ReturnType<typeof requestEngine> | null = null;
    for (const p of ps) {
      const self = ME.has(p.subject) ? 'player' : one(p.subject);
      if (!self) continue;
      const obj = p.object !== undefined ? one(p.object) : undefined;
      if (obj === null) continue;
      for (const verb of p.verbs) {
        if (!isLibraryVerb(verb) && !cached.has(verb)) continue;
        const progs = isLibraryVerb(verb) ? LIBRARY.filter((x) => x.verb === verb) : this.ladder.callables(verb);
        const roles = objectRoles(progs, obj !== undefined);
        if (roles.length !== 1) continue;
        const call: Record<string, string> = { self, ...(obj !== undefined ? { [roles[0]]: obj } : {}) };
        engine ??= requestEngine(factsOf(ctx), ctx.player.pos);
        const res = this.ladder.fast({ verb, roles: bodyRoles(call), engine, ...(seed ? { seed } : {}) });
        if (!res) continue;
        const step: Step2 = { op: 'call', verb: res.verb, roles: call, ...(res.hash && !res.library ? { prog: res.hash } : {}) };
        const programs = res.library || !res.program || !res.hash ? [] : [...(res.deps ?? []), { hash: res.hash, body: res.program }];
        return { step, programs, resolution: res, ms: performance.now() - t0 };
      }
    }
    return null;
  }
}
