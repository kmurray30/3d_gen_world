/**
 * The action buttons: five one-tap actions on what the player looks at and what they carry, so the everyday ones
 * (pick it up, put it in the toaster, eat it) need no typing. Each button has one fixed place in the column and one
 * fixed purpose (universal rule 21), and all five are always there: one with nothing to do right now is greyed out
 * where it stands (on a phone, just its round icon, so it takes no more of the view than it must), never hidden and
 * never moved, so a thumb finds the same thing in the same place every time. The buttons themselves are dumb: `set`
 * gives each its label, and a press calls back with which one. What each does is worked out by `planActions`
 * (shared/engine/player-actions.ts), top to bottom:
 *
 *  - evil (Z): mischief, something mean but funny with what you carry or look at (program/mischief.ts);
 *  - use (G): use what you HOLD, on what you look at (put the cheese in the toaster, pour, hit) or by itself (eat);
 *  - extra (X): throw what you hold; with empty hands, the second thing the thing looked at does;
 *  - interact (F): what the thing looked at does where it stands (open, sit, switch, ride, shake hands);
 *  - hold (Q): the hands: pick it up, or put what you carry down where you look.
 */
import type { ActionPlan, ActionSlot } from '../../shared/engine/player-actions';

export interface ActionButton {
  label: string;
  /** Greyed out: shown, but a press does nothing (why in the label: "Too heavy"). */
  disabled?: boolean;
  /** Greyed out with nothing to do: the label only says what the button is for ("Use"). */
  idle?: boolean;
}

export type ActionSet = Partial<Record<ActionSlot, ActionButton>>;

/** What the bar shows of a plan: each button's label and whether it can be pressed. */
export function buttonsOf(plan: ActionPlan): ActionSet {
  const out: ActionSet = {};
  for (const { slot } of SLOTS) {
    const a = plan[slot];
    out[slot] = { label: a.label, ...(a.disabled ? { disabled: true } : {}), ...(a.idle ? { idle: true } : {}) };
  }
  return out;
}

/** The buttons, top to bottom: the order never changes. */
export const SLOTS: ReadonlyArray<{ slot: ActionSlot; key: string; icon: string }> = [
  { slot: 'evil', key: 'Z', icon: '&#9760;' },
  { slot: 'use', key: 'G', icon: '&#10022;' },
  { slot: 'extra', key: 'X', icon: '&#10148;' },
  { slot: 'interact', key: 'F', icon: '&#9758;' },
  { slot: 'hold', key: 'Q', icon: '&#9995;' },
];

export class ActionBar {
  /** The column the buttons stand in (the dialogue chips stand at its top, ui/talk.ts). */
  readonly root: HTMLDivElement;
  private readonly buttons = new Map<ActionSlot, HTMLButtonElement>();
  private shown = '';

  constructor(hud: HTMLElement, onPress: (slot: ActionSlot) => void, keys: boolean) {
    this.root = document.createElement('div');
    this.root.className = 'actions';
    for (const { slot, key, icon } of SLOTS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `act act-${slot}`;
      b.innerHTML = `<span class="ico">${icon}</span><span class="lbl"></span>${keys ? `<span class="key">${key}</span>` : ''}`;
      b.hidden = true;
      // a tap on a button is never a tap on the world behind it, and never moves the view
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        b.blur();
        if (!b.disabled) onPress(slot);
      });
      this.root.appendChild(b);
      this.buttons.set(slot, b);
    }
    hud.appendChild(this.root);
  }

  /** Show these buttons (all five while playing; none while driving, when the pad has the screen). Cheap to call
   *  every frame: it touches the page only on change. */
  set(actions: ActionSet): void {
    const key = JSON.stringify(actions);
    if (key === this.shown) return;
    this.shown = key;
    for (const [slot, b] of this.buttons) {
      const a = actions[slot];
      b.hidden = !a;
      if (!a) continue;
      (b.querySelector('.lbl') as HTMLElement).textContent = a.label;
      b.disabled = !!a.disabled;
      b.classList.toggle('idle', !!a.idle);
      b.title = a.label;
    }
  }
}
