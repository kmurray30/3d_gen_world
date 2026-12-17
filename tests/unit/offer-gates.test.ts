/**
 * What a body and its strength allow (offers.ts `capability`, §2.6, §8.4 1f), and the programs and words that go
 * with them: a push rolls, slides or swings a thing open and is not offered on what would not budge; a pull opens
 * a door toward the puller; a baby or a fairy does not work things; nobody works a person's parts or lights a heap
 * of ash by hand; a horse neither sits on a chair nor rides a horse; a winged bug flies where others walk; two of a
 * kind are two, never one doing it to itself.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { labEngine, labThing, strictly } from '../../src/shared/engine/lab';
import { queryOffers } from '../../src/shared/engine/offers';
import { judgedVerb, libraryResolver, pairingSentence, playTriple, setCast } from '../../src/server/gen/pairing';
import { FLY_WALK, WALK } from '../../src/shared/program/verbs-body';
import { PULL_OPEN } from '../../src/shared/program/verbs-things';

/** The verbs `actor` is offered, ok, on `target`. */
function offered(actor: string, target: string): string[] {
  const engine = labEngine([labThing('A', actor, [0, 0, 0]), labThing('T', target, [0, 0, 6], { yaw: 180 })]);
  return strictly(() => queryOffers(engine, 'A', { target: 'T' }).filter((o) => o.ok).map((o) => o.verb));
}
const at = (actor: string, verb: string, target: string) => offered(actor, target).includes(verb);
const play = (actor: string, verb: string, target: string, other = 'target') => playTriple({ actor, verb, target, roles: { self: 'actor', [other]: 'target' } }, libraryResolver);

describe('push: what would move', () => {
  it('rolls what is on wheels within 25 times the pusher, slides what they could lift, swings a door or a gate open', () => {
    for (const t of ['car', 'kick scooter', 'chair', 'bucket', 'door', 'steel gate', 'trapdoor']) expect(at('man', 'push', t), t).toBe(true);
    // a boy does not push a lorry; a man does not push a tree, a rock, a pool table or a sofa
    expect(at('boy', 'push', 'dump truck')).toBe(false);
    for (const t of ['tree', 'rock', 'pool table', 'sofa', 'photo booth']) expect(at('man', 'push', t), t).toBe(false);
  });

  it('does not push what crumples: paper, a scroll, a hat, a coat', () => {
    for (const t of ['paper', 'declaration of independence', 'hat', 'leather jacket']) expect(at('girl', 'push', t), t).toBe(false);
    expect(at('girl', 'push', 'box of chocolates')).toBe(true);
  });

  it('pushes a door open, the pusher stepping after it', () => {
    const p = play('blacksmith', 'push', 'door');
    expect(p.strict).toEqual([]);
    expect(p.trace).toContain('the door swings open');
    expect(p.trace.join(' ')).not.toMatch(/budge/);
  });
});

describe('pull: toward the puller', () => {
  it('pulls a door, a drawer or a hatch open by its handle, stepping back', () => {
    for (const [t, line] of [
      ['french doors', "the french doors' door swings open"],
      ['dresser', "the dresser's drawer slides open"],
      ['trapdoor', "the trapdoor's hatch swings open"],
      ['microwave', "the microwave's door swings open"],
    ] as const) {
      const p = play('farmer', 'pull', t);
      expect(p.strict, t).toEqual([]);
      expect(p.trace, t).toContain(line);
      expect(p.trace, t).toContain(`the farmer keeps hold of the ${t}`);
      expect(p.trace.join(' '), t).not.toMatch(/plays point/);
    }
    expect(PULL_OPEN.roles.target).toMatchObject({ anchors: ['grip'], flags: ['openable'] });
  });

  it('pulls a lever, not a button, a switch, a toaster lever or a nail (those go down)', () => {
    expect(at('man', 'pull', 'lever')).toBe(true);
    for (const t of ['button (mechanical)', 'light switch', 'toaster', 'nail']) expect(at('man', 'pull', t), t).toBe(false);
  });
});

describe('who works things, and what', () => {
  it('a baby or a fairy does not work, push, pull or set things rolling; it still picks up and shakes hands', () => {
    for (const a of ['baby', 'fairy']) {
      for (const [v, t] of [['operate', 'trapdoor'], ['pull', 'trapdoor'], ['push', 'skateboard'], ['press', 'light switch'], ['roll', 'tennis ball']] as const) expect(at(a, v, t), `${a} ${v} ${t}`).toBe(false);
    }
    expect(at('baby', 'pick_up', 'tennis ball')).toBe(true);
    expect(at('baby', 'handshake', 'man')).toBe(true);
    expect(at('man', 'operate', 'trapdoor')).toBe(true);
  });

  it('works a door, a lever or a switch, but leaves a car door or a box lid to open and pull', () => {
    for (const t of ['dump truck', 'box of chocolates', 'bucket']) {
      expect(at('man', 'operate', t), `operate ${t}`).toBe(false);
      expect(at('man', 'open', t) || at('man', 'pull', t), `open or pull ${t}`).toBe(true);
    }
    for (const t of ['door', 'trapdoor', 'light switch', 'lamp']) expect(at('man', 'operate', t), `operate ${t}`).toBe(true);
    // a car is worked by its lights, not its door
    const car = play('man', 'operate', 'car').trace.join(' / ');
    expect(car).toContain("the car's lamp lights up");
    expect(car).not.toContain('door');
  });

  it('nobody works a person or an animal, or a coat but to open it', () => {
    for (const v of ['operate', 'switch', 'toggle', 'press']) expect(at('farmer', v, 'blacksmith'), v).toBe(false);
    for (const v of ['operate', 'turn']) expect(at('boy', v, 'leather jacket'), v).toBe(false);
    expect(at('boy', 'pull', 'leather jacket')).toBe(true);
    expect(at('boy', 'open', 'leather jacket')).toBe(true);
  });

  it('puts a flame out by hand but never lights one, and never presses it; an electric light goes either way', () => {
    for (const v of ['operate', 'toggle', 'switch', 'press']) expect(at('boy', v, 'ash'), v).toBe(false);
    for (const v of ['operate', 'toggle', 'switch']) expect(at('man', v, 'candle'), v).toBe(true);
    expect(at('man', 'press', 'candle')).toBe(false);
    expect(at('man', 'press', 'lamp')).toBe(true);
    expect(play('man', 'operate', 'lantern').trace).toContain("the lantern's flame goes out");
  });

  it('turns a spinner or a door knob, not a drawer, a zip or a toaster', () => {
    expect(at('boy', 'turn', 'door knob')).toBe(true);
    expect(at('boy', 'turn', 'stool')).toBe(true);
    for (const t of ['dresser', 'leather jacket', 'toaster', 'photo booth']) expect(at('boy', 'turn', t), t).toBe(false);
  });

  it('shakes hands with and hugs someone alive, not a doll', () => {
    expect(at('man', 'handshake', 'dolly')).toBe(false);
    expect(at('girl', 'hug', 'dolly')).toBe(false);
    expect(at('man', 'handshake', 'woman')).toBe(true);
  });

  it('sets rolling only what the one starting it could push: a dog and a ball, a man and a car, not a horse and a lorry', () => {
    expect(at('dog', 'roll', 'tennis ball')).toBe(true);
    expect(at('horse', 'roll', 'dump truck')).toBe(false);
    expect(at('dog', 'roll', 'biplane')).toBe(false);
    expect(at('man', 'roll', 'car')).toBe(true);
  });
});

describe('seats and rides', () => {
  it('sits a body on a seat it is not much wider than, and in a vehicle a person no taller than 1.5 of it, or a pet', () => {
    expect(at('horse', 'sit', 'chair')).toBe(false);
    expect(at('cat', 'sit', 'chair')).toBe(true);
    expect(at('man', 'sit', 'car')).toBe(true);
    expect(at('giant', 'sit', 'car')).toBe(false);
    expect(at('horse', 'sit', 'biplane')).toBe(false);
    expect(at('dog', 'sit', 'car')).toBe(true);
  });

  it('lets only a person ride an animal, and only hands drive', () => {
    expect(at('horse', 'ride', 'horse')).toBe(false);
    expect(at('dog', 'mount', 'horse')).toBe(false);
    expect(at('man', 'ride', 'horse')).toBe(true);
    expect(at('dog', 'ride', 'car')).toBe(false);
    expect(at('dog', 'ride', 'hoverboard (sci-fi)')).toBe(true);
    // nor sits on one, unless small enough to be carried (a cat on a horse's back)
    expect(at('horse', 'sit', 'horse')).toBe(false);
    expect(at('tabby', 'sit', 'horse')).toBe(true);
  });

  it('says a seat in a vehicle is in it', () => {
    expect(play('you', 'sit', 'car').trace.some((l) => /is now in the car's seat/.test(l))).toBe(true);
  });

  it('has a cat lap only from a rim no higher than its mouth', () => {
    expect(at('cat', 'drink', 'bucket')).toBe(false);
    expect(at('horse', 'drink', 'bucket')).toBe(true);
    expect(at('cat', 'drink', 'puddle')).toBe(true);
  });
});

describe('the harness: who acts, and how it is said', () => {
  it('takes no doll as an actor (drawn as a person, not alive), but keeps it as a target', () => {
    const { actors, targets } = setCast();
    expect(actors).not.toContain('dolly');
    expect(targets).toContain('dolly');
    expect(actors).toContain('baby');
  });

  it('never offers an actor itself; two of a kind are the boy and the other boy', () => {
    const engine = labEngine([labThing('A', 'boy', [0, 0, 0]), labThing('T', 'boy', [0, 0, 3])]);
    expect(strictly(() => queryOffers(engine, 'A')).some((o) => o.target === 'A' || Object.entries(o.roles).some(([r, id]) => r !== 'self' && id === 'A'))).toBe(false);
    expect(pairingSentence({ actor: 'boy', verb: 'walk', target: 'boy', roles: { self: 'actor', target: 'target' } })).toBe('the boy walks over to another boy');
    const hug = play('girl', 'hug', 'girl', 'other');
    expect(hug.trace).toContain('the girl reaches both hands to the other girl');
    expect(hug.trace.join(' ')).not.toMatch(/\((actor|target)\)/);
  });

  it('flies a winged bug where others walk, and says so', () => {
    const engine = labEngine([labThing('A', 'butterfly', [0, 0, 0]), labThing('T', 'tree', [0, 0, 4])]);
    expect(engine.programs.choose(engine, 'walk', { self: 'A', target: 'T' })).toStrictEqual(FLY_WALK);
    const spider = labEngine([labThing('A', 'spider', [0, 0, 0]), labThing('T', 'tree', [0, 0, 4])]);
    expect(spider.programs.choose(spider, 'walk', { self: 'A', target: 'T' })).toStrictEqual(WALK);
    expect(pairingSentence({ actor: 'butterfly', verb: 'run', target: 'tree', roles: { self: 'actor', target: 'target' } })).toBe('the butterfly flies over to the tree');
    expect(pairingSentence({ actor: 'duck', verb: 'sit', target: 'rock', roles: { self: 'actor', target: 'target' } })).toBe('the duck perches on the rock');
    expect(pairingSentence({ actor: 'cat', verb: 'roll', target: 'tennis ball', roles: { self: 'target' } })).toBe('the cat gives the tennis ball a nudge and sets it rolling');
    // the judge is shown the verb the flier really does, so the verb, sentence and trace agree
    expect(judgedVerb({ actor: 'butterfly', verb: 'walk', roles: { self: 'actor', target: 'target' } })).toBe('fly');
    expect(judgedVerb({ actor: 'butterfly', verb: 'run', roles: { self: 'actor', target: 'target' } })).toBe('fly');
    expect(judgedVerb({ actor: 'spider', verb: 'walk', roles: { self: 'actor', target: 'target' } })).toBe('walk');
    expect(judgedVerb({ actor: 'butterfly', verb: 'sit', roles: { self: 'actor', target: 'target' } })).toBe('sit');
  });

  it('says a walk or a run ends beside the target', () => {
    expect(play('girl', 'walk', 'hat').trace).toEqual([expect.stringMatching(/^the girl moved [\d.]+ m, ending up beside the hat$/)]);
    expect(play('farmer', 'run', 'horse').trace.join(' / ')).toContain('ending up beside the horse');
    expect(play('man', 'push', 'chair').trace.join(' / ')).not.toContain('beside the man');
  });

  it('says what a control did: a button pressed in and let out, a switch flipped and its lamp lit', () => {
    const press = playTriple({ actor: 'boy', verb: 'press', target: 'button (mechanical)', roles: { self: 'actor', target: 'target' } }, libraryResolver);
    expect(press.trace).toContain('the button (mechanical) is pressed in, then pops back out');
    const flip = play('man', 'operate', 'light switch');
    expect(flip.trace).toEqual(expect.arrayContaining(['the light switch flips on', "the light switch's lamp lights up"]));
  });
});
