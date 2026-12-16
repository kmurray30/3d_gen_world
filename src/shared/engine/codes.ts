/**
 * Coded warnings: what went wrong, as a word a test, the viewer or a program's `else` can act on (design §1.6).
 * They ride on `EngineEvent {type: 'warn', code, msg}`. With ANCHORS_STRICT=1 (dev, tests, CI, the validation
 * harness) the strict ones are thrown instead of logged; EMPTY and NO_SLOT are outcomes, never errors.
 */
export type WarnCode =
  | 'ANCHOR_MISSING'
  | 'ANCHOR_AMBIGUOUS'
  | 'NAME_IN_SHARED'
  | 'NO_CLIP'
  | 'EMPTY'
  | 'UNREACHABLE'
  | 'CLAMPED'
  | 'STEP_SKIPPED'
  | 'NO_SLOT'
  | 'BUDGET_STEPS'
  | 'BUDGET_REACTIONS'
  | 'BUDGET_DEPTH'
  | 'BUDGET_BURNING'
  | 'BIND_FAILED'
  | 'TIMEOUT'
  | 'CONTRACT';
