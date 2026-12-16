/**
 * Riding and driving on the client (the steering itself is the engine's, shared/engine/ride.ts). On a horse, a bike,
 * a skateboard or in a car, the walk pad (WASD, Shift to go flat out) goes to the engine as a logged steer input
 * instead of standing the player up, and the camera sees the ride as it is drawn: between logic steps, not a step
 * behind, the first-person eye steadied against the ride's bob, never rolled. Getting on, the view swings round to
 * look where the ride points (so third person is behind it), and while it goes with nobody looking round it eases
 * back there.
 */
import type { Engine } from '../../shared/engine/index';
import type { PlayerState, Vec3 } from '../../shared/types';
import { DEG } from '../../shared/engine/math';
import { playerYawOf } from '../../shared/engine/body';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class RideControl {
  /** Steering last frame (to say so once on getting on). */
  steering = false;
  private eyeY: number | null = null;
  /** Seconds since the player last looked round, and of swinging the view round on getting on. */
  private still = 0;
  private swing = 0;

  /**
   * Each frame, before the engine steps: the pad to what the player rides. `move` is [right, forward] with forward
   * up to 2 past the run ring; `fast` doubles it (Shift). Returns whether the pad steers a ride this frame (then
   * it does not walk, struggle or stand them up).
   */
  input(engine: Engine, move: [number, number], fast: boolean, active: boolean, look: [number, number], dt: number): boolean {
    const on = active && engine.steerable;
    const fwd = fast && move[1] > 0 ? move[1] * 2 : move[1];
    engine.steer(on ? fwd : 0, on ? move[0] : 0);
    if (on && !this.steering) this.swing = 0.8;
    this.steering = on;
    if (!on) {
      this.eyeY = null;
      return false;
    }
    // the view eases round to look the way the ride points: at once on getting on, and once the player has not
    // looked round for a while as it goes (the yaw is the player's own, logged like any look)
    const m = engine.mount!;
    this.still = Math.hypot(look[0], look[1]) > 0.5 ? 0 : this.still + dt;
    if (this.still === 0) this.swing = 0;
    const k = this.swing > 0 ? dt * 6 : this.still > 1.2 && Math.abs(engine.rideSpeed) > 0.5 ? dt * 1.5 : 0;
    this.swing = Math.max(0, this.swing - dt);
    if (k > 0) {
      const p = engine.world.player;
      p.yaw = wrap(p.yaw + wrap(playerYawOf(m) - p.yaw) * Math.min(1, k));
    }
    return true;
  }

  /** The player as the camera sees them while they ride: where the body is drawn and the view turned on with the
   *  ride's drawn heading; null when they ride nothing. */
  view(engine: Engine, p: PlayerState): PlayerState | null {
    const m = engine.mount;
    const b = engine.body;
    if (!m || !b) return null;
    const drawn = engine.world.renderYaw(m) ?? m.yaw ?? 0;
    return { pos: engine.world.renderPos(b), yaw: p.yaw + wrap((drawn - (m.yaw ?? 0)) * DEG), pitch: p.pitch };
  }

  /** The first-person eye on a moving ride: its height eased, so a gait's bob does not shake the view. */
  eye(eye: Vec3, dt: number): Vec3 {
    this.eyeY = this.eyeY === null || Math.abs(this.eyeY - eye[1]) > 0.6 ? eye[1] : this.eyeY + (eye[1] - this.eyeY) * Math.min(1, dt * 10);
    return [eye[0], this.eyeY, eye[2]];
  }
}
