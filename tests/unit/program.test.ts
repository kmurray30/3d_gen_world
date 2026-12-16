/**
 * Act language v2 (design §3): the program schema, binding a program to things (§3.7) with its coded failures and
 * exemptions, the step budget (§3.9), the verb library, and a figure's v2 act.
 */
import { describe, expect, it } from 'vitest';
import { bindProgram } from '../../src/shared/program/bind';
import { ProgramSchema, Step2Schema, programHash, type Program, type Step2 } from '../../src/shared/program/schema';
import { AnchorError } from '../../src/shared/figure/anchors';
import { withProgram } from '../../src/shared/figure/act';
import { fig, thing, warnings, world } from './program-helpers';
import { CLAP, EAT, EAT_QUAD, EXAMPLES, FACEPALM, FLOAT_UP, HANDSHAKE, INSERT, OPEN, PICK_UP, POT, RAIN_DANCE, ROLL, SALUTE, SIT, THROW, TIP_HAT, TOAST, CATCH, DOOR_V2, LIGHT_SWITCH_V2, TOASTER_V2 } from './programs.fixtures';

const prog = (steps: unknown[], roles: Program['roles'] = { self: {} }, cls: Program['class'] = 'shared', verb = 'test'): Program => ({ v: 2, class: cls, verb, roles, steps: steps as Step2[] });

/** Bind quietly (strict codes come back as warnings, not exceptions). */
function bindQuiet(p: unknown, roles: Record<string, string | string[]>, ...things: ReturnType<typeof thing>[]) {
  const e = world(...things);
  const w = warnings(e);
  const b = bindProgram(e, p, roles, { strict: false });
  return { e, w, b };
}

describe('the v2 program schema (§3.2)', () => {
  it('parses every worked example and the set fixtures', () => {
    for (const [k, p] of Object.entries(EXAMPLES)) expect(ProgramSchema.safeParse(p).success, k).toBe(true);
    for (const p of [...TOASTER_V2.click, ...LIGHT_SWITCH_V2.click, ...DOOR_V2.click]) expect(ProgramSchema.safeParse(p).success).toBe(true);
    for (const s of TOASTER_V2.setup) expect(Step2Schema.safeParse(s).success).toBe(true);
  });

  it('is strict: unknown fields, a move with both or neither of to and by, a bad version', () => {
    expect(Step2Schema.safeParse({ op: 'say', id: 'self', text: 'hi', loud: true }).success).toBe(false);
    expect(Step2Schema.safeParse({ op: 'move', id: 'self', to: { anchor: 'x@top' }, by: [0, 1, 0] }).success).toBe(false);
    expect(Step2Schema.safeParse({ op: 'move', id: 'self' }).success).toBe(false);
    expect(Step2Schema.safeParse({ op: 'move', id: 'self', by: [0, { v: 0.4, u: 'h', of: 'self' }, 0] }).success).toBe(true);
    expect(Step2Schema.safeParse({ op: 'move', id: 'self', by: [0, { v: 0.4, u: 'furlong', of: 'self' }, 0] }).success).toBe(false);
    expect(ProgramSchema.safeParse({ ...SIT, v: 1 }).success).toBe(false);
    expect(ProgramSchema.safeParse({ ...SIT, class: 'person' }).success).toBe(false);
  });

  it('hashes a program by its content', () => {
    expect(programHash(SIT)).toBe(programHash(JSON.parse(JSON.stringify(SIT))));
    expect(programHash(SIT)).not.toBe(programHash(EAT));
  });
});

describe('binding a program (§3.7)', () => {
  it('binds every worked example whose things the set has, with no warning', () => {
    const cases: Array<[Program, Record<string, string>, ReturnType<typeof thing>[]]> = [
      [INSERT, { self: 't', item: 'b' }, [thing('t', 'toaster'), thing('b', 'slice of bread', [1, 0, 0])]],
      [TOAST, { self: 't' }, [thing('t', 'toaster')]],
      [SIT, { self: 'm', target: 's' }, [thing('m', 'man'), thing('s', 'sofa', [2, 0, 0])]],
      [SIT, { self: 'm', target: 'h' }, [thing('m', 'man'), thing('h', 'horse', [2, 0, 0])]],
      [EAT_QUAD, { self: 'd', item: 'b' }, [thing('d', 'dog'), thing('b', 'slice of bread', [1, 0, 0])]],
      [EAT, { self: 'm', item: 'w' }, [thing('m', 'man'), thing('w', 'watermelon', [1, 0, 0])]],
      [OPEN, { self: 'm', target: 'd' }, [thing('m', 'man'), thing('d', 'door', [2, 0, 0])]],
      [ROLL, { self: 'k' }, [thing('k', 'kick scooter')]],
      [FLOAT_UP, { self: 'f' }, [thing('f', 'fairy')]],
      [POT, { self: 'p' }, [thing('p', 'pool table')]],
      [CLAP, { self: 'm' }, [thing('m', 'man')]],
      [SALUTE, { self: 'm' }, [thing('m', 'man')]],
      [FACEPALM, { self: 'm' }, [thing('m', 'man')]],
      [TIP_HAT, { self: 'f' }, [thing('f', 'farmer')]],
      [HANDSHAKE, { self: 'm', other: 'w' }, [thing('m', 'man'), thing('w', 'woman', [0, 0, 1])]],
      [THROW, { self: 'm', item: 'h', target: 'w' }, [thing('m', 'man'), thing('h', 'hat', [1, 0, 0]), thing('w', 'woman', [0, 0, 4])]],
      [CATCH, { self: 'w', item: 'h', from: 'm' }, [thing('m', 'man'), thing('h', 'hat', [1, 0, 0]), thing('w', 'woman', [0, 0, 4])]],
      [PICK_UP, { self: 'm', item: 's' }, [thing('m', 'man'), thing('s', 'sword', [1, 0, 0])]],
      [RAIN_DANCE, { self: 'm' }, [thing('m', 'man')]],
    ];
    for (const [p, roles, things] of cases) {
      const e = world(...things);
      const w = warnings(e);
      const b = bindProgram(e, p, roles); // strict: a failure throws
      expect(b, p.verb).not.toBeNull();
      expect(w.all, p.verb).toEqual([]);
      expect(b!.vars.get('self')).toEqual({ k: 'ent', ids: [roles.self] });
    }
  });

  it('fails BIND_FAILED when a role lacks an anchor, a flag, a rig or a kind, and throws it under strict', () => {
    const noSeat = bindQuiet(SIT, { self: 'm', target: 't' }, thing('m', 'man'), thing('t', 'toaster', [1, 0, 0]));
    expect(noSeat.b).toBeNull();
    expect(noSeat.w.codes()).toEqual(['BIND_FAILED']);
    expect(noSeat.w.all[0].msg).toMatch(/seat/);
    const notOpenable = bindQuiet(OPEN, { self: 'm', target: 'w' }, thing('m', 'man'), thing('w', 'watermelon', [1, 0, 0]));
    expect(notOpenable.w.codes()).toEqual(['BIND_FAILED']);
    const quad = bindQuiet(FLOAT_UP, { self: 'd' }, thing('d', 'dog'));
    expect(quad.w.all[0].msg).toMatch(/rig/);
    const hatless = bindQuiet(TIP_HAT, { self: 'm' }, thing('m', 'man'));
    expect(hatless.w.codes()).toEqual(['BIND_FAILED']);
    expect(hatless.w.all[0].msg).toMatch(/hat/);
    // no props for a thing: its flags are unknown, so a flag need is not met
    const e = world(thing('m', 'man'), thing('w', 'watermelon', [1, 0, 0]));
    e.props = () => null;
    const w = warnings(e);
    expect(bindProgram(e, EAT, { self: 'm', item: 'w' }, { strict: false })).toBeNull();
    expect(w.all[0]).toMatchObject({ code: 'BIND_FAILED', msg: expect.stringMatching(/edible/) });
    // under ANCHORS_STRICT=1 (tests) the same failure throws
    expect(() => bindProgram(e, EAT, { self: 'm', item: 'w' })).toThrow(AnchorError);
  });

  it('fails BIND_FAILED for an unbound role, a one-thing role given several, a missing thing and a bad program', () => {
    expect(bindQuiet(SIT, { self: 'm' }, thing('m', 'man')).w.all[0].msg).toMatch(/target is not bound/);
    expect(bindQuiet(SIT, { self: ['m', 'n'], target: 's' }, thing('m', 'man'), thing('n', 'man', [1, 0, 0]), thing('s', 'sofa', [3, 0, 0])).w.codes()).toEqual(['BIND_FAILED']);
    expect(bindQuiet(SIT, { self: 'm', target: 'nobody' }, thing('m', 'man')).w.codes()).toEqual(['BIND_FAILED']);
    expect(bindQuiet({ ...SIT, steps: [{ op: 'dance', id: 'self' }] }, { self: 'm', target: 's' }, thing('m', 'man'), thing('s', 'sofa', [1, 0, 0])).w.codes()).toEqual(['BIND_FAILED']);
  });

  it('binds a many role to all its members', () => {
    const p = prog([{ op: 'each', in: 'crowd', as: 'c', do: [{ op: 'anim', id: 'c', name: 'wave' }] }], { self: {}, crowd: { rig: ['biped'], many: true } });
    const { b, w } = bindQuiet(p, { self: 'a', crowd: ['a', 'b', 'c'] }, thing('a', 'man'), thing('b', 'woman', [1, 0, 0]), thing('c', 'boy', [2, 0, 0]));
    expect(w.all).toEqual([]);
    expect(b!.vars.get('crowd')).toEqual({ k: 'ent', ids: ['a', 'b', 'c'] });
  });

  it('keeps part names out of shared programs (NAME_IN_SHARED) but lets a thing program use its own', () => {
    const shared = prog([{ op: 'pose', id: 'self', part: 'self.cueball', move: [0, { v: 0.5, u: 'h', of: 'self.cueball' }, 0] }]);
    const { b, w } = bindQuiet(shared, { self: 'p' }, thing('p', 'pool table'));
    expect(b).toBeNull();
    expect(w.codes()).toEqual(['NAME_IN_SHARED']);
    const own = bindQuiet({ ...shared, class: 'thing' }, { self: 'p' }, thing('p', 'pool table'));
    expect(own.b).not.toBeNull();
    expect(own.w.all).toEqual([]);
    // an anchor's name is not a part name: a shared program may use it
    expect(bindQuiet(prog([{ op: 'operate', id: 'self', part: 'self.hingeR', to: 1 }]), { self: 'd' }, thing('d', 'door')).w.all).toEqual([]);
  });

  it('checks a point or part field has exactly one match (ANCHOR_AMBIGUOUS, ANCHOR_MISSING)', () => {
    const reach = (to: string) => prog([{ op: 'reach', id: 'self', limb: 'handR', to }], { self: { rig: ['biped'] }, t: {} });
    // a toaster has two slots: "t@slot" is a set, not a point
    const two = bindQuiet(reach('t@slot'), { self: 'm', t: 't' }, thing('m', 'man'), thing('t', 'toaster', [1, 0, 0]));
    expect(two.w.codes()).toEqual(['ANCHOR_AMBIGUOUS']);
    expect(bindQuiet(reach('t.slot2'), { self: 'm', t: 't' }, thing('m', 'man'), thing('t', 'toaster', [1, 0, 0])).w.all).toEqual([]);
    const none = bindQuiet(reach('t.nosuch'), { self: 'm', t: 't' }, thing('m', 'man'), thing('t', 'toaster', [1, 0, 0]));
    expect(none.w.codes()).toEqual(['ANCHOR_MISSING']);
    // a type nothing has fails the binding
    expect(bindQuiet(reach('t@pocket'), { self: 'm', t: 't' }, thing('m', 'man'), thing('t', 'toaster', [1, 0, 0])).w.codes()).toEqual(['BIND_FAILED']);
  });

  it('exempts test fields, fallbacks and guarded branches from anchor needs (§3.7 step 3)', () => {
    // throwing at a rock: no hands or chest to catch with, so the catch is guarded and the chest has a top fallback
    const rock = bindQuiet(THROW, { self: 'm', item: 'h', target: 'r' }, thing('m', 'man'), thing('h', 'hat', [1, 0, 0]), thing('r', 'rock', [0, 0, 4]));
    expect(rock.b).not.toBeNull();
    expect(rock.w.all).toEqual([]);
    // a has-guard covers the branch it guards, and not the other one
    const guarded = prog([{ op: 'if', cond: { has: 't', anchor: 'pocket' }, then: [{ op: 'pick', as: 'p', from: 't@pocket', by: 'nearest', to: 't@top' }, { op: 'reach', id: 'self', limb: 'handR', to: 't@pocket' }] }], { self: { rig: ['biped'] }, t: {} });
    expect(bindQuiet(guarded, { self: 'm', t: 't' }, thing('m', 'man'), thing('t', 'toaster', [1, 0, 0])).w.all).toEqual([]);
    const unguarded = prog([{ op: 'if', cond: { has: 't', anchor: 'pocket' }, then: [], else: [{ op: 'reach', id: 'self', limb: 'handR', to: 't@pocket' }] }], { self: { rig: ['biped'] }, t: {} });
    expect(bindQuiet(unguarded, { self: 'm', t: 't' }, thing('m', 'man'), thing('t', 'toaster', [1, 0, 0])).w.codes()).toEqual(['BIND_FAILED']);
    // fits and free are tests: a thing with no slot just tests false
    const fits = prog([{ op: 'if', cond: { fits: 'self', into: 't@slot' }, then: [{ op: 'say', id: 't', text: 'in' }] }], { self: {}, t: {} });
    expect(bindQuiet(fits, { self: 'w', t: 'm' }, thing('w', 'watermelon'), thing('m', 'man', [1, 0, 0])).w.all).toEqual([]);
  });

  it('drops a step naming no role or bound name, loudly (STEP_SKIPPED), and keeps names its steps bind', () => {
    const p = prog([{ op: 'say', id: 'ghost', text: 'boo' }, { op: 'pick', as: 'p', from: 'self@slot', by: 'nearest' }, { op: 'anim', id: 'p', name: 'hop' }, { op: 'say', id: 'self', text: 'ok' }]);
    const { b, w } = bindQuiet(p, { self: 't' }, thing('t', 'toaster'));
    expect(w.codes()).toEqual(['STEP_SKIPPED']);
    expect(b!.steps.map((s) => s.op)).toEqual(['pick', 'anim', 'say']);
    // a thing's kept refs are names too
    const e = world(thing('t', 'toaster'));
    const named = bindProgram(e, prog([{ op: 'say', id: 'slice', text: 'hi' }], { self: {} }, 'thing'), { self: 't' }, { names: ['slice'] });
    expect(named!.steps).toHaveLength(1);
  });

  it('refuses what only streamed commands may do, and a program that calls itself', () => {
    const t = () => thing('m', 'man');
    expect(bindQuiet(prog([{ op: 'sky', time: 'night' }]), { self: 'm' }, t()).w.codes()).toEqual(['BIND_FAILED']);
    expect(bindQuiet(prog([{ op: 'remove', id: 'all' }]), { self: 'm' }, t()).w.codes()).toEqual(['BIND_FAILED']);
    const self = prog([{ op: 'call', verb: 'test', roles: { self: 'self' } }]);
    expect(bindQuiet(self, { self: 'm' }, t()).w.all[0]).toMatchObject({ code: 'BIND_FAILED', msg: expect.stringMatching(/calls itself/) });
  });

  it('runs at most 200 bound steps (BUDGET_STEPS)', () => {
    const say = { op: 'say', id: 'self', text: 'a' };
    const steps = Array.from({ length: 40 }, () => ({ op: 'par', do: [say, say, say, say, say] }));
    const { b, w } = bindQuiet(prog(steps), { self: 'm' }, thing('m', 'man'));
    expect(w.codes()).toEqual(['BUDGET_STEPS']);
    // each par is six steps: 33 of them fit
    expect(b!.steps).toHaveLength(33);
  });
});

describe('the verb library (§3.6)', () => {
  it('chooses the first program for a verb whose needs the things meet, rig-restricted first', () => {
    const e = world(thing('d', 'dog'), thing('m', 'man', [2, 0, 0]), thing('b', 'slice of bread', [1, 0, 0]));
    expect(e.programs.candidates('eat')[0]).toBe(e.programs.candidates('eat').find((p) => p.roles.self.rig?.includes('quad')));
    expect(e.programs.choose(e, 'eat', { self: 'd', item: 'b' })?.roles.self.rig).toEqual(['quad']);
    expect(e.programs.choose(e, 'eat', { self: 'm', item: 'b' })?.roles.self.rig).toBeUndefined();
    expect(e.programs.choose(e, 'fly', { self: 'm' })).toBeNull();
    expect(e.programs.byHash(programHash(EAT_QUAD))?.verb).toBe('eat');
  });
});

describe('a figure with a v2 act', () => {
  it('parses its programs loudly', () => {
    expect(() => withProgram(fig('toaster'), { click: [{ ...TOAST, steps: [{ op: 'toast' }] } as unknown as Program] })).toThrow(/toaster/);
    const f = withProgram(fig('toaster'), TOASTER_V2);
    expect(f.act?.v2?.click).toHaveLength(3);
    expect(f.act?.v2?.setup).toHaveLength(4);
    // the v1 list stays for whatever still reads it
    expect(f.act?.click).toEqual(fig('toaster').act?.click);
  });
});
