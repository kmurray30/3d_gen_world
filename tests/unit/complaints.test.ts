/**
 * Complaints from playing, as tests (design "As built (fuzz, budgets and costs, minds)"). Most already have one
 * where the thing is built; the two here had none: the camera swinging while the player does things, and the
 * third-person avatar carrying things with its arms hanging down.
 *
 *   NPCs walking through tables ............ approach.test.ts (walks round it or does it from their own side)
 *   the camera swinging in player actions .. here
 *   a "clone" on clicking the bunk bed ...... player-body.test.ts (no boy who looks just like them)
 *   cheese put ON the microwave ............. item-actions.test.ts (puts food IN a microwave, never on it)
 *   toast that cannot come out .............. item-actions.test.ts (takes the toast out of the toaster)
 *   a magnet that does not pull ............. item-actions.test.ts (a held magnet pulls metal things)
 *   a sword with no attack .................. item-actions.test.ts, swing.test.ts (Swing sword)
 *   a ride that cannot be steered ........... ride.test.ts
 *   things turning to face the viewer ....... acts.test.ts (a click never turns it to the player; never tracks the camera)
 *   third-person arms down when holding ..... here
 */
import { describe, expect, it } from 'vitest';
import { CameraRig } from '../../src/client/app/camera';
import { carryPose } from '../../src/shared/engine/ik';
import { planActions, runAction, type ActionSlot } from '../../src/shared/engine/player-actions';
import { limbsOf, pointOf, upperJoint, type BodyPose } from '../../src/shared/figure/limbs';
import type { Vec3 } from '../../src/shared/types';
import { fig, run, thing, world } from './program-helpers';

describe('complaints', () => {
  it('the camera holds still while the player picks up, hits with and throws things (first and third person)', () => {
    const e = world(thing('b', 'ball', [0.6, 0, 5.2]), thing('s', 'sword', [-0.5, 0, 5.3]), thing('m', 'man', [0, 0, 3.6]), thing('t', 'table', [1.8, 0, 4.4]));
    e.world.player.pos = [0, 0, 6];
    e.world.player.yaw = 0;
    e.world.player.pitch = -0.2;
    for (const mode of ['third', 'first'] as const) {
      const rig = new CameraRig();
      rig.setMode(mode, e.world.player);
      // settle where it starts
      for (let i = 0; i < 60; i++) rig.update(1 / 30, e.world.player, [0, 0], 0.003, { move: [0, 0], up: 0, fast: false });
      const at = { pos: [...rig.pose.pos] as Vec3, yaw: rig.pose.yaw, pitch: rig.pose.pitch };
      const press = (target: string | null, slot: ActionSlot) => {
        const a = planActions(e, target)[slot];
        if (!a?.run || a.disabled) return false;
        runAction(e, a.run);
        for (let t = 0; t < 4; t += 1 / 30) {
          run(e, 1 / 30);
          const p = rig.update(1 / 30, e.world.player, [0, 0], 0.003, { move: [0, 0], up: 0, fast: false });
          expect(p.yaw).toBe(at.yaw);
          expect(p.pitch).toBe(at.pitch);
          expect(Math.hypot(p.pos[0] - at.pos[0], p.pos[1] - at.pos[1], p.pos[2] - at.pos[2])).toBeLessThan(0.01);
        }
        return true;
      };
      // the sword: picked up, swung at the man, put down again; the ball: picked up and thrown at the table
      expect(press('s', 'hold')).toBe(true);
      expect(press('m', 'use')).toBe(true);
      press(null, 'hold');
      if (e.world.player.held) e.release('drop');
      run(e, 1);
      expect(press('b', 'hold')).toBe(true);
      press('t', 'extra');
      run(e, 2);
      // back where it began for the next view
      e.world.player.pos = [0, 0, 6];
    }
  });

  it('the third-person avatar carries things in its hands in front of it, never with its arms hanging down', () => {
    const man = fig('man');
    const arms = limbsOf(man).arms;
    const rest: BodyPose = { j: {}, t: {}, root: [0, 0, 0], rootRot: [0, 0, 0] };
    const hand = (pose: BodyPose, side: 'L' | 'R') => pointOf(man, pose, arms[side]!.end, [0, 0, 0]);
    const shoulderR = upperJoint(man, arms.R!, rest);
    const shoulderL = upperJoint(man, arms.L!, rest);
    const restR = hand(rest, 'R');
    const span = Math.abs(shoulderL[0] - shoulderR[0]);
    // a mug in the right hand: raised from where the arm hangs, and out in front of the body
    const small = carryPose(man, span * 0.2, span * 0.2)!;
    expect(small.both).toBe(false);
    const r = hand(small.pose, 'R');
    expect(r[1] - restR[1]).toBeGreaterThan(span * 0.2);
    expect(r[2] - restR[2]).toBeGreaterThan(span * 0.3);
    // a box wider than the chest: both hands either side of it, at the chest, in front
    const big = carryPose(man, span * 1.4, span * 0.8)!;
    expect(big.both).toBe(true);
    for (const side of ['L', 'R'] as const) {
      const h = hand(big.pose, side);
      expect(h[1] - restR[1]).toBeGreaterThan(span * 0.5);
      expect(h[2] - restR[2]).toBeGreaterThan(span * 0.3);
    }
    expect(Math.abs(hand(big.pose, 'L')[0] - hand(big.pose, 'R')[0])).toBeGreaterThan(span * 1.1);
    // heavy, though small: both arms too
    expect(carryPose(man, span * 0.3, span * 0.3, true)!.both).toBe(true);
  });
});
