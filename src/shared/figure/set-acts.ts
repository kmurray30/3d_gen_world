/**
 * The MVP set's click acts as v2 `thing` programs (design §3.6, §8.2): written once by scripts/codemod-1c.ts from
 * the v1 lists in the catalog, and the source of these words' acts from then on (edit here; the v1 lists stay for
 * the tools that read them until scale-out). Each word's setup steps run once when a world shows it, and each click
 * runs the next program of its cycle. Every program passes the v2 validator on the stock figure and the five
 * contract variants (tests/unit/set-acts.test.ts).
 */
import type { Program, Step2 } from '../program/schema';
import type { ProgramAct } from './act';

/** A click: one `thing` program, run by the thing it is on. */
const click = (...steps: Step2[]): Program => ({ v: 2, class: 'thing', verb: 'click', roles: { self: {} }, steps });

export const SET_ACTS: Record<string, ProgramAct> = {
  you: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'point', times: 1 }, { op: 'say', id: 'self', text: 'Yes, YOU!', dur: 1.5 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'wink', times: 1 }, { op: 'say', id: 'self', text: "You're awesome.", dur: 1.5 }] },
      ),
    ],
  },
  man: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'wave', times: 1 }, { op: 'say', id: 'self', text: 'Hi there!', dur: 2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'shrug', times: 1 }, { op: 'say', id: 'self', text: 'Dunno.', dur: 2 }] },
      ),
    ],
  },
  woman: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'clap', times: 1 }, { op: 'say', id: 'self', text: 'Bravo!', dur: 2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'dance', times: 1 }, { op: 'say', id: 'self', text: 'La la la!', dur: 2 }] },
      ),
    ],
  },
  boy: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'jump', times: 1 }, { op: 'say', id: 'self', text: 'Whee!', dur: 2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'cheer', times: 1 }, { op: 'say', id: 'self', text: 'Woo-hoo!', dur: 2 }] },
      ),
    ],
  },
  girl: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'tada', times: 1 }, { op: 'say', id: 'self', text: 'Ta-da!', dur: 2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'laugh', times: 1 }, { op: 'say', id: 'self', text: 'Hee hee!', dur: 2 }] },
      ),
    ],
  },
  baby: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armR', rot: [30, 0, 14], dur: 0.3 }, { op: 'pose', id: 'self', part: 'self.foreR', rot: [40, 0, 0], dur: 0.3 }] },
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'laugh', times: 1 }, { op: 'pose', id: 'self', part: 'self.armR', rot: [-50, 0, 0], dur: 0.2 }, { op: 'say', id: 'self', text: 'Hee hee! Goo goo!', dur: 2 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armR', rot: [0, 0, 0], dur: 0.35 }, { op: 'pose', id: 'self', part: 'self.foreR', rot: [0, 0, 0], dur: 0.35 }] },
        { op: 'pose', id: 'self', part: 'self.armR', rot: [10, 0, 0], dur: 0.2 },
        { op: 'pose', id: 'self', part: 'self.armR', rot: [-50, 0, 0], dur: 0.2 },
        { op: 'pose', id: 'self', part: 'self.armR', rot: [0, 0, 0], dur: 0.3 },
      ),
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armR', rot: [30, 0, 14], dur: 0.3 }, { op: 'pose', id: 'self', part: 'self.foreR', rot: [40, 0, 0], dur: 0.3 }] },
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'cry', times: 1 }, { op: 'say', id: 'self', text: 'Waaah!', dur: 2 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armR', rot: [0, 0, 0], dur: 0.35 }, { op: 'pose', id: 'self', part: 'self.foreR', rot: [0, 0, 0], dur: 0.35 }] },
      ),
    ],
  },
  fairy: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.hips', dur: 0.6, move: [0, { v: 0.3626, u: 'h', of: 'self' }, 0] }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, -35, 0], dur: 0.15 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 35, 0], dur: 0.15 }, { op: 'effect', name: 'sparkle', id: 'self', dur: 1.6 }, { op: 'say', id: 'self', text: 'Sprinkle, sparkle!', dur: 1.8 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 0], dur: 0.15 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, 0], dur: 0.15 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.wingL', rot: [0, -35, 0], dur: 0.15 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 35, 0], dur: 0.15 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.hips', dur: 0.6, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 0], dur: 0.2 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, 0], dur: 0.2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 1 }, { op: 'anim', id: 'self', name: 'laugh', times: 1 }, { op: 'say', id: 'self', text: 'Tee-hee-hee!', dur: 1.6 }] },
      ),
    ],
  },
  angel: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.hips', dur: 1, move: [0, { v: 0.228, u: 'h', of: 'self' }, 0] }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, -25, 15], dur: 0.5 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 25, -15], dur: 0.5 }, { op: 'effect', name: 'sparkle', id: 'self', dur: 1.8 }, { op: 'say', id: 'self', text: 'Peace on earth!', dur: 2.2 }] },
        { op: 'wait', dur: 1.2 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.hips', dur: 1, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 0], dur: 0.8 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, 0], dur: 0.8 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'wave', times: 1 }, { op: 'say', id: 'self', text: 'Bless you!', dur: 2 }] },
      ),
    ],
  },
  giant: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 1 }, { op: 'say', id: 'self', text: 'FEE-FI-FO-FUM!', dur: 2.5 }] },
        { op: 'effect', name: 'dust', id: 'self', dur: 2 },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'laugh', times: 1 }, { op: 'say', id: 'self', text: 'HO HO HO! A tiny human!', dur: 2.2 }] },
      ),
    ],
  },
  farmer: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armR', rot: [-15, 0, -112], dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.foreR', rot: [-20, 0, -95], dur: 0.4 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.hat', rot: [-18, 0, 0], dur: 0.35, move: [0, { v: 0.1271, u: 's' }, { v: 0.0282, u: 's' }] }, { op: 'say', id: 'self', text: 'Howdy, neighbour!', dur: 2.2 }] },
        { op: 'wait', dur: 1.3 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.hat', rot: [0, 0, 0], dur: 0.35, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.armR', rot: [0, 0, 0], dur: 0.5 }, { op: 'pose', id: 'self', part: 'self.foreR', rot: [0, 0, 0], dur: 0.5 }] },
      ),
      click(
        { op: 'spawn', ref: 'it', word: 'carrot', at: { rel: 'front', of: 'self', dist: 'close' } },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armL', rot: [6, 0, -32], dur: 0.3 }, { op: 'pose', id: 'self', part: 'self.foreL', rot: [10, 0, 110], dur: 0.3 }] },
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'thumbs_up', times: 1 }, { op: 'say', id: 'self', text: 'Fresh from the field!', dur: 2 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armL', rot: [0, 0, 0], dur: 0.35 }, { op: 'pose', id: 'self', part: 'self.foreL', rot: [0, 0, 0], dur: 0.35 }] },
        { op: 'wait', dur: 1.6 },
        { op: 'remove', id: 'it', how: 'pop' },
      ),
    ],
  },
  blacksmith: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.hot', to: 'on' },
        { op: 'pose', id: 'self', part: 'self.armR', rot: [-150, 0, 5], dur: 0.3 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armR', rot: [-55, 0, 5], dur: 0.15 }, { op: 'effect', name: 'sparkle', id: 'self', dur: 0.6 }, { op: 'say', id: 'self', text: 'Clang! Clang!', dur: 1.8 }] },
        { op: 'pose', id: 'self', part: 'self.armR', rot: [-150, 0, 5], dur: 0.3 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.armR', rot: [-55, 0, 5], dur: 0.15 }, { op: 'effect', name: 'sparkle', id: 'self', dur: 0.6 }] },
        { op: 'pose', id: 'self', part: 'self.armR', rot: [0, 0, 0], dur: 0.4 },
      ),
      click(
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.hot', to: 'off' }, { op: 'effect', name: 'steam', id: 'self', dur: 1.6 }, { op: 'anim', id: 'self', name: 'nod', times: 1 }, { op: 'say', id: 'self', text: 'Hssss! Good, strong steel.', dur: 2 }] },
      ),
    ],
  },
  dolly: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 1 }, { op: 'say', id: 'self', text: 'Mama!', dur: 1.4 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'set', id: 'self', tilt: -70, dur: 0.6 }, { op: 'set', id: 'self', expression: 'sleepy' }, { op: 'say', id: 'self', text: 'Night-night...', dur: 1.6 }] },
        { op: 'wait', dur: 1.2 },
        { op: 'par', do: [{ op: 'set', id: 'self', tilt: 0, dur: 0.6 }, { op: 'set', id: 'self', expression: 'neutral' }] },
      ),
    ],
  },
  dog: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'wag', times: 1 }, { op: 'say', id: 'self', text: 'Woof!', dur: 2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 1 }, { op: 'say', id: 'self', text: 'Arf arf!', dur: 2 }] },
      ),
    ],
  },
  cat: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'look', times: 1 }, { op: 'say', id: 'self', text: 'Meow?', dur: 2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'shake', times: 1 }, { op: 'say', id: 'self', text: 'Mrrrow.', dur: 2 }] },
      ),
    ],
  },
  horse: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'rear', times: 1 }, { op: 'say', id: 'self', text: 'Neigh!', dur: 2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'graze', times: 1 }, { op: 'say', id: 'self', text: '*munch munch*', dur: 2 }] },
      ),
    ],
  },
  tabby: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.jaw', rot: [22, 0, 0], dur: 0.25 }, { op: 'pose', id: 'self', part: 'self.head', rot: [-15, 0, 0], dur: 0.25 }, { op: 'say', id: 'self', text: 'Meow!', dur: 1.4 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.jaw', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.head', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }] },
        { op: 'anim', id: 'self', name: 'wag', times: 1 },
      ),
      click(
        { op: 'spawn', ref: 'mouse', word: 'mouse', at: { rel: 'front', of: 'self', dist: 'near' } },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.body', rot: [6, 0, 0], dur: 0.6, move: [0, { v: -0.172, u: 'h', of: 'self' }, { v: -0.0478, u: 'h', of: 'self' }] }, { op: 'pose', id: 'self', part: 'self.legFL', rot: [-30, 0, 0], dur: 0.6 }, { op: 'pose', id: 'self', part: 'self.legFR', rot: [-30, 0, 0], dur: 0.6 }, { op: 'pose', id: 'self', part: 'self.legBL', rot: [-40, 0, 0], dur: 0.6 }, { op: 'pose', id: 'self', part: 'self.legBR', rot: [-40, 0, 0], dur: 0.6 }, { op: 'pose', id: 'self', part: 'self.neck', rot: [30, 0, 0], dur: 0.6 }] },
        { op: 'pose', id: 'self', part: 'self.tail', rot: [-10, 30, 0], dur: 0.15 },
        { op: 'pose', id: 'self', part: 'self.tail', rot: [-10, -30, 0], dur: 0.15 },
        { op: 'pose', id: 'self', part: 'self.tail', rot: [-10, 30, 0], dur: 0.15 },
        { op: 'pose', id: 'self', part: 'self.tail', rot: [-10, -30, 0], dur: 0.15 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.body', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.legFL', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.legFR', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.legBL', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.legBR', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.neck', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.tail', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }] },
        { op: 'anim', id: 'self', name: 'hop', times: 1 },
        { op: 'par', do: [{ op: 'remove', id: 'mouse', how: 'fly_away' }, { op: 'say', id: 'self', text: 'Mrrp?', dur: 1.2 }] },
      ),
    ],
  },
  dragon: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'roar', times: 1 }, { op: 'say', id: 'self', text: 'ROAR!', dur: 2 }] },
      ),
      click(
        { op: 'anim', id: 'self', name: 'breathe', times: 1 },
        { op: 'effect', name: 'fire', id: 'self', dur: 2 },
      ),
    ],
  },
  duck: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.jaw', rot: [25, 0, 0], dur: 0.12 }, { op: 'say', id: 'self', text: 'Quack quack!', dur: 1.4 }] },
        { op: 'pose', id: 'self', part: 'self.jaw', rot: [0, 0, 0], dur: 0.1 },
        { op: 'pose', id: 'self', part: 'self.jaw', rot: [25, 0, 0], dur: 0.12 },
        { op: 'pose', id: 'self', part: 'self.jaw', rot: [0, 0, 0], dur: 0.1 },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'wobble', times: 2 }, { op: 'effect', name: 'water_spray', id: 'self', dur: 1 }, { op: 'say', id: 'self', text: 'Quack!', dur: 1.2 }] },
      ),
    ],
  },
  butterfly: {
    click: [
      click(
        { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 55], dur: 0.25 },
        { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, -55], dur: 0.25 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 0], dur: 0.45 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, 0], dur: 0.45 }, { op: 'anim', id: 'self', name: 'hop', times: 2 }, { op: 'say', id: 'self', text: '!', dur: 1 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 3 }, { op: 'anim', id: 'self', name: 'spin', times: 1 }, { op: 'say', id: 'self', text: '~', dur: 1.2 }] },
      ),
    ],
  },
  spider: {
    click: [
      click(
        { op: 'spawn', ref: 'web', word: 'cobweb', at: { rel: 'behind', of: 'self', dist: 'touch' } },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, 25, 0], dur: 0.15, delay: 0 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, -25, 0], dur: 0.15, delay: 0 }, { op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, -25, 0], dur: 0.15, delay: 0.15 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, 25, 0], dur: 0.15, delay: 0.15 }, { op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, 25, 0], dur: 0.15, delay: 0.3 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, -25, 0], dur: 0.15, delay: 0.3 }, { op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, -25, 0], dur: 0.15, delay: 0.44999999999999996 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, 25, 0], dur: 0.15, delay: 0.44999999999999996 }, { op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, 0, 0], dur: 0.15, delay: 0.6 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, 0, 0], dur: 0.15, delay: 0.6 }] },
        { op: 'wait', dur: 1.4 },
        { op: 'remove', id: 'web', how: 'fade' },
      ),
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1R1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2R1', rot: [0, -25, 0], dur: 0.12 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1R1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2R1', rot: [0, 25, 0], dur: 0.12 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1R1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2R1', rot: [0, -25, 0], dur: 0.12 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1R1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2R1', rot: [0, 25, 0], dur: 0.12 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1R1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2R1', rot: [0, -25, 0], dur: 0.12 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1R1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2L1', rot: [0, -25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1L1', rot: [0, 25, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2R1', rot: [0, 25, 0], dur: 0.12 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.leg0L1', rot: [0, 0, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1R1', rot: [0, 0, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2L1', rot: [0, 0, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg0R1', rot: [0, 0, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg1L1', rot: [0, 0, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.leg2R1', rot: [0, 0, 0], dur: 0.12 }] },
        { op: 'anim', id: 'self', name: 'hop', times: 1 },
      ),
    ],
  },
  goldfish: {
    click: [
      click(
        { op: 'pose', id: 'self', part: 'self.jaw', rot: [30, 0, 0], dur: 0.15 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.jaw', rot: [0, 0, 0], dur: 0.15 }, { op: 'say', id: 'self', text: 'Blub!', dur: 1 }] },
        { op: 'pose', id: 'self', part: 'self.jaw', rot: [30, 0, 0], dur: 0.15 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.jaw', rot: [0, 0, 0], dur: 0.15 }, { op: 'say', id: 'self', text: 'Blub blub!', dur: 1.2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'spin', times: 1 }, { op: 'say', id: 'self', text: '...', dur: 1.2 }] },
      ),
    ],
  },
  snake: {
    click: [
      click(
        { op: 'say', id: 'self', text: 'Hssssss!', dur: 1.8 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [-20, 0, 0], dur: 0.08, scale: 1.8 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [10, 0, 0], dur: 0.08, scale: 0.6 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [-20, 0, 0], dur: 0.08, scale: 1.8 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [10, 0, 0], dur: 0.08, scale: 0.6 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [-20, 0, 0], dur: 0.08, scale: 1.8 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [10, 0, 0], dur: 0.08, scale: 0.6 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [-20, 0, 0], dur: 0.08, scale: 1.8 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [10, 0, 0], dur: 0.08, scale: 0.6 },
        { op: 'pose', id: 'self', part: 'self.tongue', rot: [0, 0, 0], dur: 0.1, scale: 1 },
      ),
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.seg6', rot: [-18, 0, 0], dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.seg7', rot: [-24, 0, 0], dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.head', rot: [-10, 0, 0], dur: 0.4 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.seg6', rot: [16, 0, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.seg7', rot: [22, 0, 0], dur: 0.12 }, { op: 'pose', id: 'self', part: 'self.head', rot: [26, 0, 0], dur: 0.12 }, { op: 'say', id: 'self', text: '!', dur: 1.5 }] },
        { op: 'wait', dur: 0.3 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.seg6', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.seg7', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.head', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }] },
      ),
    ],
  },
  ladybug: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.shellL', rot: [-30, 0, 40], dur: 0.3 }, { op: 'pose', id: 'self', part: 'self.shellR', rot: [-30, 0, -40], dur: 0.3 }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 0], dur: 0.3, scale: 1 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, 0], dur: 0.3, scale: 1 }] },
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 2 }, { op: 'say', id: 'self', text: 'Bzz!', dur: 1.5 }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 40], dur: 0.08, delay: 0 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, -40], dur: 0.08, delay: 0 }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, -10], dur: 0.08, delay: 0.08 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, 10], dur: 0.08, delay: 0.08 }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 40], dur: 0.08, delay: 0.16 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, -40], dur: 0.08, delay: 0.16 }, { op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 0], dur: 0.08, delay: 0.24 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, 0], dur: 0.08, delay: 0.24 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.wingL', rot: [0, 0, 0], dur: 0.3, scale: 0 }, { op: 'pose', id: 'self', part: 'self.wingR', rot: [0, 0, 0], dur: 0.3, scale: 0 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.shellL', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.shellR', rot: [0, 0, 0], dur: 0.45, move: [0, 0, 0] }] },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'spin', times: 1 }, { op: 'say', id: 'self', text: '!', dur: 1 }] },
      ),
    ],
  },
  toaster: {
    setup: [
      { op: 'spawn', ref: 'a', word: 'slice of bread', at: { rel: 'near', of: 'self', dist: 'close' } },
      { op: 'spawn', ref: 'b', word: 'slice of bread', at: { rel: 'near', of: 'self', dist: 'close' } },
      { op: 'attach', id: 'a', to: 'self', where: 'self.slot2' },
      { op: 'attach', id: 'b', to: 'self', where: 'self.slot' },
    ],
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.lever', to: 'down' },
        { op: 'say', id: 'self', text: 'Tick tick tick...', dur: 2.5 },
        { op: 'wait', dur: 3 },
        { op: 'par', do: [{ op: 'set', id: 'self.slot2', word: 'toast' }, { op: 'set', id: 'self.slot', word: 'toast' }] },
        { op: 'operate', id: 'self', part: 'self.lever', to: 'up' },
        { op: 'par', do: [{ op: 'anim', id: 'self.slot2', name: 'hop', times: 1 }, { op: 'anim', id: 'self.slot', name: 'hop', times: 1 }, { op: 'say', id: 'self', text: 'Ding!', dur: 1.5 }] },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.lever', to: 'down' },
        { op: 'wait', dur: 2.5 },
        { op: 'effect', name: 'smoke', id: 'self', dur: 2 },
        { op: 'par', do: [{ op: 'set', id: 'self.slot2', word: 'burnt toast' }, { op: 'set', id: 'self.slot', word: 'burnt toast' }] },
        { op: 'operate', id: 'self', part: 'self.lever', to: 'up' },
        { op: 'say', id: 'self', text: 'Ding... cough!', dur: 1.5 },
      ),
      click(
        { op: 'par', do: [{ op: 'remove', id: 'self.slot2', how: 'pop' }, { op: 'remove', id: 'self.slot', how: 'pop' }] },
        { op: 'spawn', ref: 'a', word: 'slice of bread', at: { rel: 'near', of: 'self', dist: 'close' } },
        { op: 'spawn', ref: 'b', word: 'slice of bread', at: { rel: 'near', of: 'self', dist: 'close' } },
        { op: 'attach', id: 'a', to: 'self', where: 'self.slot2' },
        { op: 'attach', id: 'b', to: 'self', where: 'self.slot' },
        { op: 'say', id: 'self', text: 'Fresh bread!', dur: 1.5 },
      ),
    ],
  },
  'slice of bread': {
    click: [
      click(
        { op: 'anim', id: 'self', name: 'hop', times: 1 },
      ),
    ],
  },
  toast: {
    click: [
      click(
        { op: 'par', do: [{ op: 'effect', name: 'steam', id: 'self', dur: 1.6 }, { op: 'pose', id: 'self', part: 'self.butter', scale: 0.35, dur: 1.6 }, { op: 'say', id: 'self', text: 'Sizzle...', dur: 1.5 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.butter', scale: 1, dur: 0.3 }, { op: 'anim', id: 'self', name: 'hop', times: 1 }, { op: 'say', id: 'self', text: 'Crunch!', dur: 1.2 }] },
      ),
    ],
  },
  'burnt toast': {
    click: [
      click(
        { op: 'effect', name: 'smoke', id: 'self', dur: 1.5 },
      ),
    ],
  },
  cheese: {
    click: [
      click(
        { op: 'detach', id: 'self', part: 'self.slice', ref: 'slice' },
      ),
      click(
        { op: 'reattach', id: 'self', part: 'self.slice' },
      ),
    ],
  },
  paper: {
    click: [
      click(
        { op: 'par', do: [{ op: 'detach', id: 'self', part: 'self.sheet', ref: 'sheet' }, { op: 'effect', name: 'dust', id: 'self', dur: 0.8 }, { op: 'say', id: 'self', text: 'Flutter...', dur: 1.2 }] },
      ),
      click(
        { op: 'reattach', id: 'self', part: 'self.sheet' },
      ),
    ],
  },
  'smart phone': {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'shake', times: 3 }, { op: 'say', id: 'self', text: 'Bzzz! Ring ring!', dur: 2 }] },
      ),
      click(
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.screen', to: 'off' }, { op: 'pose', id: 'self', part: 'self.apps', scale: 0, dur: 0 }] },
        { op: 'say', id: 'self', text: 'Click.', dur: 1 },
      ),
      click(
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.screen', to: 'on' }, { op: 'pose', id: 'self', part: 'self.apps', scale: 1, dur: 0 }] },
        { op: 'say', id: 'self', text: 'Ding!', dur: 1 },
      ),
    ],
  },
  watermelon: {
    click: [
      click(
        { op: 'pose', id: 'self', part: 'self.melon', rot: [0, 0, 4], dur: 0.1 },
        { op: 'pose', id: 'self', part: 'self.melon', rot: [0, 0, 0], dur: 0.1 },
        { op: 'say', id: 'self', text: 'Thunk thunk!', dur: 1.2 },
      ),
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.slice', scale: 1.1, dur: 0.15 }, { op: 'say', id: 'self', text: 'Crunch!', dur: 1 }] },
        { op: 'pose', id: 'self', part: 'self.slice', scale: 1, dur: 0.15 },
      ),
    ],
  },
  cup: {
    click: [
      click(
        { op: 'set', id: 'self', tilt: -30, dur: 0.4 },
        { op: 'say', id: 'self', text: 'Glug!', dur: 1 },
        { op: 'wait', dur: 0.8 },
        { op: 'set', id: 'self', tilt: 0, dur: 0.4 },
        { op: 'say', id: 'self', text: 'Ahh.', dur: 1 },
      ),
    ],
  },
  ash: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.embers', to: 'on' },
        { op: 'effect', name: 'smoke', id: 'self', dur: 2.5 },
        { op: 'wait', dur: 2 },
        { op: 'operate', id: 'self', part: 'self.embers', to: 'off' },
      ),
      click(
        { op: 'effect', name: 'dust', id: 'self', dur: 1.2 },
        { op: 'say', id: 'self', text: 'Puff!', dur: 1 },
      ),
    ],
  },
  snowball: {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 1 }, { op: 'effect', name: 'snow', id: 'self', dur: 1 }, { op: 'say', id: 'self', text: 'Splat!', dur: 1.2 }] },
      ),
      click(
        { op: 'set', id: 'self', scale: 4, dur: 1.2 },
        { op: 'say', id: 'self', text: 'Roll, roll, roll...', dur: 1.5 },
        { op: 'wait', dur: 1 },
        { op: 'set', id: 'self', scale: 1, dur: 0.6 },
      ),
    ],
  },
  puddle: {
    click: [
      click(
        { op: 'par', do: [{ op: 'effect', name: 'water_spray', id: 'self', dur: 1 }, { op: 'say', id: 'self', text: 'SPLASH!', dur: 1.2 }, { op: 'pose', id: 'self', part: 'self.ripple', scale: 1.8, dur: 0.6 }] },
        { op: 'pose', id: 'self', part: 'self.ripple', scale: 1, dur: 0.4 },
      ),
    ],
  },
  microwave: {
    setup: [
      { op: 'spawn', ref: 'mug', word: 'mug', at: { rel: 'near', of: 'self', dist: 'close' } },
      { op: 'attach', id: 'mug', to: 'self', where: 'self@inside' },
    ],
    click: [
      click(
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.turntable', to: 'on' }, { op: 'operate', id: 'self', part: 'self.light', to: 'on' }, { op: 'operate', id: 'self', part: 'self.display', to: 'on' }] },
        { op: 'say', id: 'self', text: 'Mmmmmm...', dur: 2.5 },
        { op: 'wait', dur: 2.5 },
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.turntable', to: 'off' }, { op: 'operate', id: 'self', part: 'self.light', to: 'off' }] },
        { op: 'say', id: 'self', text: 'Ding!', dur: 1 },
        { op: 'operate', id: 'self', part: 'self.display', to: 'off' },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.door', to: 'open' },
        { op: 'effect', name: 'steam', id: 'self', dur: 1.5 },
        { op: 'wait', dur: 2 },
        { op: 'operate', id: 'self', part: 'self.door', to: 'close' },
      ),
    ],
  },
  refrigerator: {
    click: [
      click(
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.door', to: 'open' }, { op: 'operate', id: 'self', part: 'self.bulb', to: 'on' }] },
        { op: 'say', id: 'self', text: 'Brrr!', dur: 1.5 },
        { op: 'wait', dur: 2.5 },
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.door', to: 'close' }, { op: 'operate', id: 'self', part: 'self.bulb', to: 'off' }] },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.freezer', to: 'out' },
        { op: 'effect', name: 'snow', id: 'self', dur: 1.5 },
        { op: 'wait', dur: 2 },
        { op: 'operate', id: 'self', part: 'self.freezer', to: 'in' },
      ),
    ],
  },
  lamp: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.bulb' },
        { op: 'say', id: 'self', text: 'Click.', dur: 0.8 },
      ),
    ],
  },
  candle: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.flame', to: 'off' },
        { op: 'effect', name: 'smoke', id: 'self', dur: 1.5 },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.flame', to: 'on' },
        { op: 'effect', name: 'sparkle', id: 'self', dur: 0.6 },
      ),
    ],
  },
  lantern: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.flame', to: 'off' },
        { op: 'say', id: 'self', text: 'Fff...', dur: 1 },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.flame', to: 'on' },
        { op: 'pose', id: 'self', part: 'self.handle', rot: [30, 0, 0], dur: 0.3 },
        { op: 'pose', id: 'self', part: 'self.handle', rot: [-20, 0, 0], dur: 0.4 },
        { op: 'pose', id: 'self', part: 'self.handle', rot: [0, 0, 0], dur: 0.3 },
      ),
    ],
  },
  chair: {
    click: [
      click(
        { op: 'spawn', ref: 'sitter', word: 'man', at: { rel: 'near', of: 'self', dist: 'close' } },
        { op: 'attach', id: 'sitter', to: 'self', where: 'self@seat' },
        { op: 'par', do: [{ op: 'anim', id: 'sitter', name: 'thumbs_up', times: 1 }, { op: 'say', id: 'sitter', text: 'Comfy!', dur: 1.8 }] },
        { op: 'wait', dur: 0.8 },
        { op: 'remove', id: 'sitter', how: 'fade' },
      ),
    ],
  },
  bench: {
    click: [
      click(
        { op: 'anim', id: 'self', name: 'wobble', times: 1 },
      ),
      click(
        { op: 'anim', id: 'self', name: 'bounce', times: 1 },
      ),
    ],
  },
  stool: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.seat', to: 'on' },
        { op: 'say', id: 'self', text: 'Squeak, squeak...', dur: 1.5 },
        { op: 'wait', dur: 0.6 },
        { op: 'operate', id: 'self', part: 'self.seat', to: 'off' },
      ),
    ],
  },
  sofa: {
    click: [
      click(
        { op: 'detach', id: 'self', part: 'self.pillow', ref: 'pillow' },
        { op: 'say', id: 'self', text: 'Fwump!', dur: 1.2 },
      ),
      click(
        { op: 'reattach', id: 'self', part: 'self.pillow' },
        { op: 'say', id: 'self', text: 'Puff.', dur: 1 },
      ),
    ],
  },
  rock: {
    click: [
      click(
        { op: 'anim', id: 'self', name: 'wobble', times: 1 },
      ),
      click(
        { op: 'anim', id: 'self', name: 'hop', times: 1 },
        { op: 'effect', name: 'dust', id: 'self', dur: 1 },
      ),
    ],
  },
  'bunk bed': {
    click: [
      click(
        { op: 'spawn', ref: 'kid', word: 'boy', at: { rel: 'near', of: 'self', dist: 'close' } },
        { op: 'attach', id: 'kid', to: 'self', where: 'self.top' },
        { op: 'par', do: [{ op: 'anim', id: 'kid', name: 'arms_up', times: 1 }, { op: 'say', id: 'kid', text: 'Top bunk is mine!', dur: 2 }] },
        { op: 'wait', dur: 0.8 },
        { op: 'remove', id: 'kid', how: 'fade' },
      ),
    ],
  },
  door: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.door', to: 'open' },
        { op: 'say', id: 'self', text: 'Creak...', dur: 1.5 },
        { op: 'wait', dur: 2 },
        { op: 'operate', id: 'self', part: 'self.door', to: 'close' },
        { op: 'say', id: 'self', text: 'Thud.', dur: 1 },
      ),
      click(
        { op: 'pose', id: 'self', part: 'self.knocker', rot: [-30, 0, 0], dur: 0.15 },
        { op: 'pose', id: 'self', part: 'self.knocker', rot: [0, 0, 0], dur: 0.1 },
        { op: 'pose', id: 'self', part: 'self.knocker', rot: [-30, 0, 0], dur: 0.15 },
        { op: 'pose', id: 'self', part: 'self.knocker', rot: [0, 0, 0], dur: 0.1 },
        { op: 'say', id: 'self', text: 'Knock knock!', dur: 1.5 },
      ),
    ],
  },
  'wooden gate': {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.door', to: 'open' },
        { op: 'say', id: 'self', text: 'Creeeak!', dur: 1.2 },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.door', to: 'close' },
        { op: 'say', id: 'self', text: 'Clack!', dur: 1 },
      ),
    ],
  },
  'steel gate': {
    click: [
      click(
        { op: 'operate', id: 'self', part: ['self.gateL', 'self.gateR'], to: 'open' },
        { op: 'say', id: 'self', text: 'Creeeeak...', dur: 1.8 },
      ),
      click(
        { op: 'operate', id: 'self', part: ['self.gateL', 'self.gateR'], to: 'close' },
        { op: 'say', id: 'self', text: 'CLANG!', dur: 1.2 },
      ),
    ],
  },
  'french doors': {
    click: [
      click(
        { op: 'operate', id: 'self', part: ['self.doorL', 'self.doorR'], to: 'open' },
        { op: 'say', id: 'self', text: 'Creak...', dur: 1 },
      ),
      click(
        { op: 'operate', id: 'self', part: ['self.doorL', 'self.doorR'], to: 'close' },
        { op: 'say', id: 'self', text: 'Click.', dur: 1 },
      ),
    ],
  },
  dresser: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.drawer4', to: 'out' },
        { op: 'wait', dur: 1.5 },
        { op: 'operate', id: 'self', part: 'self.drawer4', to: 'in' },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.drawer2', to: 'out' },
        { op: 'wait', dur: 1.5 },
        { op: 'operate', id: 'self', part: 'self.drawer2', to: 'in' },
      ),
    ],
  },
  mailbox: {
    setup: [
      { op: 'spawn', ref: 'mail', word: 'letter', at: { rel: 'near', of: 'self', dist: 'close' } },
      { op: 'attach', id: 'mail', to: 'self', where: 'self@inside' },
    ],
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.door', to: 'open' },
        { op: 'operate', id: 'self', part: 'self.flag', to: 'on' },
        { op: 'say', id: 'self', text: 'Clunk!', dur: 1 },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.door', to: 'close' },
        { op: 'operate', id: 'self', part: 'self.flag', to: 'off' },
      ),
    ],
  },
  laptop: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.screen', to: 'off' },
        { op: 'operate', id: 'self', part: 'self.lid', to: 'close' },
        { op: 'say', id: 'self', text: 'Click.', dur: 1 },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.lid', to: 'open' },
        { op: 'operate', id: 'self', part: 'self.screen', to: 'on' },
        { op: 'say', id: 'self', text: 'Bing!', dur: 1 },
      ),
    ],
  },
  package: {
    click: [
      click(
        { op: 'operate', id: 'self', part: ['self.flapF', 'self.flapB'], to: 'open' },
        { op: 'spawn', ref: 'gift', word: 'teddy bear', at: { rel: 'on', of: 'self', dist: 'touch' } },
        { op: 'par', do: [{ op: 'anim', id: 'gift', name: 'hop', times: 1 }, { op: 'effect', name: 'sparkle', id: 'self', dur: 1.2 }] },
      ),
      click(
        { op: 'remove', id: 'gift', how: 'sink' },
        { op: 'operate', id: 'self', part: ['self.flapF', 'self.flapB'], to: 'close' },
      ),
    ],
  },
  trapdoor: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.hatch', to: 'open' },
        { op: 'say', id: 'self', text: 'Creeeak...', dur: 1.6 },
        { op: 'wait', dur: 2.2 },
        { op: 'operate', id: 'self', part: 'self.hatch', to: 'close' },
        { op: 'say', id: 'self', text: 'Thud!', dur: 1 },
      ),
    ],
  },
  'photo booth': {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.curtain', to: 'on' },
        { op: 'say', id: 'self', text: 'Smile!', dur: 1 },
        { op: 'operate', id: 'self', part: 'self.flash', to: 'on' },
        { op: 'operate', id: 'self', part: 'self.flash', to: 'off' },
        { op: 'wait', dur: 0.3 },
        { op: 'operate', id: 'self', part: 'self.flash', to: 'on' },
        { op: 'operate', id: 'self', part: 'self.flash', to: 'off' },
        { op: 'wait', dur: 0.3 },
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.flash', to: 'on' }, { op: 'say', id: 'self', text: 'Flash!', dur: 0.8 }] },
        { op: 'operate', id: 'self', part: 'self.flash', to: 'off' },
        { op: 'pose', id: 'self', part: 'self.strip', scale: 1, dur: 0.8 },
        { op: 'operate', id: 'self', part: 'self.curtain', to: 'off' },
      ),
      click(
        { op: 'pose', id: 'self', part: 'self.strip', scale: 0, dur: 0.3 },
        { op: 'say', id: 'self', text: 'Whirr.', dur: 1 },
      ),
    ],
  },
  'leather jacket': {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.zip', to: 'up' },
        { op: 'say', id: 'self', text: 'Zzzip!', dur: 1 },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.zip', to: 'down' },
        { op: 'say', id: 'self', text: 'Zzzip!', dur: 1 },
      ),
    ],
  },
  'box of chocolates': {
    click: [
      click(
        { op: 'detach', id: 'self', part: 'self.truffle', ref: 'bonbon' },
        { op: 'effect', name: 'hearts', id: 'self', dur: 1.5 },
      ),
      click(
        { op: 'reattach', id: 'self', part: 'self.truffle' },
        { op: 'operate', id: 'self', part: 'self.lid' },
        { op: 'wait', dur: 1.5 },
        { op: 'operate', id: 'self', part: 'self.lid' },
      ),
    ],
  },
  camcorder: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.screen', to: 'open' },
        { op: 'operate', id: 'self', part: 'self.rec', to: 'on' },
        { op: 'say', id: 'self', text: 'Recording...', dur: 1.5 },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.rec', to: 'off' },
        { op: 'operate', id: 'self', part: 'self.screen', to: 'close' },
      ),
    ],
  },
  'light switch': {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.rocker' },
        { op: 'operate', id: 'self', part: 'self.pilot' },
        { op: 'say', id: 'self', text: 'Click!', dur: 0.8 },
      ),
    ],
  },
  lever: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.lever', rot: [0, 0, 11], dur: 0.6 }, { op: 'pose', id: 'self', part: 'self.stone', rot: [0, 0, -6], dur: 0.6 }, { op: 'say', id: 'self', text: 'Heave!', dur: 1.2 }] },
        { op: 'wait', dur: 0.8 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.lever', rot: [0, 0, 0], dur: 0.3 }, { op: 'pose', id: 'self', part: 'self.stone', rot: [0, 0, 0], dur: 0.3 }] },
        { op: 'par', do: [{ op: 'effect', name: 'dust', id: 'self', dur: 0.6 }, { op: 'say', id: 'self', text: 'Thud.', dur: 0.8 }] },
      ),
    ],
  },
  'door knob': {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.knob', rot: [0, 0, -60], dur: 0.3 }, { op: 'operate', id: 'self', part: 'self.latch', to: 'in' }] },
        { op: 'say', id: 'self', text: 'Click!', dur: 1 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.knob', rot: [0, 0, 0], dur: 0.3 }, { op: 'operate', id: 'self', part: 'self.latch', to: 'out' }] },
      ),
    ],
  },
  'button (mechanical)': {
    click: [
      click(
        { op: 'pose', id: 'self', part: 'self.cap', dur: 0.1, move: { to: 'self.cyl1', off: [0, { v: 0.0182, u: 's' }, 0] } },
        { op: 'par', do: [{ op: 'say', id: 'self', text: 'Click!', dur: 1 }, { op: 'effect', name: 'sparkle', id: 'self', dur: 0.6 }] },
        { op: 'pose', id: 'self', part: 'self.cap', dur: 0.15, move: [0, 0, 0] },
      ),
    ],
  },
  car: {
    click: [
      click(
        { op: 'operate', id: 'self', part: ['self.light1', 'self.light2'], to: 'on' },
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'shake', times: 1 }, { op: 'say', id: 'self', text: 'Honk honk!', dur: 1.5 }] },
        { op: 'operate', id: 'self', part: ['self.light1', 'self.light2'], to: 'off' },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.door', to: 'open' },
        { op: 'say', id: 'self', text: 'Click!', dur: 1 },
        { op: 'wait', dur: 2 },
        { op: 'operate', id: 'self', part: 'self.door', to: 'close' },
      ),
    ],
  },
  'kick scooter': {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.deck', dur: 1, move: [0, 0, { v: 1.2766, u: 'h', of: 'self' }] }, { op: 'pose', id: 'self', part: 'self.wheelF', rot: [980, 0, 0], dur: 1, move: [0, 0, { v: 1.2766, u: 'h', of: 'self' }] }, { op: 'pose', id: 'self', part: 'self.wheelB', rot: [980, 0, 0], dur: 1, move: [0, 0, { v: 1.2766, u: 'h', of: 'self' }] }, { op: 'say', id: 'self', text: 'Whirr!', dur: 1 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.deck', dur: 1, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.wheelF', rot: [0, 0, 0], dur: 1, move: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.wheelB', rot: [0, 0, 0], dur: 1, move: [0, 0, 0] }] },
      ),
    ],
  },
  scooter: {
    click: [
      click(
        { op: 'move', id: 'self', to: { rel: 'left', of: 'self', dist: 'close' }, speed: 'walk', style: 'slide' },
        { op: 'say', id: 'self', text: 'Whee!', dur: 1 },
        { op: 'move', id: 'self', to: { rel: 'right', of: 'self', dist: 'close' }, speed: 'walk', style: 'slide' },
      ),
    ],
  },
  'hoverboard (real)': {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.leds', to: 'on' },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.wheelL', spin: [720, 0, 0] }, { op: 'pose', id: 'self', part: 'self.wheelR', spin: [720, 0, 0] }, { op: 'say', id: 'self', text: 'Whirrr!', dur: 1.5 }] },
        { op: 'wait', dur: 1.5 },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.wheelL', spin: [0, 0, 0] }, { op: 'pose', id: 'self', part: 'self.wheelR', spin: [0, 0, 0] }] },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.leds', to: 'off' },
      ),
    ],
  },
  'hoverboard (sci-fi)': {
    click: [
      click(
        { op: 'pose', id: 'self', part: 'self.board', dur: 0.5, move: [0, { v: 0.7593, u: 'h', of: 'self' }, 0] },
        { op: 'effect', name: 'sparkle', id: 'self', dur: 1.5 },
        { op: 'pose', id: 'self', part: 'self.board', dur: 0.5, move: [0, { v: 0.2025, u: 'h', of: 'self' }, 0] },
        { op: 'pose', id: 'self', part: 'self.board', rot: [0, 0, 5], dur: 0.5, move: [0, { v: 0.6074, u: 'h', of: 'self' }, 0] },
        { op: 'pose', id: 'self', part: 'self.board', rot: [0, 0, 0], dur: 0.5, move: [0, 0, 0] },
      ),
    ],
  },
  skateboard: {
    click: [
      click(
        { op: 'pose', id: 'self', part: 'self.board', rot: [90, 0, 0], dur: 0.35, move: [0, { v: 0.0844, u: 'h', of: 'self' }, 0] },
        { op: 'say', id: 'self', text: 'Clack!', dur: 1 },
      ),
      click(
        { op: 'pose', id: 'self', part: 'self.board', rot: [0, 0, 0], dur: 0.3, move: [0, 0, 0] },
        { op: 'say', id: 'self', text: 'Pop!', dur: 0.8 },
      ),
    ],
  },
  biplane: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.propeller', to: 'on' },
        { op: 'par', do: [{ op: 'say', id: 'self', text: 'Vrrrrm!', dur: 2 }, { op: 'effect', name: 'smoke', id: 'self', dur: 1 }] },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.propeller', to: 'off' },
        { op: 'say', id: 'self', text: 'Phut phut...', dur: 1.5 },
      ),
    ],
  },
  'dump truck': {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.bed', to: 'open' },
        { op: 'par', do: [{ op: 'effect', name: 'dust', id: 'self', dur: 2.5 }, { op: 'say', id: 'self', text: 'Rumble... whoosh!', dur: 2 }] },
        { op: 'wait', dur: 1.5 },
        { op: 'operate', id: 'self', part: 'self.bed', to: 'close' },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.door', to: 'open' },
        { op: 'say', id: 'self', text: 'Beep! Beep! Beep!', dur: 1.8 },
        { op: 'wait', dur: 1 },
        { op: 'operate', id: 'self', part: 'self.door', to: 'close' },
      ),
    ],
  },
  'pool table': {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.cueball', dur: 0.6, move: [{ v: -19.2982, u: 's' }, 0, 0] }, { op: 'say', id: 'self', text: 'Clack!', dur: 1 }] },
        { op: 'say', id: 'self', text: '...plop!', dur: 1 },
        { op: 'pose', id: 'self', part: 'self.cueball', dur: 0.6, move: [0, 0, 0] },
      ),
    ],
  },
  'declaration of independence': {
    click: [
      click(
        { op: 'pose', id: 'self', part: 'self.quill', dur: 0.4, move: [{ v: -0.9543, u: 's' }, { v: -0.0763, u: 's' }, { v: -0.1527, u: 's' }] },
        { op: 'pose', id: 'self', part: 'self.quill', dur: 0.25, move: [{ v: -0.5726, u: 's' }, 0, { v: -0.1527, u: 's' }] },
        { op: 'pose', id: 'self', part: 'self.quill', dur: 0.25, move: [{ v: -0.3054, u: 's' }, { v: -0.0763, u: 's' }, { v: -0.1527, u: 's' }] },
        { op: 'say', id: 'self', text: 'Scritch, scratch!', dur: 1.5 },
        { op: 'pose', id: 'self', part: 'self.quill', dur: 0.4, move: [0, 0, 0] },
      ),
    ],
  },
  bottle: {
    click: [
      click(
        { op: 'detach', id: 'self', part: 'self.cork', ref: 'cork' },
        { op: 'say', id: 'self', text: 'Pop!', dur: 1 },
      ),
      click(
        { op: 'reattach', id: 'self', part: 'self.cork' },
      ),
    ],
  },
  'tennis ball': {
    click: [
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'bounce', times: 2 }, { op: 'say', id: 'self', text: 'Thok!', dur: 0.8 }] },
      ),
      click(
        { op: 'anim', id: 'self', name: 'spin', times: 1 },
      ),
    ],
  },
  football: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.ball', rot: [360, 0, 0], dur: 0.5, move: [0, { v: 3.6192, u: 'h', of: 'self' }, 0] }, { op: 'say', id: 'self', text: 'Boing!', dur: 1 }] },
        { op: 'pose', id: 'self', part: 'self.ball', rot: [0, 0, 0], dur: 0.4, move: [0, 0, 0] },
        { op: 'anim', id: 'self', name: 'bounce', times: 2 },
      ),
    ],
  },
  tree: {
    click: [
      click(
        { op: 'anim', id: 'self', name: 'shake', times: 1 },
        { op: 'spawn', ref: 'fruit', word: 'apple', at: { rel: 'near', of: 'self', dist: 'close' } },
        { op: 'wait', dur: 3 },
        { op: 'remove', id: 'fruit', how: 'fade' },
      ),
      click(
        { op: 'anim', id: 'self', name: 'wobble', times: 1 },
        { op: 'effect', name: 'sparkle', id: 'self', dur: 1.5 },
      ),
    ],
  },
  bucket: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.handle', to: 'up' },
        { op: 'par', do: [{ op: 'effect', name: 'water_spray', id: 'self', dur: 1.2 }, { op: 'say', id: 'self', text: 'Slosh!', dur: 1.2 }] },
        { op: 'wait', dur: 0.8 },
        { op: 'operate', id: 'self', part: 'self.handle', to: 'down' },
      ),
    ],
  },
  magnet: {
    click: [
      click(
        { op: 'spawn', ref: 'n', word: 'nail', at: { rel: 'front', of: 'self', dist: 'near' } },
        { op: 'move', id: 'n', to: { rel: 'near', of: 'self', dist: 'touch' }, speed: 'run', style: 'slide' },
        { op: 'say', id: 'self', text: 'Clink!', dur: 1 },
        { op: 'wait', dur: 1 },
        { op: 'remove', id: 'n', how: 'fade' },
      ),
    ],
  },
  nail: {
    click: [
      click(
        { op: 'operate', id: 'self', part: 'self.nail', to: 'down' },
        { op: 'say', id: 'self', text: 'Tink! Tink! Tonk!', dur: 1.2 },
      ),
      click(
        { op: 'operate', id: 'self', part: 'self.nail', to: 'up' },
        { op: 'say', id: 'self', text: 'Creak', dur: 0.8 },
      ),
    ],
  },
  sword: {
    click: [
      click(
        { op: 'anim', id: 'self', name: 'spin', times: 1 },
        { op: 'effect', name: 'sparkle', id: 'self', dur: 1 },
      ),
      click(
        { op: 'anim', id: 'self', name: 'pulse', times: 1 },
      ),
    ],
  },
  'piggy bank': {
    click: [
      click(
        { op: 'spawn', ref: 'coin', word: 'nickel', at: { rel: 'front', of: 'self', dist: 'touch' } },
        { op: 'attach', id: 'coin', to: 'self', where: 'self@slot' },
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 1 }, { op: 'say', id: 'self', text: 'Clink!', dur: 1 }] },
        { op: 'remove', id: 'coin', how: 'sink' },
      ),
      click(
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'shake', times: 1 }, { op: 'say', id: 'self', text: 'Jingle jingle!', dur: 1.5 }] },
      ),
    ],
  },
  hat: {
    click: [
      click(
        { op: 'pose', id: 'self', part: 'self.hat', rot: [-15, 0, 0], dur: 0.3, move: [0, { v: 0.5606, u: 'h', of: 'self' }, 0] },
        { op: 'pose', id: 'self', part: 'self.hat', rot: [0, 0, 0], dur: 0.3, move: [0, 0, 0] },
        { op: 'anim', id: 'self', name: 'hop', times: 1 },
      ),
    ],
  },
  house: {
    click: [
      click(
        { op: 'anim', id: 'self', name: 'pulse', times: 1 },
        { op: 'effect', name: 'smoke', id: 'self', dur: 3 },
      ),
      click(
        { op: 'anim', id: 'self', name: 'wobble', times: 1 },
        { op: 'effect', name: 'sparkle', id: 'self', dur: 1.5 },
      ),
    ],
  },
  well: {
    click: [
      click(
        { op: 'anim', id: 'self', name: 'wobble', times: 1 },
        { op: 'effect', name: 'water_spray', id: 'self', dur: 1.5 },
      ),
      click(
        { op: 'effect', name: 'sparkle', id: 'self', dur: 1.5 },
      ),
    ],
  },
  lamppost: {
    click: [
      click(
        { op: 'anim', id: 'self', name: 'pulse', times: 1 },
        { op: 'effect', name: 'sparkle', id: 'self', dur: 2 },
      ),
      click(
        { op: 'anim', id: 'self', name: 'wobble', times: 1 },
      ),
    ],
  },
  wall: {
    click: [
      click(
        { op: 'say', id: 'self', text: 'Clunk!', dur: 1 },
        { op: 'detach', id: 'self', part: 'self.brick', ref: 'brick' },
      ),
      click(
        { op: 'reattach', id: 'self', part: 'self.brick' },
        { op: 'say', id: 'self', text: 'Scrape!', dur: 1 },
      ),
    ],
  },
  fountain: {
    click: [
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.jet', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall0', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall1', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall2', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall3', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall4', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall5', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall6', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall7', scale: 0, dur: 0.4 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.drip0', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip1', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip2', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip3', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip4', scale: 0, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip5', scale: 0, dur: 0.4 }] },
        { op: 'say', id: 'self', text: 'Gurgle...', dur: 1.5 },
      ),
      click(
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.jet', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall0', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall1', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall2', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall3', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall4', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall5', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall6', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.fall7', scale: 1, dur: 0.4 }] },
        { op: 'par', do: [{ op: 'pose', id: 'self', part: 'self.drip0', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip1', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip2', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip3', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip4', scale: 1, dur: 0.4 }, { op: 'pose', id: 'self', part: 'self.drip5', scale: 1, dur: 0.4 }] },
        { op: 'par', do: [{ op: 'effect', name: 'water_spray', id: 'self', dur: 2 }, { op: 'say', id: 'self', text: 'Splish splash!', dur: 1.5 }] },
      ),
    ],
  },
  store: {
    click: [
      click(
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.door', to: 'open' }, { op: 'operate', id: 'self', part: 'self.open', to: 'on' }] },
        { op: 'say', id: 'self', text: 'Ding-a-ling!', dur: 1.8 },
        { op: 'wait', dur: 2.5 },
        { op: 'operate', id: 'self', part: 'self.door', to: 'close' },
      ),
      click(
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.open', to: 'off' }, { op: 'operate', id: 'self', part: 'self.window', to: 'on' }, { op: 'operate', id: 'self', part: 'self.windowB', to: 'on' }] },
        { op: 'effect', name: 'sparkle', id: 'self', dur: 1 },
        { op: 'wait', dur: 2 },
        { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self.window', to: 'off' }, { op: 'operate', id: 'self', part: 'self.windowB', to: 'off' }] },
      ),
    ],
  },
};
