/**
 * The action buttons: four one-tap actions on what the player looks at and what they carry, so the everyday ones
 * (pick it up, put it in the toaster, eat it) need no typing. The buttons themselves are dumb: `set` gives each its
 * label (or hides it), and a press calls back with which one. What each does is worked out by `planActions`
 * (shared/engine/player-actions.ts).
 *
 *  - interact (F): the thing's own act, the same as clicking it;
 *  - hold (Q): pick it up, or put down what you carry;
 *  - use (G): what you carry with what you look at (put the cheese in the toaster, on the table, feed it to the
 *    dog), else the thing's best verb of its own (toast);
 *  - extra (X): eat or throw what you carry, else call a creature over;
 *  - evil (Z): something mean but funny with what you carry or look at (program/mischief.ts), when there is one.
 */
import type { ActionSlot } from '../../shared/engine/player-actions';

export interface ActionButton {
  label: string;
  /** Greyed out: shown, but a press does nothing (why in the label: "Too heavy"). */
  disabled?: boolean;
}

export type ActionSet = Partial<Record<ActionSlot, ActionButton>>;

const SLOTS: Array<{ slot: ActionSlot; key: string; icon: string }> = [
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

  /** Show these buttons (a slot left out is hidden). Cheap to call every frame: it touches the page only on change. */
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
    }
  }
}
