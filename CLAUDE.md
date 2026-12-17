# Working on Paper World

## Owner feedback is always universal

The Phase 1 demo exists to find obvious problems that we then fix across the whole game. Every piece of owner
feedback ("the microwave is hollow", "the sword is upside down") is an instance of a class of problem. Always:

1. Fix the class, not the instance: find the rule the example breaks and apply it to everything it covers (every
   word in the catalog, every verb, every view: NPC, third person, first person).
2. Find why our process let it through (spec gap, missing check) and close that gap.
3. Add an audit or CI test that sweeps the whole class, so it cannot come back.
4. Record the rule in docs/universal-rules.md with the test that enforces it.

When the owner says "extrapolate", this is what they mean, and it is implied even when they don't say it.

## Other standing rules

- No backwards compatibility: changes apply to all worlds.
- Keep it agile: the smallest change that fixes the class, not an ocean-boiling rewrite.
- Things never rotate to face the viewer.
- Determinism: fixed 1/30 s step, replay digests stay stable, no Math.random in shared code.

## Working fast

- While working, run `npm run test:fast` (about 2 minutes; skips the catalog-wide sweeps) and the test files you
  touched. Run the full `npm test` once, before handing work back. CI runs everything before a deploy.
- Browser (Playwright) checks only for visual changes, and only the few screenshots that prove the change: the
  browser renders without a GPU here and is slow.
- The machine has 4 cores: at most 2 agents at once, each with a tight scope.
