/**
 * Model repair of a chain that failed part way (design "As built (chains, preconditions and agendas)"), off unless
 * the page has `?repair=1` and the server allows it (REPAIR_LLM=1). When a verb of a typed command could not be
 * done (the engine's `planFail`: too heavy, not there, hands full) and the actor has said why, this asks the model
 * once per command for a few steps of what they do instead. The answer runs as a command of its own, opened and
 * logged like any typed one (text `[repair] ...`), so a replay of the log plays it the same without asking again.
 */
import type { Engine, EngineEvent } from '../../shared/engine/index';

/** The command text a failure is repaired with (the server knows it by its `[repair] ` start). */
export function repairText(ev: Extract<EngineEvent, { type: 'planFail' }>, said?: string): string {
  const roles = Object.entries(ev.roles)
    .filter(([k]) => k !== 'self')
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
  const text = `[repair] ${ev.actor} could not ${ev.verb}${roles ? ` (${roles})` : ''}: "${ev.reason}"${said ? ` while doing "${said}"` : ''}`;
  return text.slice(0, 200);
}

export function repairEnabled(search: string): boolean {
  return new URLSearchParams(search).get('repair') === '1';
}

/**
 * Watch the engine for failed chains and ask for repairs through `run` (which streams a command like a typed one,
 * and is false while another stream runs: the repair waits for it). `textOf` gives a command's typed text.
 */
export function watchRepairs(engine: Engine, run: (text: string) => Promise<boolean>, textOf: (cmd: string) => string | undefined): () => void {
  const asked = new Set<string>();
  const queue: string[] = [];
  let running = false;
  const pump = async () => {
    if (running || !queue.length) return;
    running = true;
    try {
      if (await run(queue[0])) queue.shift();
    } finally {
      running = false;
    }
  };
  const off = engine.on((ev) => {
    if (ev.type !== 'planFail') return;
    // typed commands only (not a repair's own failures, idle life or goals), and once per command
    const text = textOf(ev.cmd);
    if (text === undefined || text.startsWith('[repair] ') || asked.has(ev.cmd)) return;
    asked.add(ev.cmd);
    queue.push(repairText(ev, text));
  });
  const timer = setInterval(() => void pump(), 500);
  return () => {
    off();
    clearInterval(timer);
  };
}
