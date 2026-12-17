/**
 * Per-command budgets in the engine (design §3.9; "As built (fuzz, budgets and costs, minds)"). A command (a typed
 * one, a click's act, a goal's run) counts on its root script:
 *
 *   bound steps        ≤ MAX_BOUND_STEPS (200)   BUDGET_STEPS
 *   things it makes    ≤ MAX_MADE (24)           BUDGET_SPAWNS   (spawns, builds and pieces taken off)
 *   time it runs       ≤ MAX_COMMAND_S (60 s)    TIMEOUT
 *
 * plus the bounds that only cut a step short (call depth 4, `each` 8 members, 32 actions in a `par`, 8 reaches at
 * once). Running over one of the three above stops the command at the end of the logic step, with its warning, and
 * the one it is mostly about (its lead: the first living thing it set doing something) says so in a bubble. The
 * server's LLM budgets per command are in src/server/llm/meter.ts.
 */
import type { Engine } from './index';
import type { Script } from './scheduler';

/** The most things one command makes. */
export const MAX_MADE = 24;

/** What the lead says when its command is stopped, by the budget it ran over. */
export const OVER_LINES: Record<NonNullable<Script['over']>, string> = {
  steps: "That's enough for now.",
  time: "I've been at this too long.",
  spawns: "That's plenty of those!",
};

/** Stop a command that ran over a budget: cancel it, and its lead says why (an event: nothing in the world). */
export function stopOver(engine: Engine, s: Script, over: NonNullable<Script['over']>): void {
  s.over = over;
  const lead = s.lead && engine.world.has(s.lead) ? s.lead : undefined;
  engine.scheduler.cancel(s.id);
  engine.withCause(s.cause, () => engine.emit({ type: 'say', ...(lead ? { id: lead } : {}), text: OVER_LINES[over], dur: 2.5 }));
}
