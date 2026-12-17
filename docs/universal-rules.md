# Universal rules from owner feedback

Each row is a piece of owner feedback restated as a rule for the whole game, with what enforces it. "Not yet" means
the rule is known but no sweep checks it yet. Add a row for every new piece of feedback (see CLAUDE.md).

| # | Rule | Came from | Enforced by |
|---|---|---|---|
| 1 | Nothing turns to face the viewer; things keep the facing the world gives them. | "stop having things rotate to face the viewer" | tests/unit/acts.test.ts |
| 2 | The player acts from where they stand: within reach a gesture does it, the body stays rooted and the camera never moves. | camera "goes wild" on interactions | tests/unit/complaints.test.ts |
| 3 | Characters walk round furniture, never through it; close enough is close enough. | NPCs phasing through tables | tests/unit/approach.test.ts |
| 4 | A partner in a two-person act comes to stand comfortably in front of the player, never in their face; arms cross the body instead of the body contorting. | handshake walks into the first-person view | tests/unit/social.test.ts |
| 5 | Whatever is held is held: arms out holding it in every view, and it can be used to hit or be thrown at anything looked at. | arms down in third person; "hit woman with piggy bank"; "throw it at people" | tests/unit/complaints.test.ts, tests/unit/item-actions.test.ts |
| 6 | Everything held is held by a grip and an axis: the business end points the right way, cups stay upright, nothing sits in the body. | sword held upside down | tests/unit/held-orientation.test.ts |
| 7 | Every act is visibly performed (show, don't tell), including the player's own part in first person. Talk alone is never an act. | spitting seeds not animated | tests/unit/animated.test.ts |
| 8 | Every container can be put in, taken out of, and put on; every tool does what it is for (a magnet pulls, a sword attacks, a ride steers). | microwave "in" vs "on", toast stuck, magnet, sword, horse | tests/unit/item-actions.test.ts, tests/unit/ride.test.ts |
| 9 | An evil (mean but funny) option exists wherever one is sensible, fitting the thing and where it is looked at, adults only for the rude ones; typed pranks run the same prank and are never refused. | evil button requests; smack only on the behind | tests/unit/mischief.test.ts, tests/unit/mischief-anim.test.ts |
| 10 | Destruction is lasting: the dead stay dead, cut-off pieces stay off; nothing silently undoes a consequence. | decapitated people walking and getting their heads back | tests/unit/death.test.ts |
| 11 | A sentence is carried out in full, implied steps included (pick up the arm before swinging it). | chain of actions question | tests/unit/chains*.test.ts |
| 12 | Solid things are solid: closed things and buildings have defined interiors, never hollow shells. | microwave is hollow | tests/unit/solid.test.ts (audit: tests/unit/solid-audit.ts) |
| 13 | Fire is physical: a flame held close enough, long enough, lights what burns; heat spreads, but not so readily that the world goes up by accident. | candle should light things | tests/unit/fire-water.test.ts (sweep: every flame source in the catalog lights paper held in its flame and not paper at a normal distance; normal use lights nothing), tests/unit/kernel.test.ts |
| 14 | Liquids are physical: containers fill at a source, carry it, pour it out; water puts fires out. | watering can | tests/unit/fire-water.test.ts (sweep: every liquid container in the catalog fills at water, puts a fire out and is empty after; empty, it cannot pour) |
| 15 | Things react to what is done to them by what they are made of, and the result lasts: a phone in a microwave sparks, chars and stops working. | phone in the microwave | tests/unit/appliances.test.ts (every demo thing through every appliance, against the table in sim/appliances.ts), tests/unit/kernel.test.ts |
| 16 | First-person arms are always sane: attached, in view only when doing something, no flailing, stretching or snapping. | "my arms still do crazy things in 1st person" | tests/unit/first-person-arms.test.ts (recorder: scripts/lib/fp-arms.ts) |
| 17 | Characters remember what happens to them and around them, and it shows: who did what to them shapes how they greet, talk to, avoid, refuse or get back at that person, and repeat offences escalate. Memory is saved and fades slowly. | "if I smack his ass he should remember that" | tests/unit/memory.test.ts (sweep: every direct and item prank, the reaction-setting verbs, and fire, knock-outs, zaps, thrown things, ruined owned things, talk and deaths seen leave an episode on the victim; escalation, minds, refusals, fading, save, load and replay), tests/server/talk-memory.test.ts |
