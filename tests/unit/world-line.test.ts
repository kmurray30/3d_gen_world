/**
 * The world line (design §6.1): each thing's size, anchors, flags and verbs as the client fills them in
 * (`compactWorld`) and the server's prompt prints them.
 */
import { describe, expect, it } from 'vitest';
import { compactWorld } from '../../src/client/net/api';
import { buildUserPrompt } from '../../src/server/llm/prompt';
import { CompactWorldSchema } from '../../src/shared/schema';
import { anchorLine, MAX_ANCHOR_CHARS, MAX_LINE_ANCHORS } from '../../src/shared/engine/world-line';
import { generate } from '../../src/shared/structure/index';
import { structureEntity } from '../../src/shared/structure/entity';
import { Engine } from '../../src/shared/engine/index';
import type { Entity, Vec3 } from '../../src/shared/types';
import { thing } from './program-helpers';

const decals = (word: string) => (word === 'door' ? { file: 'door.webp', w: 261, h: 399 } : word === 'window' ? { file: 'window.webp', w: 312, h: 373 } : null);
const built = (id: string, gen: string, params: Record<string, unknown>, pos: Vec3): Entity => structureEntity(id, gen, generate(gen, params, 7, decals)!, pos, 0, 0);

/** An engine with the player at the origin facing -z, and the world's lines as the prompt prints them. */
function lines(...entities: Entity[]): { engine: Engine; line: (id: string) => string } {
  const engine = new Engine({ slug: 't', rev: 1, player: { pos: [0, 0, 0], yaw: 0, pitch: 0 }, entities, createdAt: 0, seed: 3 });
  engine.fixedStep = true;
  engine.idle.enabled = false;
  const line = (id: string) => {
    const ctx = compactWorld(engine);
    expect(CompactWorldSchema.safeParse(ctx).success).toBe(true);
    const all = buildUserPrompt('x', ctx).split('\n');
    return all.find((l) => l.startsWith(`- ${id}: `)) ?? '';
  };
  return { engine, line };
}

describe('the world line', () => {
  it('prints a toaster: its size, slots, lever, flags and what a person can do with it', () => {
    const { line } = lines(thing('toaster_1', 'toaster', [0, 0, -2]));
    expect(line('toaster_1')).toBe('- toaster_1: toaster | 2m ahead | size 0.21x0.36x0.18m | anchors: slot(slot, free), slot2(slot, free), sliderL(slider, 0, lever), base, top | is: conductive, electric | does: toast, press, operate');
  });

  it('counts a taken slot and shows the lever down', () => {
    const { engine, line } = lines(thing('toaster_1', 'toaster', [0, 0, -2]), thing('bread_1', 'slice of bread', [0, 0, 0], { parent: 'toaster_1', anchor: '@slot' }));
    // bread in: toasting comes first
    expect(line('toaster_1')).toContain('anchors: slot(slot, 1/1), slot2(slot, free), sliderL(slider, 0, lever), base, top');
    expect(line('toaster_1')).toContain('does: toast, press, operate');
    engine.world.get('toaster_1')!.state.op_lever = true;
    // toasting now: the lever is down, and it cannot be toasted again until it pops
    expect(line('toaster_1')).toContain('sliderL(slider, 1, lever)');
    expect(line('toaster_1')).toContain('does: press, operate, pick_up');
    expect(line('toaster_1')).not.toContain('op_lever');
  });

  it('prints a sofa with its three seats, one taken', () => {
    const { line } = lines(thing('sofa_1', 'sofa', [3, 0, -4]));
    expect(line('sofa_1')).toBe('- sofa_1: sofa | 5m ahead-right | size 0.92x2x0.9m | anchors: seatR(seat, free), seat(seat, free), seatL(seat, free), base, top | is: flammable, soft | does: sit | parts: pillow');
    const taken = lines(thing('sofa_1', 'sofa', [3, 0, -4]), thing('man_1', 'man', [0, 0, 0], { parent: 'sofa_1', anchor: '@seat' }));
    expect(taken.line('sofa_1')).toContain('anchors: seatR(seat, free), seat(seat, 1/1), seatL(seat, free), base, top');
    expect(taken.line('man_1')).toBe('- man_1: man | on sofa_1 | size 1.8x0.63x0.41m | anchors: base, top | is: alive | does: handshake, hug');
  });

  it('prints a door shut and open: its hinge\'s state flips and so does the verb', () => {
    const { engine, line } = lines(thing('door_1', 'door', [-3, 0, -4]));
    expect(line('door_1')).toBe('- door_1: door | 5m ahead-left | size 2.3x1.3x0.36m | anchors: hingeR(hinge, 0, door), base, top | is: flammable | does: open, operate, pull');
    engine.world.get('door_1')!.state.op_door = true;
    expect(line('door_1')).toBe('- door_1: door | 5m ahead-left | size 2.3x1.3x0.36m | anchors: hingeR(hinge, 1, door), base, top | is: flammable | does: close, operate');
  });

  it('prints a dog without its body points (a dog is picked up by its middle)', () => {
    const { line } = lines(thing('dog_1', 'dog', [1, 0, -5]));
    expect(line('dog_1')).toBe('- dog_1: dog | 5m ahead | size 0.59x0.29x0.95m | anchors: grip, base, top | is: alive | does: hug, pick_up');
  });

  it('prints a building: the mailbox, and a house with its door before its windows', () => {
    const { line } = lines(built('mailbox_1', 'mailbox', {}, [-4, 0, -6]));
    expect(line('mailbox_1')).toBe('- mailbox_1: mailbox | 7m ahead-left | size 1.2x0.27x0.47m | anchors: hinge(hinge, 0, door), hingeL(hinge, 0, flag), base, top | is: flammable | does: open, operate, pull | parts: door (closed), flag (down) | building mailbox: color #e8493b, flag true');

    const h = lines(built('house_1', 'house', { w: 6, d: 5, stories: 1 }, [-10, 0, 0]));
    const l = h.line('house_1');
    expect(l).toMatch(/^- house_1: house \| 10m left \| size 5\.2x6\.1x6\.1m \| anchors: inside\(inside, free\), hingeR5\(hinge, 0, door\), hingeR\(hinge, 0, window_5\), /);
    expect(l).toContain(', base, top | is: flammable | does: open, operate, pull | parts: door (closed), windows (closed), roof, chimney | building house: w 6, d 5, stories 1');
    h.engine.world.get('house_1')!.state.door_open = true;
    expect(h.line('house_1')).toContain('hingeR5(hinge, 1, door), hingeR(hinge, 0, window_5)');
    // `open` and `pull` work the primary grip (the door), which is open now: `close` is offered, not them
    expect(h.line('house_1')).toContain('| does: close, operate | parts: door (open), windows (closed)');
  });

  it('keeps to the schema\'s limits: 16 anchors of 40 characters, base and top last', () => {
    const words = ['microwave', 'bus', 'pool table', 'car', 'laptop', 'bunk bed', 'refrigerator', 'biplane'];
    const ents = words.map((w, i) => thing(`x${i}`, w, [i * 3, 0, -5]));
    const { engine } = lines(...ents, built('house_1', 'house', { w: 12, d: 8, stories: 3 }, [-20, 0, 0]));
    for (const e of engine.world.entities.values()) {
      const a = anchorLine(engine, e);
      expect(a.length).toBeLessThanOrEqual(MAX_LINE_ANCHORS);
      expect(a.every((s) => s.length <= MAX_ANCHOR_CHARS)).toBe(true);
      expect(a.slice(-2)).toEqual(['base', 'top']);
    }
    const ctx = compactWorld(engine);
    expect(CompactWorldSchema.safeParse(ctx).success).toBe(true);
    // a microwave's door ranks before its buttons, the laptop's lid stands open
    expect(ctx.entities.find((e) => e.id === 'x0')!.anchors!.slice(0, 2)).toEqual(['insideR(inside, free)', 'hingeR(hinge, 0, door)']);
    expect(ctx.entities.find((e) => e.id === 'x4')).toMatchObject({ anchors: ['hinge(hinge, 1, lid)', 'light(light, 1, screen)', 'base', 'top'], does: ['switch', 'close', 'operate'] });
  });
});
