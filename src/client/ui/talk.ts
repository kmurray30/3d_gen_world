/**
 * The dialogue chips: three lines to say to the character looked at, as speech-bubble buttons above the action
 * buttons (in their column, so a phone's walk pad and command bar stay clear). Dumb, like the action bar: `set`
 * shows lines (or hides them), a press calls back with which one. Keys 1, 2 and 3 on a desktop (app.ts).
 */
import type { ChipsView } from '../app/talk';

export class TalkChips implements ChipsView {
  private readonly root: HTMLDivElement;
  private readonly chips: HTMLButtonElement[] = [];
  private readonly noteEl: HTMLDivElement;
  private shown = '';

  constructor(actions: HTMLElement, onPick: (i: number) => void, keys: boolean) {
    this.root = document.createElement('div');
    this.root.className = 'talk';
    this.root.hidden = true;
    // what the character remembers of the player, over the chips
    this.noteEl = document.createElement('div');
    this.noteEl.className = 'talk-note';
    this.noteEl.hidden = true;
    this.root.appendChild(this.noteEl);
    for (let i = 0; i < 3; i++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.innerHTML = `${keys ? `<span class="key">${i + 1}</span>` : ''}<span class="lbl"></span>`;
      // a tap on a chip is never a tap on the world behind it, and never moves the view
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        b.blur();
        if (!b.disabled) onPick(i);
      });
      this.root.appendChild(b);
      this.chips.push(b);
    }
    actions.prepend(this.root);
  }

  set(lines: readonly string[] | null, busy: boolean, note?: string | null): void {
    const key = lines ? `${busy ? 1 : 0}${note ?? ''}\n${lines.join('\n')}` : '';
    if (key === this.shown) return;
    this.shown = key;
    this.root.hidden = !lines;
    if (!lines) return;
    this.noteEl.hidden = !note;
    this.noteEl.textContent = note ?? '';
    this.root.classList.toggle('busy', busy);
    this.chips.forEach((b, i) => {
      b.hidden = !lines[i];
      b.disabled = busy;
      (b.querySelector('.lbl') as HTMLElement).textContent = lines[i] ?? '';
    });
  }
}
