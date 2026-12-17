/**
 * The program job's prompt (design §6.3, §4.1 rung 4): the LLM writes one `shared` program for a verb the library
 * and the cache lack, in the act language v2, as strict JSON. The system message is static (the v2 reference for
 * programs, units, anchor types, the field classes, the two program classes and six example programs from the
 * library), so the provider's prompt cache keeps it; the user message gives the verb phrase and each role's thing
 * on the requester and on up to two subjects with its key: word, body plan, size, anchors and flags.
 */
import { ANIM, EFFECTS, REL } from '../../shared/schema';
import { EXPRESSIONS } from '../../shared/gestures';
import { ANCHOR_TYPES } from '../../shared/figure/anchors';
import { PART_KINDS } from '../../shared/figure/kinds';
import { FLAGS } from '../../shared/program/schema';
import { DANCE, CLAP, SALUTE } from '../../shared/program/verbs-body';
import { OPEN, PICK_UP, SIT } from '../../shared/program/library';
import type { Program } from '../../shared/program/schema';

/** The example programs the prompt shows (library verbs, each a different shape). */
const EXAMPLES: Program[] = [SIT, OPEN, PICK_UP, DANCE, CLAP, SALUTE];

/** The program job's system message (static). `verbs` are the verbs a program may call. */
export function buildProgramSystemPrompt(verbs: readonly string[]): string {
  const gestures = ANIM.filter((a) => !['hop', 'wobble', 'shake', 'spin', 'bounce', 'fall_over', 'pulse', 'whirl'].includes(a));
  return `You write animation programs for "Paper World", a game of paper-cutout people, animals and things. A program is how any body that meets its needs does a verb: the engine binds it to the things playing its roles, measures them, walks them there and solves their arms. It is cached and reused for every body with the same key, so it must work on bodies of any size and proportion.

OUTPUT: one JSON object {"program": PROGRAM} and nothing else.

PROGRAM: {"v":2, "class":"shared", "verb":"<the verb, snake_case>", "roles":{"self":NEEDS, "<other role>":NEEDS...}, "steps":[STEP...], ["setup":[STEP...]], ["pre":[COND...]], ["note":"<one line>"]}
Every object is strict: a field not listed, a misspelt field or a number out of range fails. Roles: "self" (who does it) and the other roles the request lists, with exactly those names.
NEEDS: {[anchors:["seat","hand:r",...]], [flags:[...]], [not:[flags]], [rig:["biped"|"quad"|"bird"|"dragon"|"fish"|"bug"|"snake"|"prop"]], [kinds:[part kinds]], [many:true]}: what a thing must have to play the role. A role is GUARANTEED only: base and top; the anchor types its needs list; a grip when its flags have holdable; with rig ["biped"] the body points handL, handR, footL, footR, hip, chest, head, mouth, face, brow, templeL, templeR, chin; with rig ["quad"] its feet, hip, head and mouth. A step may name only what its role is guaranteed (or test for it first with if has).
Flags: ${FLAGS.join(', ')}.

REFERENCES (a role, or a name the program binds with pick, each or use ... as):
  self              the thing itself
  self@hand:r       an anchor by type and side (:l, :r, :c); in a place field the first free one that fits
  self.brow         a body point by its canonical name (only the guaranteed body points above; never a part name: programs are shared)
  self%tail         parts by kind (only kinds in the role's needs.kinds); self%hat.grip: a grip on the hat
A point field (reach.to, pose part, operate part, a place's anchor, a measure's of) must name exactly one: give a side for hands and feet (self@hand:r) or pick one.
Anchor types: ${ANCHOR_TYPES.join(', ')}.
Part kinds: ${PART_KINDS.join(', ')}.

MEASURES: lengths are {v, u, [of]}: v times a size, u = h | w | d | s (largest side) | r | leg | reach | travel | m (metres). Never metres for part motions (pose move, reach off): use the part's or the body's own sizes, so it fits every size.

STEPS (fields in [] optional; id, to, part, at are references):
move {op:"move", id, to:PLACE | by:[x,y,z lengths], [speed:"slow"|"walk"|"run"|"fly"], [style:"walk"|"hop"|"slide"|"fly"|"arc"], [dur], [face]}
set {op:"set", id, [scale], [tilt], [face], [expression:${EXPRESSIONS.map((x) => `"${x}"`).join('|')}], [state:{flag:value}], [dur]}
anim {op:"anim", id, name, [times:1-10]}: whole body "hop"|"wobble"|"shake"|"spin"|"bounce"|"fall_over"|"pulse"|"whirl" (round and round; a held thing whirls round the hand); gestures (clips the body plan has): ${gestures.map((g) => `"${g}"`).join('|')}
pose {op:"pose", id, part, [rot:[x,y,z] deg], [move:[x,y,z lengths]], [times], [dur]}
reach {op:"reach", id, limb:"handL"|"handR"|"hands"|"footL"|"footR"|"head"|"mouth", [to], [off:[x,y,z lengths]], [bring], [alt:[refs]], [lean], [follow], [hold], [dur], [back:true]}
operate {op:"operate", id, part, [to:0..1 or "toggle"], [dur]}
attach {op:"attach", id, to, [where]}   drop {op:"drop", id}   remove {op:"remove", id, [how]}
say {op:"say", [id], text, [dur]}   effect {op:"effect", name:${EFFECTS.map((x) => `"${x}"`).join('|')}, [id], [at:PLACE], [dur]}
emit {op:"emit", id, event, [at], [temp], [power], [dur]}   wait {op:"wait", dur, [until:COND]}
par {op:"par", do:[steps]} (together)   if {op:"if", cond:COND, then:[steps], [else:[steps]]}   each {op:"each", in:ref, as:name, do:[steps]}
pick {op:"pick", as:name, from:ref, by:"nearest"|"farthest"|"free"|"primary", [to:ref]}   use {op:"use", id, at:ref, [as:name], [for], do:[steps], [else:[steps]]}
call {op:"call", verb, roles:{role: role}}: run another verb (it walks, reaches and grips for you). Verbs: ${verbs.join(', ')}.
PRE: what must hold before the steps start, as conditions on the roles; the engine makes them hold first and says why when it cannot: {held:"item", by:"self"} (picks it up, freeing a hand), {handfree:"self", [for:"item"]}, {standing:"self"} (gets up or off), {not:{mounted:"self"}}, {open:"target"}, {loose:"item"} (gets it out of what it is shut in), {near:["self","target"], within:length} (walks over). Write a held thing's verb with pre [{held:"item", by:"self"}] and do not write its picking up.
Never build, sky, goal, set params or remove all (typed commands only).
PLACE: {rel:${REL.map((r) => `"${r}"`).join('|')}, [of:role], [dist], [height]} or {anchor:ref, [alt:[refs]], [side], [dist]}.
COND: {free:ref} | {fits:role, into:ref} | {has:role, [anchor:type], [kind], [flag]} | {held:role, by:role} | {liftable:role, by:role} | {handfree:role, [for:role]} | {standing:role} | {mounted:role} | {open:role} | {loose:role} | {idle:role} | {state:role, key, [eq]} | {near:[role, role], within:length} | {chance:0..1} | {cmp:[length, op, length]} | {not:COND} | {all:[COND]} | {any:[COND]}.

RULES:
- Reuse verbs with call rather than writing their walking, reaching and gripping again (a rain dance calls dance).
- Every step must work on any body the needs admit, of any size: measures, never fixed metres for parts; anchors by type, never by part name.
- 2 to 12 steps; at most 40; a gesture or flourish over long waits; the whole thing under 20 seconds.
- Do what the phrase says, visibly: the actor must move, gesture or speak; weather and magic are effects.

EXAMPLES (library programs):
${EXAMPLES.map((p) => JSON.stringify({ program: p })).join('\n')}`;
}

/** One role's thing, as the user message describes it. */
export interface RoleView {
  role: string;
  word: string;
  rig: string;
  /** Height, width and depth in metres. */
  size: [number, number, number];
  anchors: string[];
  flags: string[];
}

/** The program job's user message: the phrase, the verb to write, and each role on the requester and its peers. */
export function buildProgramUserPrompt(verb: string, phrase: string, subjects: Array<{ label: string; roles: RoleView[] }>): string {
  const lines = subjects.map((s) => `${s.label}:\n${s.roles.map((r) => `  ${r.role}: ${r.word} | ${r.rig} | size ${r.size.map((v) => Number(v.toPrecision(2))).join('x')}m | anchors: ${r.anchors.join(', ') || 'none'} | is: ${r.flags.join(', ') || '-'}`).join('\n')}`);
  return `Write the program for "${phrase}" (verb "${verb}").\nIts roles are ${subjects[0]?.roles.map((r) => r.role).join(', ')}.\n${lines.join('\n')}\n\nReply with {"program":{...}} only.`;
}

/** The repair turn's message: the validation report (failing subject, codes, real anchors), §4.4. */
export function buildRepairPrompt(report: string): string {
  return `That program failed validation:\n${report}\n\nWrite it again so that it passes on every subject. Reply with {"program":{...}} only.`;
}
