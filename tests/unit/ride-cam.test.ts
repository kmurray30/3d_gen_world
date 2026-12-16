/**
 * First person in the player's body (client/app/ride-cam.ts): the view stays calm while a command moves the body.
 */
import { describe, expect, it } from 'vitest';
import { AUTO_PITCH, LOOK_PITCH, RideCam, YAW_RATE, rideEye, type RideFrame } from '../../src/client/app/ride-cam';
import { PLAYER_EYE_HEIGHT, type Vec3 } from '../../src/shared/types';

const frame = (o: Partial<RideFrame> = {}): RideFrame => ({ root: [0, 0, 0], eye: [0, 1.38, 0], heightM: 1.5, seated: false, facing: 0, reach: null, ground: 0, ceiling: Infinity, ...o });
const ride = (pos: Vec3 = [0, PLAYER_EYE_HEIGHT, 0], yaw = 0, pitch = 0) => {
  const r = new RideCam();
  r.start(pos, yaw, pitch);
  return r;
};

describe('the view in the body a command moves', () => {
  it('stands at the player eye height over the feet, whatever the head does (a stoop, a bow, a lean)', () => {
    const r = ride();
    for (let i = 0; i < 60; i++) r.update(1 / 60, frame({ eye: [0.4, 0.9 + 0.2 * Math.sin(i), 0.3] }));
    expect(r.pose.pos[0]).toBeCloseTo(0, 6);
    expect(r.pose.pos[1]).toBeCloseTo(PLAYER_EYE_HEIGHT, 6);
    expect(rideEye(frame({ root: [1, 0.5, 2] }))).toEqual([1, 0.5 + PLAYER_EYE_HEIGHT, 2]);
  });

  it('turns toward where the body faces no faster than YAW_RATE, and not at all once the player looks round', () => {
    const r = ride();
    let last = r.pose.yaw;
    for (let i = 0; i < 30; i++) {
      r.update(1 / 30, frame({ facing: Math.PI }));
      expect(Math.abs(r.pose.yaw - last)).toBeLessThanOrEqual(YAW_RATE / 30 + 1e-9);
      last = r.pose.yaw;
    }
    // after a second it has turned some of the way, not all of it
    expect(Math.abs(r.pose.yaw)).toBeGreaterThan(0.5);
    expect(Math.abs(r.pose.yaw)).toBeLessThan(Math.PI - 0.5);
    r.look(0.2, 0);
    const mine = r.pose.yaw;
    for (let i = 0; i < 60; i++) r.update(1 / 30, frame({ facing: Math.PI }));
    expect(r.pose.yaw).toBeCloseTo(mine, 9);
    expect(r.looked).toBe(true);
  });

  it('tilts toward a reaching hand within a small range, and the player may look anywhere within the limit', () => {
    const r = ride();
    for (let i = 0; i < 120; i++) r.update(1 / 30, frame({ reach: -1.4 }));
    expect(r.pose.pitch).toBeCloseTo(AUTO_PITCH[0], 2);
    for (let i = 0; i < 120; i++) r.update(1 / 30, frame({ reach: 1 }));
    expect(r.pose.pitch).toBeCloseTo(AUTO_PITCH[1], 2);
    r.look(0, -5);
    expect(r.pose.pitch).toBeCloseTo(-LOOK_PITCH, 9);
  });

  it('eases down onto a seat instead of jumping, and seated it rides the real eye, no higher than half the body', () => {
    const r = ride();
    const seat = frame({ seated: true, root: [0.3, 0.45, 0], eye: [0.32, 1.2, 0.05] });
    r.update(1 / 60, seat);
    expect(r.pose.pos[1]).toBeGreaterThan(1.4);
    for (let i = 0; i < 180; i++) r.update(1 / 60, seat);
    expect(r.pose.pos[1]).toBeCloseTo(1.2, 2);
    expect(r.pose.pos[0]).toBeCloseTo(0.32, 2);
    expect(rideEye({ ...seat, eye: [0.32, 2.5, 0] })[1]).toBeCloseTo(0.45 + 0.75, 6);
  });

  it('never goes into what hangs over it, nor under the ground; a body put far off takes the eye at once', () => {
    const r = ride([0, 1.6, 0]);
    r.update(1 / 60, frame({ seated: true, root: [0, 0.55, 0], eye: [0, 1.3, 0], ceiling: 1.2 }));
    expect(r.pose.pos[1]).toBeLessThanOrEqual(1.2 - 0.1);
    r.update(1 / 60, frame({ root: [0, -3, 0], ground: 0 }));
    expect(r.pose.pos[1]).toBeGreaterThanOrEqual(0.3);
    r.update(1 / 60, frame({ root: [10, 0, 0] }));
    expect(r.pose.pos).toEqual([10, PLAYER_EYE_HEIGHT, 0]);
  });
});
