/**
 * The talk prompts (routes/talk.ts): three lines the player could say to a character (`suggest`), and the
 * character's answer to one, with what it does (`say`). Both are small job calls on the command model: the system
 * prompts are static (cacheable), the character, what is near and the conversation go in the user message.
 *
 * The suggest message names no ids or distances, only words, so it is the same while the player walks round the
 * character: it is the server's cache key.
 */
import type { CompactEntity, CompactWorld } from '../../shared/schema';
import { EXPRESSIONS } from '../../shared/gestures';
import type { TalkLine } from '../../shared/talk';
import { MAX_LINE } from '../../shared/talk';

/** Gestures a character answers with (the rest are whole-body tricks or a figure's own clips). */
const GESTURES = ['wave', 'nod', 'shake_head', 'dance', 'bow', 'jump', 'laugh', 'clap', 'shrug', 'thumbs_up', 'point', 'think', 'cheer', 'love', 'wag', 'flap', 'salute', 'facepalm', 'yawn', 'roar', 'rear', 'crow', 'hop', 'spin'];

/** The shared verbs a character might do when asked, with their roles. */
const VERBS = [
  'sit {self, target: the seat}',
  'stand_up {self}',
  'dance {self}',
  'wave {self}',
  'bow {self}',
  'clap {self}',
  'salute {self}',
  'hug {self, other: the person hugged}',
  'handshake {self, other}',
  'pick_up {self, item}',
  'give {self, item: what it holds, target: who gets it ("player" for the player)}',
  'fetch {self, item: the thing, target: who it is brought to ("player")}',
  'throw {self, item, target}',
  'eat {self, item: the food}',
  'drink {self, item}',
  'walk {self, target: what it walks up to}',
  'ride {self, target: the horse or vehicle}',
];

export function suggestSystem(): string {
  return [
    'You write dialogue choices for "Paper World", a playful 3D world of paper-cutout people, animals and things.',
    'The player is looking at a character. Write three short things the PLAYER could say to it next, in the player\'s own voice, spoken to the character.',
    `- Each at most ${MAX_LINE} characters. Plain words: no emoji, no quotes, no names of speakers, no stage directions.`,
    '- Fit this character (what it is, its name, its job, its mood, what it carries, what is around) and the moment: with a conversation so far, carry it on (answer what it just said, never repeat a line already said).',
    '- Mix them: the first friendly, the second asks the character to do something it could do here (come along, sit, dance, wave, bow, fetch or hand over a thing that is near, eat food that is near, take what the player holds), the third silly or curious.',
    '- Talk to animals as people do ("Who\'s a good boy?", "Want to play fetch?", "Sit!"), to people as a friendly visitor would (to a blacksmith: "Can you make me a sword?", "Nice hammer!", "What are you working on?").',
    '- When the character remembers something the player did to it (IT REMEMBERS), one line may own up to it or bring it up ("Sorry about earlier...").',
    'Answer with JSON only: {"lines":["<friendly>","<asks them to do something>","<silly or curious>"]}',
  ].join('\n');
}

/** What a thing is called in a prompt: its word, with its own name when it has one. */
const called = (word: string, name?: string) => (name && name.toLowerCase() !== word.toLowerCase() ? `${word} named ${name}` : word);
const kindWord = (k: CompactEntity['kind']) => (k === 'animal' ? 'an animal' : k === 'human' ? 'a person' : k === 'humanoid' ? 'a creature' : 'a thing');

/** The character's line: what it is, its look, what it carries. */
function characterLine(ctx: CompactWorld, e: CompactEntity, name: string | undefined, ids: boolean): string {
  const parts = [`${ids ? `${e.id}: ` : ''}${called(e.word, name)} (${kindWord(e.kind)})`];
  if (typeof e.state?.expression === 'string' && e.state.expression !== 'neutral') parts.push(`looks ${e.state.expression}`);
  if (e.mood) parts.push(`feels: ${e.mood}`);
  const flags = Object.entries(e.state ?? {})
    .filter(([k, v]) => v === true && /^(on_fire|wet|asleep|sleeping|hungry|dirty|frozen|burnt)$/.test(k))
    .map(([k]) => k.replace(/_/g, ' '));
  if (flags.length) parts.push(flags.join(', '));
  const carries = ctx.entities.filter((x) => x.parent === e.id);
  if (carries.length) parts.push(`carries: ${carries.map((x) => (ids ? `${x.id} (${x.word})` : x.word)).join(', ')}`);
  return parts.join(' | ');
}

/** The things near the character (not it, not what it carries), nearest first. */
function nearby(ctx: CompactWorld, e: CompactEntity, max: number, within: number): CompactEntity[] {
  const d = (x: CompactEntity) => Math.hypot(x.pos[0] - e.pos[0], x.pos[2] - e.pos[2]);
  return ctx.entities
    .filter((x) => x.id !== e.id && x.parent !== e.id && !x.structure && d(x) <= within)
    .sort((a, b) => d(a) - d(b))
    .slice(0, max);
}

/** What the character remembers (the engine's memory, shared/mind/memory.ts): the player is "the player". */
function memories(e: CompactEntity, when = true): string {
  // (the suggestions' message leaves out how long ago, so it stays the same key while time passes)
  const list = (e.remembers ?? []).map((m) => (when ? m : m.replace(/ \((just now|[0-9]+ min ago|a while ago)\)$/, '')));
  return list.length ? `IT REMEMBERS (most important first):\n${list.map((m) => `- ${m}`).join('\n')}` : 'IT REMEMBERS: nothing much about anyone yet.';
}

function conversation(history: readonly TalkLine[], who: string): string {
  if (!history.length) return 'CONVERSATION SO FAR: none, this is the first thing the player says.';
  return `CONVERSATION SO FAR (oldest first):\n${history.map((l) => `${l.who === 'me' ? 'Player' : who}: ${l.text}`).join('\n')}`;
}

const heldWord = (ctx: CompactWorld): string | undefined => (ctx.player.held ? ctx.entities.find((x) => x.id === ctx.player.held)?.word : undefined);

/** The suggest message: words only (no ids, no distances, nearby words in A-Z order), so it is a stable cache key. */
export function suggestUser(ctx: CompactWorld, e: CompactEntity, name: string | undefined, history: readonly TalkLine[]): string {
  const near = [...new Set(nearby(ctx, e, 10, 12).map((x) => x.word))].sort();
  const held = heldWord(ctx);
  return [
    `CHARACTER: ${characterLine(ctx, e, name, false)}`,
    `NEARBY: ${near.length ? near.join(', ') : 'nothing, an open meadow'}`,
    `THE PLAYER HOLDS: ${held ?? 'nothing'}`,
    ...(e.remembers?.length ? [memories(e, false)] : []),
    conversation(history, cap(e.word)),
    `Write three lines the player could say to the ${e.word} now. JSON only.`,
  ].join('\n');
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function saySystem(): string {
  return [
    'You voice the characters of "Paper World", a playful 3D world of paper-cutout people, animals and things, and make them act.',
    'The player says a line to a character. Answer as that character, in character, and say what it does.',
    'OUTPUT: one JSON object {"reply":"...","steps":[...]} and nothing else.',
    '- reply: what the character says back, at most 80 characters, in its own voice: people talk (with their job and mood), animals answer in their own sounds, perhaps with a word or two ("Woof! Woof!", "Meow?").',
    '- steps: 0 to 3 things the character does: when the player asks it to do something it can do here, do it; else at most a gesture or a face that fits. Every object is strict: a field not listed drops the step.',
    '  {"op":"anim","id":ID,"name":GESTURE}   GESTURE = ' + GESTURES.map((g) => `"${g}"`).join('|'),
    `  {"op":"set","id":ID,"expression":${EXPRESSIONS.map((x) => `"${x}"`).join('|')}}`,
    '  {"op":"move","id":ID,"to":{"rel":"near","of":"player","dist":"close"},"style":"walk"|"hop"}   come here, follow me',
    '  {"op":"effect","name":"hearts"|"sparkle","id":ID,"dur":1.5}',
    '  {"op":"call","verb":VERB,"roles":{...}}   a shared verb; the engine walks there, reaches and checks sizes. VERB and roles: ' + VERBS.join('; ') + '.',
    '  Anything else a body does when asked (sit down on the ground, roll over, play dead, a cartwheel) is a call with the verb in snake_case and only self: {"op":"call","verb":"roll_over","roles":{"self":ID}}.',
    '- ID is the character\'s id. Use the ids in WORLD exactly; "player" is the player (a role\'s target or other, a place\'s of). Only the character acts.',
    '- When asked for something it cannot do here (no such thing near, too big, not its nature), say so kindly in the reply and do no steps.',
    '- Keep it light, warm and funny; stay in the conversation (do not repeat what it already said).',
    '- The character remembers (IT REMEMBERS, and how it feels): bring up what matters, in its own voice. Wronged by the player (a smack, a prank, set on fire) it is cross, sarcastic or wary and says why ("You\'ve got some nerve talking to me after smacking my butt."), and will not do favours without grumbling; treated well it is warm. Never make up memories it does not have.',
    'EXAMPLES:',
    'dog_1 (a dog), ball_1: ball near | player: "Want to play fetch?" -> {"reply":"Woof! Woof!","steps":[{"op":"call","verb":"fetch","roles":{"self":"dog_1","item":"ball_1","target":"player"}},{"op":"anim","id":"dog_1","name":"wag"}]}',
    'blacksmith_1 (a person) | player: "Nice hammer!" -> {"reply":"Thanks! Forged it myself.","steps":[{"op":"set","id":"blacksmith_1","expression":"happy"}]}',
    'woman_1 (a person) | player: "Can you dance for me?" -> {"reply":"Only if you dance too!","steps":[{"op":"call","verb":"dance","roles":{"self":"woman_1"}}]}',
  ].join('\n');
}

/** The say message: the character and the things near it with their ids, the conversation, and the line. */
export function sayUser(ctx: CompactWorld, e: CompactEntity, name: string | undefined, history: readonly TalkLine[], line: string): string {
  const near = nearby(ctx, e, 12, 15).map((x) => {
    const d = Math.round(Math.hypot(x.pos[0] - e.pos[0], x.pos[2] - e.pos[2]) * 2) / 2;
    const bits = [`${x.id}: ${x.word}`, `${d}m from it`];
    if (x.parent) bits.push(`on ${x.parent}`);
    if (x.does?.length) bits.push(`does: ${x.does.join(', ')}`);
    if (x.id === ctx.player.held) bits.push('the player holds it');
    return `- ${bits.join(' | ')}`;
  });
  return [
    `CHARACTER: ${characterLine(ctx, e, name, true)}`,
    `WORLD (near the character):\n${near.length ? near.join('\n') : '- nothing, an open meadow'}`,
    memories(e),
    conversation(history, cap(e.word)),
    `THE PLAYER SAYS TO ${e.id}: "${line.replace(/"/g, "'")}"`,
    'Reply with {"reply":"...","steps":[...]} only.',
  ].join('\n');
}

/** The JSON object in a model's answer (an answer wrapped in prose: the outermost braces), else null. */
export function readJson(text: string): Record<string, unknown> | null {
  const tryParse = (s: string) => {
    try {
      const v = JSON.parse(s) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const whole = tryParse(text);
  if (whole) return whole;
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  return a >= 0 && b > a ? tryParse(text.slice(a, b + 1)) : null;
}
