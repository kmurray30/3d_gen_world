import type { World } from '../types';
import { Engine } from './index';

/**
 * Run every thing's act setup once, headless, on the fixed step: the bread a toaster is shown with, the mug in the
 * microwave, the letter in the mailbox (a built world is stored with them in place). What a setup made is marked
 * `state.setup`, and everything the world started with `state.stay`, so a town's own things can be told apart.
 */
export function withSetups<W extends World>(world: W): W {
  const engine = new Engine(world);
  engine.fixedStep = true;
  engine.idle.enabled = false;
  let setups = 0;
  for (const e of world.entities) if (!e.structure && engine.setupAct(e.id)) setups++;
  if (!setups) return world;
  for (let t = 0; t < 6; t += 0.1) engine.update(0.1);
  const out = { ...world, ...engine.world.toWorld() } as W;
  const before = new Set(world.entities.map((e) => e.id));
  for (const e of out.entities) {
    if (e.structure) continue;
    e.state.stay = true;
    if (!before.has(e.id)) e.state.setup = true;
  }
  return out;
}
