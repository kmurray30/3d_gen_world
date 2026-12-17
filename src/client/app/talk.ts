/**
 * Talking to characters, the client's side (no DOM here: the chips are a view it is given, the network a host).
 * Looking at a person or an animal shows three lines to say to it: the server's, cached by the character and its
 * state (shared/talk.ts `suggestKey`), so looking away and back asks nothing again; while they are coming, after a
 * short grace, the templated ones, replaced when the real ones arrive. Saying one is a turn: the player's line and
 * the character's answer go into one script on the engine (logged like a command), and both are remembered for
 * that character, a few lines back, and sent with its next requests.
 */
import type { Engine } from '../../shared/engine/index';
import type { Entity } from '../../shared/types';
import type { Step2 } from '../../shared/program/schema';
import { PLAYER_BODY } from '../../shared/engine/body';
import { episodeText } from '../../shared/mind/memory';
import { SUGGEST_GRACE_MS, canTalk, fallbackLines, pushLine, suggestKey, type TalkLine, type TalkRequest, type TalkSuggestions } from '../../shared/talk';

export interface ChipsView {
  /** Show these lines (null hides the chips); `busy` greys them while a turn runs; `note`, a short line over them
   *  (what the character remembers of the player: "remembers: the player smacked my ass ×2"). */
  set(lines: readonly string[] | null, busy: boolean, note?: string | null): void;
}

export interface TalkHost {
  engine: Engine;
  chips: ChipsView;
  /** What the server is told about the world, for a request about `target`. */
  context(target: string): TalkRequest['context'];
  /** POST a suggest request. */
  suggest(body: TalkRequest): Promise<TalkSuggestions>;
  /** Run a turn: open a script with `first` (the player's line) in it, stream the server's steps into it, call
   *  `onStep` with each. Resolves when it is sealed: false when it did not run (another command is running). */
  say(body: TalkRequest, first: Step2, onStep: (step: Step2) => void): Promise<boolean>;
  now(): number;
}

const CACHE_MAX = 300;

export class TalkController {
  /** Suggestions by `suggestKey`. */
  private readonly cache = new Map<string, TalkSuggestions>();
  /** When each key was asked for (one request per key). */
  private readonly asked = new Map<string, number>();
  /** Each character's last few lines. */
  private readonly memory = new Map<string, TalkLine[]>();
  private current: { id: string; key: string; lines: string[] } | null = null;
  /** A turn is running. */
  private running = false;
  /** The character whose answer has arrived but is not said yet (the chips wait for it), and until when at most. */
  private awaiting: { id: string; until: number } | null = null;

  constructor(private readonly host: TalkHost) {
    host.engine.on((ev) => {
      if (ev.type === 'say' && ev.id === this.awaiting?.id) this.awaiting = null;
    });
  }

  /** A turn is running, or its answer is still to be said: the chips are greyed. */
  get busy(): boolean {
    if (this.awaiting && this.host.now() > this.awaiting.until) this.awaiting = null;
    return this.running || !!this.awaiting;
  }

  /** The conversation with a character so far. */
  history(id: string): readonly TalkLine[] {
    return this.memory.get(id) ?? [];
  }

  /** The lines on show (for keys 1, 2 and 3), none when no character is looked at. */
  get lines(): readonly string[] {
    return this.current?.lines ?? [];
  }

  /** What the player looks at now: chips for a character, none for anything else. Cheap to call often. */
  update(targetId: string | undefined): void {
    const w = this.host.engine.world;
    const e = targetId ? w.get(targetId) : undefined;
    if (!e || !canTalk(e) || e.hidden || e.local || e.id === PLAYER_BODY) {
      this.current = null;
      this.host.chips.set(null, this.busy);
      return;
    }
    const history = this.history(e.id);
    const held = this.heldWord();
    // how it feels about the player is part of what to say to it (a smack wants an apology, not "Nice day!")
    const mood = this.host.engine.memory.mood(e.id);
    const key = `${suggestKey(e, held, history)}${mood ? `|${mood}` : ''}`;
    let lines: string[] | null = this.cache.get(key)?.lines ?? null;
    if (!lines) {
      const at = this.asked.get(key);
      if (at === undefined) this.request(e, key, history);
      else if (this.host.now() - at >= SUGGEST_GRACE_MS) lines = this.fallback(e, held, history);
    }
    this.current = lines ? { id: e.id, key, lines } : null;
    this.host.chips.set(lines, this.busy, lines ? this.note(e.id) : null);
  }

  /** What the character remembers of the player most, while it feels something about them. */
  private note(id: string): string | null {
    const mem = this.host.engine.memory;
    const f = mem.feelingAbout(id, 'player');
    if (!f.top || (!f.grudge && !f.scared && !f.fond && f.attitude > -0.15)) return null;
    return `remembers: ${episodeText(f.top)}`;
  }

  /** Say the line on chip `i` (0, 1 or 2) to the character looked at. False when there is none or a turn runs. */
  pick(i: number): boolean {
    const cur = this.current;
    const line = cur?.lines[i];
    if (!cur || !line || this.busy) return false;
    void this.turn(cur.id, line);
    return true;
  }

  private async turn(id: string, line: string): Promise<void> {
    const e = this.host.engine.world.get(id);
    if (!e) return;
    const before = this.history(id);
    this.memory.set(id, pushLine(before, { who: 'me', text: line }));
    this.running = true;
    this.host.chips.set(this.current?.lines ?? null, true);
    const body: TalkRequest = { mode: 'say', target: id, ...this.nameOf(e), line, history: [...before], context: this.host.context(id) };
    const first: Step2 = { op: 'say', id: 'player', text: line, dur: Math.min(5, 1.4 + line.length * 0.05) };
    let ran = false;
    try {
      ran = await this.host.say(body, first, (step) => {
        if (step.op !== 'say' || step.id !== id) return;
        this.memory.set(id, pushLine(this.history(id), { who: 'them', text: step.text }));
        this.awaiting = { id, until: this.host.now() + 5000 };
      });
    } finally {
      this.running = false;
      if (!ran) this.memory.set(id, [...before]);
    }
  }

  private request(e: Entity, key: string, history: readonly TalkLine[]): void {
    this.asked.set(key, this.host.now());
    const body: TalkRequest = { mode: 'suggest', target: e.id, ...this.nameOf(e), history: [...history], context: this.host.context(e.id) };
    const held = this.heldWord();
    this.host
      .suggest(body)
      .catch((): TalkSuggestions => ({ lines: this.fallback(e, held, history), source: 'fallback' }))
      .then((r) => {
        const lines = r.lines.length === 3 ? r.lines : this.fallback(e, held, history);
        this.cache.set(key, { lines, source: r.source });
        if (this.cache.size > CACHE_MAX) {
          const old = this.cache.keys().next().value as string;
          this.cache.delete(old);
          this.asked.delete(old);
        }
      });
  }

  private fallback(e: Entity, held: string | undefined, history: readonly TalkLine[]): string[] {
    return fallbackLines({ word: e.word, kind: e.kind, ...this.nameOf(e) }, { held, turn: history.length });
  }

  private nameOf(e: Entity): { name?: string } {
    const l = (e.label ?? '').trim();
    return l && l.toLowerCase() !== e.word.toLowerCase() ? { name: l.slice(0, 40) } : {};
  }

  private heldWord(): string | undefined {
    const w = this.host.engine.world;
    const id = w.player.held;
    return id ? (w.get(id)?.label || w.get(id)?.word) : undefined;
  }
}
