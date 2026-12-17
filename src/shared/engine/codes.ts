/**
 * Coded warnings: every warning the engine, the binder or the validator emits names one of these codes, so tests,
 * the checker and the viewer can count and group them instead of reading messages (design §1.6, §3, §8.3, §9).
 */
export type WarnCode =
  /** A reference names an anchor, part or entity that is not there. */
  | 'ANCHOR_MISSING'
  /** A point field's reference matches several anchors. */
  | 'ANCHOR_AMBIGUOUS'
  /** A shared program names an author's part. */
  | 'NAME_IN_SHARED'
  /** A gesture whose clip the rig lacks. */
  | 'NO_CLIP'
  /** An occupant step with nobody there (an outcome, not an error). */
  | 'EMPTY'
  /** A reach that no fallback brings within reach. */
  | 'UNREACHABLE'
  /** A number was clamped into range, or a malformed tuple dropped, by the v1 parser. */
  | 'CLAMPED'
  /** A step was skipped: it did not parse, or its target or attach place is not there. */
  | 'STEP_SKIPPED'
  /** No free slot at the place (an outcome, not an error). */
  | 'NO_SLOT'
  | 'BUDGET_STEPS'
  | 'BUDGET_REACTIONS'
  | 'BUDGET_DEPTH'
  | 'BUDGET_BURNING'
  /** A command made as many things as one may (engine/budget.ts): it stops. */
  | 'BUDGET_SPAWNS'
  /** A program's roles do not meet its needs. */
  | 'BIND_FAILED'
  | 'TIMEOUT'
  /** A client or record from another contract version. */
  | 'CONTRACT'
  /** The world holds as many things as it may; a spawn or build did nothing. */
  | 'WORLD_FULL'
  /** A verb's precondition could not be made to hold (too heavy, not there, hands full): the actor says why and the
   *  verb is not done (an outcome, not an error; engine/plan.ts). */
  | 'PLAN_FAILED';

export const WARN_CODES: readonly WarnCode[] = [
  'ANCHOR_MISSING',
  'ANCHOR_AMBIGUOUS',
  'NAME_IN_SHARED',
  'NO_CLIP',
  'EMPTY',
  'UNREACHABLE',
  'CLAMPED',
  'STEP_SKIPPED',
  'NO_SLOT',
  'BUDGET_STEPS',
  'BUDGET_REACTIONS',
  'BUDGET_DEPTH',
  'BUDGET_BURNING',
  'BUDGET_SPAWNS',
  'BIND_FAILED',
  'TIMEOUT',
  'CONTRACT',
  'WORLD_FULL',
  'PLAN_FAILED',
];

/** Outcomes, not errors: they never fail validation or the checker (§1.6). */
export function isOutcome(code: WarnCode): boolean {
  return code === 'EMPTY' || code === 'NO_SLOT' || code === 'PLAN_FAILED';
}

/** The codes `ANCHORS_STRICT` turns into exceptions (§1.6). */
export function isStrict(code: WarnCode): boolean {
  return code === 'ANCHOR_MISSING' || code === 'ANCHOR_AMBIGUOUS' || code === 'NAME_IN_SHARED' || code === 'BIND_FAILED' || code === 'STEP_SKIPPED' || code === 'NO_CLIP';
}

/** What led to an event or a warning: the command, the entity acting and the verb, through emitters and reaction
 *  chains (§2.4). Budgets count per `cmd`; the viewer groups warnings by it. */
export interface Cause {
  cmd?: string;
  actor?: string;
  verb?: string;
}
