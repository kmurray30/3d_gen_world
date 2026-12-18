# Paperville Phase 1a: the merged design

Status: the plan for Phase 1. The owner settled decisions 6 (fire has no cap) and 10 (a fixed-rate clock, like Minecraft's ticks); the other twelve decisions follow their recommendations unless the owner changes them. Step 1b starts from here. Base: the "generation" design, with grafts from three others (§14). Every critique finding that held is fixed where it belongs, and §15 maps each to its fix. The owner dropped backwards compatibility ("It's ALL tossable"): one engine path for every world, and old saves and caches are deleted. The owner then asked for a smaller first step: Phase 1 proves its mechanisms on 89 catalog things, the MVP set (appendix A), and scale-out brings over the rest (§8.5). Code citations are file:line at commit 0ead13d. "Measured" means run on the real catalog by a script; "estimate" means not yet measured.

## The plan on one page (for the owner)

**What changes.** Today an animation says "move the part called lever 9 cm down", so a theme that renames, moves or resizes the lever silently breaks it. After Phase 1, animations point at **anchors** (a toaster's slots and slider, a chair's seat, a person's right hand, a door's handle), worked out once from each model's shape and shipped with the game, and distances are measured against the thing itself ("push the slider its full travel"). Anchors are named by what a part is and which side it is on, not by the author's part names, so a re-themed toaster with wide slots, renamed parts and the lever on the left runs the same animation. A missing or ambiguous anchor is a loud error, never a silent nothing. Houses get the same anchors, so "open the door" works on a house, a fridge and a car alike.

**Things know what they are.** Every thing gets **properties**: a material, flags (toastable, meltable, flammable, conductive, magnetic, edible...) and a size class. A small, deterministic **material simulation** turns heat, water, sparks, impacts and magnets into outcomes: a slice of bread browns into toast in about 3 seconds and burns on a second go, a cheese slice melts, paper burns, a phone sparks and dies, a watermelon doesn't fit and bounces off. The toaster's animation only says "lever down, wait, lever up"; its properties make the slots hot while the lever is down, and the thing inside decides what heat does to it.

**Shared verbs.** Sit, eat, drink, open, operate, pick up, carry, throw, catch, roll, ride, wave, clap, salute, tip a hat, walk and run are written once, as data, for every thing with the right anchors and properties: people, four-legged animals, birds, bugs, fish and snakes each get a body plan. Arms reach real targets (people crouch to pick things off the floor, animals bow to eat from it), wheels turn by distance ÷ radius wherever a thing moves, and feet don't slide at any size.

**New animations and models on the fly.** A request for something new tries the cheapest option first: a built-in verb, the exact cache, a near match by meaning, Jev choosing among near matches, and only then the LLM. Anything new is tested headlessly (on the thing that asked, similar things and deliberately distorted copies) before it is cached. Console buttons, NPCs and simple typed commands ("the dog eats the toast") reach a cached animation in well under a tenth of a second; other typed commands wait 2 to 6 seconds for the command LLM. Your thumbs-down retires a program at once; other players' votes count through a statistical rule. An unknown word (a "segway") gets a generated model, possibly a creature, in the catalog's own builder language, checked the same way.

**NPCs.** A placeholder "mind" gives instant game-AI reactions (villagers flee fire, a playful dog chases a thrown ball) behind one interface your soul API can take over later, through a server route with a per-world budget.

**A small set first.** Phase 1 builds every mechanism for any thing and proves it on 89 catalog things, the MVP set (appendix A), which cover every body plan, mechanism, reaction and Phase 2 showpiece: their anchors and properties are checked by hand, their 158 click animations rewritten, and every verb, test and rating covers them. The other 3,646 things keep today's clicks until a scale-out step after the Phase 2 demo (§8.5). For players nothing disappears: everything still spawns, the other things' clicks run unchanged on the new engine (§8.1), and a typed command or shared verb on a thing outside the set works where its automatic anchors allow, else says why not.

**One path, and fast.** Every world gets each change when its step ships: height-scaled hops, size-scaled walking speeds, the new sitting and walking poses, shared verbs in typed commands, and the audit's bug fixes. Nothing old is carried: saved worlds and caches are deleted at the 1b deploy and at every later contract bump. Anchors ship precomputed (about 160 KB gzipped, re-measured in 1b), IK runs only during a reach, burn and melt looks add no draw calls, and the simulation replays the same from the same command log, ready for a server to be the authority later.

**Cost.** About 119 developer-days for steps 1b to 1g (137 when Phase 1 converted the whole catalog), plus about 1.5 hours of your rating time; scale-out adds about 20 days and 12 hours of rating, off Phase 1's critical path. The one-off LLM jobs cost a few dollars (estimate), and runtime LLM calls happen only on cache misses, with their token cost now recorded.

**What I need from you** (section 13): whether Phase 1 covers the 89-thing set while everything else keeps today's clicks; °C or a 0-to-1 heat scale; when a generated model reaches everyone; how fast tiny things walk; hosted or local embeddings; what happens to the sprites look; who can vote programs out; and five smaller choices. You decided two: fire spreads everywhere with no cap and scales instead, and the game runs on a fixed-rate clock like Minecraft's ticks.

## 0. Principles and one vocabulary

**Principles.**

1. **Bind to meaning, measure against the target.** Shared steps name anchor types, part kinds or canonical anchor names, never an author's part names or fixed distances.
2. **Loud, not silent.** Missing or ambiguous anchors, missing clips, clamps, skipped steps and blown budgets each emit a coded warning, and any of them fails validation (§4.4); all but clamps and budgets also throw under `ANCHORS_STRICT` (§1.6).
3. **Compute once.** Kinds, anchors, props, strides and offers are derived at build time or first use and cached; nothing heavy runs per frame.
4. **Deterministic.** A fixed logic step, seeded random streams, sorted iteration and quantised meters and poses: the same command log (§7.6) gives the same world digest on the same engine build.
5. **The LLM writes, the validator decides.** Nothing the LLM writes is cached or shown to a second player before strict parsing, binding, headless simulation and postconditions.
6. **One path.** Every world runs the current engine and the v2 step language; old saves and caches are dropped, not carried (§8). Until scale-out (§8.5), v1 still runs the click lists of things outside the MVP set.
7. **General mechanisms, proven on a set.** No engine code names a thing; the MVP set (appendix A) is data that tests, tools and jobs read. Phase 1 commits to it: reviewed anchors and props, converted clicks, and every verb, fixture, rating and job. Elsewhere, build-time derivations run best effort: logged, not reviewed, fixed or locked.

**Vocabulary.** Each word means one thing, everywhere below.

| Word | Meaning | Code name |
|---|---|---|
| part kind | what a part is (door, lever, wheel, hand, opening...), one of 82 | `PartKind` |
| side | `l`, `r` or `c`, from geometry (+x is the figure's left, figure/types.ts:7-8) | `Side` |
| anchor | a typed point on a figure or structure, with a host part and derived numbers | `FigAnchor` (`Anchor` at src/shared/types.ts:13 keeps its meaning: where a child rides) |
| anchor type | one of 23 (slot, seat, hinge, hand...) | `AnchorType` |
| canonical name | an anchor's only name, made from its type, side and order, or a body point (`handR`, `brow`, `slot2`); it survives renames | `FigAnchor.name` |
| anchor reference | how a step names anchors: `role.name`, `role@type[:side]`, `role%kind[:side][.type]` | `AnchorRef` |
| anchor set | one figure's anchors, with signature and hash | `AnchorSet` |
| measure | a length relative to something: `{v, u, of}` | `Rel` |
| program | a v2 act: class, roles, needs, steps | `Program` |
| program class | `shared` (types, kinds and canonical names only; cached by key) or `thing` (may also use part names; one word's own acts) | `Program.class` |
| role | a program slot filled by an entity (`self`, `target`, `item`...); in a streamed step, each entity id it names (§3.10) | `roles` |
| needs | what a role must have: anchor types, flags, rig, kinds | `Need` |
| guaranteed anchors | the anchor types a role is sure to have: its needs plus what the class contract adds (§3.3) | — |
| bind | program + entities → runnable steps | `bindProgram` |
| sub-script | a nested step list run by one task (`if`, `each`, `use`, `call`) | `SubScriptTask` |
| props | material, flags, size class, mass, emits, becomes, unit | `Props` |
| unit | the part of a thing that goes in or gets eaten on its own (`cheese#slice`) | `props.unit` |
| meters | per-entity simulation values (temp, wet, brown, melt, char, dmg...) | `Entity.sim` |
| event | heat, cold, wet, impact, shock, cut, magnet, noise, scare, with a cause | `SimEvent` |
| reaction table | rows: event × props → outcome | `REACTIONS` |
| offer | "actor can do verb to target at anchor", with a class and a utility | `Offer`, `queryOffers` |
| occupancy | who holds each anchor slot right now | `Occupancy` |
| command log | every input that changes shared state, stamped with its logic tick | `CommandLog` |
| figure source | where an engine gets figures: the catalog, or a harness's private variants | `FigureSource` |
| contract | one integer versioning kinds, anchors, props and the program schema | `CONTRACT` |
| key | cache key: verb + projected anchor signatures | `ProgramKey` |
| rung | one step of the generation ladder | `Rung` |
| subject | a figure a program is validated on | `Subject` |
| mind | decides what an NPC does next | `Mind` |

## 1. The anchor contract

### 1.1 Part kinds and sides

Every part that moves or gets touched gets a **kind** from a closed list of 82 in 13 families:

- **body (21):** head, neck, torso, pelvis, upper_arm, forearm, hand, thigh, shin, foot, tail, wing, fin, segment, antenna, claw, horn, proboscis, tentacle, shell, mane
- **face (8):** jaw, snout, ear, eye, brow, tongue, cheek, face
- **wear (6):** hair, hat (the one grouped kind, §3.2), eyewear, garment, shoe, jewel
- **opener (8):** door, lid, hatch, drawer, gate, flap, curtain, zip
- **control (7):** lever, button, switch, knob, crank, trigger, pedal
- **rotor (7):** wheel, propeller, rotor, fan, turntable, clock_hand, pendulum
- **light (2):** lamp, screen
- **emit (3):** flame, nozzle, drip
- **struct (5):** body, post, opening, blade, sail
- **support (6):** base, surface, seat, stand, backrest, leg_struct
- **grip (2):** held_item, handle
- **content (5):** food, liquid, cargo, piece, subject
- **deco (2):** label, deco

`FigPart` (src/shared/figure/types.ts:64-138) gains `kind?: PartKind`; `role` (figure/types.ts:97) is untouched because the renderers switch on it. **No `side` field is added**: `FigPart.side` already means paper front/back (figure/types.ts:94), so side lives on kind tags and anchors, computed from geometry: `l` when the part's centre x > 0.15 × halfW, `r` when x < −0.15 × halfW, else `c`, with +x the figure's left (figure/types.ts:7-8). An anchor's side uses the same thresholds on its own rest point, not its host part's centre: the dump truck's seat, at x 0.5 on the root, is `seatL`.

Kinds are assigned in this order, and the first answer wins:

1. `kinds.overrides.json` (hand fixes, and the LLM batch's answers once reviewed);
2. author: `kind` in `PartOpts` (dsl.ts gains it) or `.anchor()` declarations;
3. kit: biped and quad kit joint names (hips, torso, armL, foreL, handL, legL, shinL, footL...) map 1:1;
4. lexicon: about 300 name stems (`lever`, `knob`, `lid`, `saddle`, `wheel`, `hat`, `slot`...) matched exactly, never by prefix. The part name is split at `_` and camelCase boundaries, digits and L/R suffixes are stripped from each token, and the first token that is a stem wins, so `hat_cap_0` is a hat. `hat()` (accessories.ts:21-168) also names hair, ears and ornaments `hat_<kind>`, so for those the second token decides: mohawk and afro are `hair`, catears and bunnyears `ear`, horns `horn`, antennae `antenna`, and halo, flower, bow and headband `deco`; headphones and veils stay hats. Only 72 of the 554 bipeds have a part named exactly `hat`, but 244 have hat parts by these rules (measured);
5. fallbacks: mover kind (swing → door/lid/flap by orientation, slide → drawer/lever, spin → wheel/rotor, light → lamp) and `piece: true` → piece;
6. a one-off LLM batch for whatever is left, written into the overrides file once reviewed; it also answers yes or no for each geometric opening candidate (§1.3). Phase 1 runs it on the MVP set (the microwave's keypad and the pool table's pockets need it), scale-out on the rest (§8.5).

Coverage on the catalog before the token split, which only adds tags: 96.8% of hand-named parts, 95.1% of act-referenced parts (1,024 via the mover fallback), all movers (measured).

### 1.2 Anchors

```ts
// src/shared/figure/anchors.ts (new)
export const ANCHOR_TYPES = [
  'base', 'top', 'seat', 'stand', 'slot', 'inside', 'pocket', 'mouth', 'hook',      // places
  'hinge', 'slider', 'spinner', 'light', 'wheel', 'grip', 'tip', 'emit',             // mechanisms and handles
  'hand', 'foot', 'hip', 'chest', 'head', 'face',                                   // bodies
] as const;
export type AnchorType = (typeof ANCHOR_TYPES)[number];
export type Side = 'l' | 'r' | 'c';

export interface FigAnchor {
  /** Canonical name, unique in the figure and independent of part names: a body point ('handR', 'footL', 'hip',
   *  'brow', 'templeR', 'chin', 'face', 'mouth'), 'top' and 'base' for the derived top and base (§1.3), else
   *  type + side (L/R, none for c) + an ordinal from 2 in canonical order: 'slot', 'slot2', 'seat', 'gripL',
   *  'wheelR2'; other tops start at 2 ('top2', 'topL2'). */
  name: string;
  type: AnchorType;
  /** Host part ('' = figure root). The anchor rides on this part's joint frame. */
  on: string;
  /** Position as fractions of the host part's box, each in [-0.5, 0.5]: local = box centre + u * box size. */
  u: Vec3;
  /** Outward unit normal in the host frame: a slot's opening, a seat's facing, the pull direction of a handle. */
  n?: Vec3;
  /** Extent of an opening or surface at scale 1, metres: [across, along, depth] (slot, inside, pocket, seat, top). */
  ext?: Vec3;
  /** Motion axis in the parent frame, for hinge, slider, spinner and wheel (the frame solve() moves parts in). */
  ax?: 'x' | 'y' | 'z';
  side?: Side;
  /** How many users at once (a bench seat 3, a sofa seat 1, a toaster slot 1). Default 1, but `top` and `base`
   *  take any number: a table holds many things. */
  slots?: number;
  /** Derived numbers at scale 1: r (wheel radius, m), travel (slider, m), range (hinge, deg),
   *  len (limb length, m), reach (arm reach, m), stride and run (cycle lengths, m). */
  m?: Partial<Record<'r' | 'travel' | 'range' | 'len' | 'reach' | 'stride' | 'run', number>>;
  kind?: PartKind;   // the host's kind
  src: 'author' | 'kit' | 'derived' | 'override' | 'llm';
  sock?: string;     // the author socket's name, for v1 until scale-out (§1.2)
}
export interface AnchorSet { v: number; list: FigAnchor[]; sig: string; hash: string }
```

**Canonical order** is the anchors' rest positions in the figure frame, sorted by x, then z, then y, with 1 mm tolerance; it numbers canonical names and breaks every tie in §3 (never names). Anchors are stored host-relative (`on` + `u`), so they follow re-proportioning, and are memoised per `Figure` in a WeakMap like `spinners()` (anim.ts:603-615). Existing sockets (figure/types.ts:43-51) become `src: 'author'` anchors, named canonically like every other anchor. In 1b the MVP set's 13 sockets whose names differ (the toaster's two slots, the sofa's three seats, the refrigerator's `shelf`, the microwave's `inside` (`insideR`, x −0.07, objects-06.ts:2660, with its setup's attach), the lantern's `handle`, the bunk bed's `bottom`, the photo booth's `stool`, the biplane's `pilot`, the dump truck's `seat` (objects-03.ts:4330) and the blacksmith's anvil `top`) are renamed in the catalog source with every reference (no click list outside the set names them, measured): the toaster's `slot2` (z −0.036, objects-10.ts:239) becomes `slot` and `slot1` (z +0.036, :238) `slot2`, and the sofa's `` `seat${i + 1}` `` (objects-09.ts:1087) becomes `['seatR', 'seat', 'seatL'][i]`. A socket made by a helper other words share, like the person helper's `hand` (people-a.ts:37), keeps its author name until scale-out (§8.5), like every socket outside the set; its anchor, `handR`, keeps that name in `sock`, which only v1's socket lookups read (tasks.ts:850-865, engine/index.ts:363), and every attach stores `@` and the canonical name. gen-anchors fails on any other set socket named otherwise than its anchor. Part names with characters other than letters, digits and `_` wait for scale-out too, and no program can name them meanwhile; in the set only the boy's kit-made hair spikes (`spike-0.28`, kit.ts:130) have them.

Two rules keep author sockets and derived anchors from fighting:

- **Re-hosting.** 317 author sockets sit on the figure root (measured). Each is re-hosted on the smallest part box that contains it, else on the nearest part below it, so it follows re-proportioning.
- **Merging.** A derived anchor of the same type as an author socket, within 0.5 × the opening's across-width or 0.25 host sizes of it, is merged into one anchor with the derived geometry (`ext`, `n`, host). The toaster therefore has exactly two slots, not four (its socket at z +0.036 re-hosts on the slot plate and merges with the opening derived there), and a chair with a `seat` socket on its seat part has one seat.

### 1.3 How each type is derived

| Type | Derived from | Numbers |
|---|---|---|
| base | lowest point under the figure's centre | — |
| top | one per thing (below): the highest broad upward face (≥ 25% of the footprint), else the top centre of the box | ext |
| seat | `seat` sockets; seat-kind parts (the lexicon tags a `saddle` as seat); the top of a `sittable` thing at 0.25-1.0 of its height (a rock's is all of it); a rideable animal's back (example 2) | ext; benches: slots = floor(across ÷ 0.45 m) |
| stand | a `stand`-kind part on a rideable (a scooter deck, a segway platform) | ext |
| slot, inside | author `slot` and `inside` sockets; parts of kind `opening` (from the lexicon, or the LLM batch's yes or no on geometric candidates) | ext, n |
| pocket | `opening`-kind parts inset into a top surface | ext |
| mouth | face kit mouth; quad snout tip (animals-a.ts:184); a cup's rim; the body plans below | ext |
| hook | `hook` sockets | — |
| hinge | swing movers: axis from `mover.axis`, hinge on the edge nearest the pivot, a `grip` on the free edge | range, ax |
| slider | slide movers: travel from `mover.amount`, kept as a fraction of the **housing**, the largest other part whose box contains the travel path, else the figure box (250 of the 268 slide movers are root-level parts, and the fridge's freezer drawer travels 7 times its own panel's depth, measured); a `button`-kind part with no mover gets a derived slider that presses 0.4 × its cap height (example 4) | travel, ax |
| spinner | spin movers; rotor-family kinds | ax |
| light | light movers; lamp and screen kinds. An `operate` with `screens: true` also switches the screens on the part it moves or on any part under it, on when open and off when shut (the laptop's, §10 example 4). Otherwise a light switches only when a step names it, and lamps never follow an opener, since some light when it shuts (the tanning bed's, objects-09.ts:4060) | — |
| wheel | wheel kind: axle along the part's thinnest horizontal extent, r = half its vertical extent at rest (the old rule, half the size across the axle, was more than 2% off on 16 of 40 fuzzed wheels, measured) | r, ax |
| grip | handles; one on every hinge and slider (free edge, or the cap); a held item's handle; a hat's brim front (one per hat, §3.2) | n |
| tip | the far end of a held_item, blade or nozzle | — |
| emit | flame, nozzle, drip kinds | n |
| hand, foot, hip, chest, head, face | the body plan of the figure's rig (below) | len, reach, stride, run |

**One top.** Each thing has one derived top (the `top` row above), always named `top`, which absorbs an author `top` socket within the merge distance (§1.2); any other author `top` socket is a top of its own, numbered from 2 (`top2`, `topL2`), like the bunk bed's `bottom` (objects-02.ts:1154) and the blacksmith's anvil (people-a.ts:843) (measured). In place and point fields `role@top` means the derived top alone, and an attach with no `where` goes there (§3.5); other tops are reached by canonical name or `pick`, and test and set fields match every top. A thing that lands on another (tasks.ts:395-397), arrives on it (tasks.ts:288) or is spawned on it (place.ts:141) is attached at `@top`, as one of the top's occupants (§1.8); a landing keeps its x/z offset from the top's point, and a fall stops at the derived top's height, not the render height (§7.2). On a structure, `@top` rides the surface under the child (transform.ts:58-61).

**Where an attached thing sits.** On its anchor: `world.attach` zeroes the child's offset (world.ts:182), so nothing is added twice. A slot sinks the child (§3.4) and a hook hangs it below (transform.ts:50-51). A hand, chest or mouth holds it by its grip: the grip goes on the anchor, and a thing gripped at its centre (no handle, §1.4) sits half its extent out along the anchor's normal (the palm's; forward at the chest and mouth), so a football rests against the chest.

**As built (held by a grip and an axis).** A grip point alone said where a held thing goes but not which way it points, so a sword (drawn standing on its tip, like a thing on a table) hung from the fist point down in every view, and in first person floated before the eyes the same way. The rule now: everything held has a grip *and* an axis, the direction from the grip to its business end (`holdSpec`, shared/figure/hold.ts, worked out once per figure). The axis is the grip's tip anchor where there is one, else the longer way out of the grip; a handle-less long tool (a staff, a spear, a pool cue: a blade, post, nozzle or lamp kind or a tip, at least 2.5 times as long as it is thick) is gripped 10 cm (at most a fifth of its length) from its butt and pointed by its tip or else its bigger end. Each holdable gets a style: **swing** (a blade, a hammer, a bat: the axis is the forearm turned a quarter up about the holder's right, leaning 30° along it, so it stands out of the fist when the arm is forward and goes back over the shoulder at a wind-up), **aim** (a nozzle, a torch, a gun: along the forearm), or **up** (a cup, a lantern, a candle, anything with an opening, a flame, a canopy, a loop handle or a middle grip: it stays the way it stands). At the chest or in a mouth a long thing lies across, to the holder's left, pushed out until it clears the body. The engine turns it (`heldPlacement`; transform.ts places the grip on the anchor and the turned thing's feet below it, `thingAnchorWorld` gives the turned anchors to reaches and relations), the renderer draws it turned about its grip (`FigureView.held`), a thing held as it stands is pushed out beside the body or forward of the face until it clears them, and the strike's wind-up holds the fist out wider. The player's avatar holds a thing with a handle in one hand whatever it weighs; the first-person viewmodel draws what the player carries in its right hand (`stanceHold`, shared/figure/arm-stance.ts: a blade up out of the fist leaning 20° forward, a cup upright, a big thing low between the hands), not floating at the engine's carry point. Let go, the grip stays where it was and the thing falls as it stands; thrown or swung through the air, it flies business end first. The CI check is tests/unit/held-orientation.test.ts with its audit (tests/unit/held-audit.ts): every holdable word in the demo, picked up and swung by a woman, carried by the avatar and held in first person on a phone and a laptop, must point away and the right way up, stay clear of the body and the ground and cover under 45% of the screen; every handle or tool in the catalog must point away and the right way up. Before the rule the demo had 57 failures in 53 words; after, 3 (a snake, a lantern and a bucket brush the head at a strike's wind-up), listed in the test.

**Openings come from kinds, not colour.** An opening is a part of kind `opening` or a part hosting an author `slot` or `inside` socket; geometry only supplies its `ext` (the part's two largest extents and its depth into the host) and `n` (out of the host's nearest face). The earlier colour rule (a dark, thin, upright part flush with its parent's top) found false openings (the box of chocolates' 12 sweets, a football) and lost real ones on re-proportioned toasters (measured); its candidates now go to the LLM batch as yes or no questions. Geometric thresholds are scale-free (fractions of the host's size) with 1.5× hysteresis, so a ±30% variant cannot flip a part between opening and not. Fixtures: the toaster has 2 openings, the pool table 6 pockets, and the box of chocolates, the football and the camcorder none.

**Body plans**, one per rig (the MVP set has each, appendix A):

| Rig | hand | foot | hip, chest | head | mouth, face |
|---|---|---|---|---|---|
| biped | palms of the kit hands | soles | pelvis; front of the torso 1/3 below the shoulders | head centre (one `head` anchor; the crown is a number, the height `h` uses, §3.1) | face kit: mouth, brow, templeL, templeR, chin, face |
| quad, dragon | — | four soles (`footL`, `footR`, `footL2`, `footR2`) | pelvis; chest | head | snout tip (animals-a.ts:184) |
| bird | — | the ends of the two legs | body centre | head | beak tip |
| bug | — | the end of every leg | body centre | the `head` part, else the front quarter of the body | front of the head |
| fish | — | — | body centre | front third of the body | front tip |
| snake | — | — | — | first segment | its front tip |
| prop-rig creature | from kinds (hand, foot, head, snout, wing) | | | | |

A **joint map** built from kinds and sides (`thighL` → whatever part is the left thigh) lets clips address joints canonically, so a clip still plays on a renamed variant (§4.4), and bugs and spiders whose legs are named `leg0L1` get leg joints by kind and side.

Derivation fails in known places, each with a fixture test: an upright skateboard (0.83 m tall, measured), the concentric discs of car wheels, and false seats on a fridge top, a pool table rim and a car roof (only a `sittable` thing's top or a seat-kind part is a seat).

Measured: all 554 bipeds and 190 quadrupeds get a complete body plan. In the set only the fairy's and the dolly's hand sockets sit more than 0.25 host sizes from their host, and the `shrink()` fix moves them (§8.3); elsewhere such sockets are logged.

### 1.4 What each kind of thing must provide

A **class contract** lists the anchors a kind of thing must have; a figure is classed by rig and props, and a missing anchor is `ANCHOR_MISSING` in the contract test and at bind time.

| Class (how it is decided) | Required anchors |
|---|---|
| every thing | base, top |
| biped (rig) | handL, handR, footL, footR, hip, chest, head, mouth, and the face points brow, templeL, templeR, chin and face |
| quad, dragon (rig) | four feet, hip, head, mouth; a dragon also has `wing` kind parts if it flies |
| bird (rig) | head, mouth, two feet; `wing` kind parts if it flies |
| bug (rig) | head, mouth, ≥ 4 feet |
| fish, snake (rig) | head, mouth |
| prop-rig creature (`alive`) | head; feet or a base |
| mount (`rideable` and `alive`) | a back seat, head, feet |
| seating (`sittable`) | ≥ 1 seat |
| slotted appliance (has slot or inside, `electric`) | slot or inside, and a slider, button or knob control |
| openable (`openable`) | hinge or slider, each with a grip |
| vehicle (`rideable`, not `alive`) | a seat or a stand (wheels are not required: the unicycle has one, a sled or a canoe none) |
| container (`container`) | inside or mouth (rim) |
| holdable (`holdable`) | grip: a handle if it has one, else its centre; food also names a `unit` part if sliceable (§2.7) |
| hat (`wearable` + hat kind) | a grip at the brim |
| structure (§1.9) | base, top; a hinge with a grip per door |
| assembly (an act's `setup` spawns children) | every `setup` attach resolves to an anchor of the right type with a free slot (the toaster's two slices need two slots) |
| assembled thing (an entity with children attached by a build, Phase 3) | classed on its own and those children's anchors and flags together (a board with two wheels on one axle is rideable), the hook for Phase 3's build-a-car; Phase 1 reads each entity's own anchors and props, so a person holding a sandwich is not edible |

### 1.5 Storage, lock file and signatures

- Derivation costs 0.40 ms per figure on average (median 0.26, p99 1.86, max 4.2 ms), 1.49 s for the catalog on top of its 2.12 s build (measured). `scripts/gen-anchors.ts` derives every figure's anchors at build time and ships them by district chunk: about 21,400, the 14,983 generation's deriver finds plus body-plan points and a grip per hinge and slider (a sketch, measured). Full records take 1,937 KB raw and 157 KB gzipped (lean tuples 64 KB) on the sketch, which lacks tips, emits and handle grips, so about 160 KB; 1b re-measures the real format. Clients load the chunks for the words they draw; phones never derive catalog anchors.
- Units, themed models and generated models derive at run time, once per figure, memoised like catalog figures; generated and themed models also cache the result with the model.
- `src/shared/figure/anchors.lock.json` holds the MVP set's anchors (539 in the sketch, 49 KB raw), reviewed in 1b. It is the contract test's expected output, so a change in them is a reviewable diff; anchors outside the set are logged, not locked.
- `AnchorSet.sig` is the sorted multiset of `type:side:hostKind`; `hash` is SHA-256/16 hex of canonical JSON. The catalog has 409 distinct `plan + multiset + size` signatures (measured). The size class joins a cache key only when a program reads size (§4.2).

### 1.6 Resolution and loud errors

`resolveAnchor(fig, ref, field)` finds the anchors a reference names (grammar in §3.2), then applies the field's cardinality rule (§3.2). Names match exactly: canonical names, and in `thing` programs and streamed steps part names too, a part winning only in a `part` field (§3.2). **Nothing prefix-matches.** Today's `findPart` prefix rung (pose.ts:165) turns `head` into `headlightL`; no catalog act needs it (measured), and it goes with v1 (§8.5). An unknown name is `ANCHOR_MISSING`.

Warn codes ride on `EngineEvent {type: 'warn', code, msg, cause}` (the warn event at engine/index.ts:48 gains `code` and `cause`, §2.4):

`ANCHOR_MISSING`, `ANCHOR_AMBIGUOUS`, `NAME_IN_SHARED`, `NO_CLIP`, `EMPTY`, `UNREACHABLE`, `CLAMPED`, `STEP_SKIPPED`, `NO_SLOT`, `BUDGET_STEPS`, `BUDGET_REACTIONS`, `BUDGET_DEPTH`, `BUDGET_BURNING`, `BIND_FAILED`, `TIMEOUT`, `CONTRACT`.

`ANCHORS_STRICT=1` (dev, vitest, CI, the validation harness; not the smoke test's lists outside the set, §9) turns `ANCHOR_MISSING`, `ANCHOR_AMBIGUOUS`, `NAME_IN_SHARED`, `BIND_FAILED`, `STEP_SKIPPED` and `NO_CLIP` into exceptions; in production they are logged, counted per program hash and shown in the viewer. `EMPTY` (an occupant step with nobody there) and `NO_SLOT` are outcomes, not errors.

### 1.7 Theme contract

Colour and fill texture never touch anchors. A **shape** change (the theme workshop) makes a new model that must keep:

1. every part name a `thing` program addresses, or ship a rename map (`{ lever: 'handle' }`); `shared` programs name no parts, so they need nothing;
2. the anchor type multiset;
3. mover kinds, opening sense (which way "open" goes) and hinge axis class (vertical or horizontal);
4. size class, and height within ±25%;
5. each anchor's host kind;
6. each anchor within 0.25 host sizes of where the host's shape says it is.

**Re-proportioning**, used by the theme check and the fuzz variants (§4.4), is defined once: each part's size is multiplied per axis by a seeded factor in 0.7-1.3; a child's `at` is multiplied by its parent's factors; a root-level part's `at` is scaled about the base centre by one figure-level factor per axis, so root-level movers (most of them, §1.3) stay where the body puts them. Scaling a part scales its whole subtree in every look (§7.2).

The contract test runs the model's programs on the re-themed model and compares event sequences (§9). Measured on generation's re-themed toaster (parts renamed shell, handle, slotA, slotB; lever moved left to x −0.2): the same 14 events; lever travel 0.508 of body height against 0.507; toast sticking out 0.415 of its height against 0.393.

### 1.8 Occupancy

Anchors with `slots` take part in an engine-wide **occupancy** table:

```ts
// src/shared/engine/occupancy.ts (new)
export class Occupancy {
  /** 'entityId#anchorName' -> holder ids (actors, or items a catch is waiting for), in slot order. */
  private readonly held = new Map<string, string[]>();
  reserve(holder: string, entity: string, anchor: string, slots: number): number | null; // slot index, or null = NO_SLOT
  release(holder: string, entity?: string, anchor?: string): void;                        // all of the holder's by default
  free(entity: string, anchor: string, slots: number): number;                            // reserved + attached children
}
```

A slot is taken when an entity is attached there (`world.children(id)` with `anchor === '@name'`, as `anchorFor` checks at tasks.ts:858-861) or a running `use` step reserved it. A reserved slot is still free for its holder, whose attach there fills the reservation (`sit` attaches the sitter to the seat its `use` reserved; a caught item fills the hand reserved for it). `use` is a sub-script task (§3.8): reserve → approach → align → perform → release, the release in its `finally`, so it runs on finish, failure, removal of either entity, and preemption. Preemption, by a cancelled script (scheduler.ts:155-166) or by another script's claim on one of the actor's channels (a walk mid-approach), releases it in the same tick however deep the `use` runs (§3.8). Reservations in one logic tick are granted in sorted actor id order: four people told to sit on a three-seat sofa at once get seats in id order, and the fourth gets `NO_SLOT` and runs the program's `else`. Occupancy is rebuilt from attachments on load.

### 1.9 Structures

Houses, towers, mailboxes and lamp posts are structures (`entity.structure`), not figures: `figureOfEntity` returns null for them (transform.ts:29-33), and `operate` reaches them through `findMovers` (engine/index.ts:213-247, structure/joints.ts:73). `structureAnchors(s)` (`src/shared/structure/anchors.ts`) derives the same `FigAnchor` records from the structure's data, in structure-local metres, memoised:

| Structure data | Anchors |
|---|---|
| a `hinge` joint (structure/types.ts:43-66) | `hinge` at `at`; `ax` is the axis of the unit `axis`'s largest absolute component (the well bucket's slide axis [0, −1, 0], structure/gen/props.ts:265, gives y), which classes the hinge while the joint keeps its exact axis; `range` is `amount` turned from radians into degrees; a `grip` on the free edge of the parts that carry the joint |
| a drawn door decal (structure/joints.ts:29-35, operated as `door`, `door_1`..., joints.ts:38-41) | `hinge`, `grip` and `inside` (the doorway). The hinge side comes from the rule the renderer uses today (the door quad's vertex with the smallest dot product with up × the door's outward normal, its width axis; client/render/structures.ts:390-399), moved into shared code so the engine and the renderer agree |
| windows (`window_n` movers, joints.ts:43-53) | `hinge` with a grip |
| `slide`, `spin` and `light` joints | `slider` (travel = `amount`, already metres), `spinner`, `light`, with `ax` as for hinges; `stretch` and `shrink` joints (a rope paying out, water turned off) get no anchor; `operate` reaches them by joint name |
| every structure | `base` at the centre of its footprint on the ground, and one `top`: the upper face of its highest broad roof or floor part (≥ 25% of the footprint, so the store's roof slab at 2.9 m, not its parapet's top at 3.25 m, measured), else the top centre of its box, as for figures (§1.3); a flat roof is also a `stand`. So fences, signboards, lamp posts and mailboxes meet the structure contract (§1.4) |

`thingProps(entity)` gives a structure props from its parts' `mat` (structure/types.ts:10, :18): plank, thatch and shingle → wood (flammable); gingerbread and icing → food; brick, stone, concrete and plaster → stone; glass → glass; metal → metal; water → liquid; stripe, the peppermint candy (structure/index.ts:110), → food; flat, the plain paint on trim, posts and signs (:115), takes the structure's main material. The structure's `mat` is the material of most of its part volume, and the per-part materials go into `props.parts`. Structures then take part in offers, the world line, the kernel and the contract test like figures: the fire-spread digest includes a house, and "open the door" is the one shared `open` for a fridge, a car and a house. A typed structure word builds a structure (server/structures.ts:43), so a typed bench has no seat; the catalog bench has one seat with three slots.

**As built (solid things are solid).** Every figure is built of closed solids, but a container drawn as one block with a door stuck on its front had no inside: the microwave opened onto a flat grey face and a phone put in it vanished into the block (as did a package's contents, a drawer's, a bin's: 107 words in the catalog had an `inside` socket or a cabin seat buried in a solid). Nothing checked that a socket's spot was open space, and the catalog brief said what a container must offer (a socket, a door) but not that it must have an interior. Now `hollowContainers` (shared/figure/solid.ts) runs on every figure the game draws (`getFigure` for the catalog, `buildModel` for generated ones): a solid box that buries an `inside` socket, or a seat behind a door, becomes a shell of walls, floor, roof and back with a lining in a darker shade of its colour, open on the face its door, lid, flaps or drawer cover (a frame round the opening where they do not reach; a drawer opens at the top), and a solid cylinder (a bin, a hamper) becomes staves round a lined floor, open at its lid's end. Plates that went straight through the block (hoops, trims, weave bands) become hoops round its outside, what stood inside dipping into the new floor (the microwave's turntable) stands on it, and the socket goes down to the floor, so what is put in sits on it. A rod between two points that coincide is a stub, never a flat disc. Buildings: a house's top storey has a plaster ceiling under the roof (it looked up into the roof tiles' underside), each upper storey has a floor with a stair up to it along the back wall through a hole in it (a two- or three-storey house was one tall empty shell behind its upper windows), the bunker's ground level has a floor, a tower has a ceiling under its cap, and a hollowed tower's bands are hollowed all the way up (they stood inside it as solid discs). The CI check is tests/unit/solid.test.ts with its audit (tests/unit/solid-audit.ts): render-free, against each figure's signed-distance field, no part is a plane, every `inside` socket's spot is open space with a floor under it and walls round it, seen into from some side with the openers open, and no seat's sitter is inside the body; against each building's mesh triangles (house of each roof and one to three storeys, the demo house, gingerbread, town buildings, witch hut, bunker, towers, lighthouse), from each storey's middle, a floor underfoot, walls all round and a plaster ceiling at the storey's top. Before: 112 findings in the catalog's 3,735 figures (107 sockets buried in a solid, 7 of them in the demo: the microwave, the package, the mailbox, the dump truck's cab, the photo booth, the car, the biplane; 2 flat parts; 3 open containers) and 35 in the buildings (10 rooms with no floor, 10 with no ceiling at their storey, 15 under the roof's tiles); after: 0 in the buildings and, in the catalog, 51 seats and holds inside a one-piece loft or round body (a car, a van, a plane's fuselage, a tent, a pot: a hollow loft needs a renderer change in every look, so the sitter's legs stay hidden in the body as seen from outside; 2 in the demo, the car and the biplane), 5 open-by-design containers (a playpen, a wagon) and 5 with an inner tray or a closed lid, each listed in the test, which fails if a list entry no longer has its finding.

## 2. Properties and affordances

### 2.1 Props

```ts
// src/shared/props/schema.ts (new)
export const MATERIALS = ['wood', 'metal', 'plastic', 'glass', 'paper', 'cloth', 'leather', 'rubber', 'stone',
  'ceramic', 'food', 'liquid', 'flesh', 'plant', 'wax', 'ice', 'foam', 'electronic'] as const;
export const FLAGS = ['flammable', 'meltable', 'toastable', 'edible', 'drinkable', 'conductive', 'magnetic',
  'breakable', 'liquid', 'alive', 'container', 'openable', 'sittable', 'holdable', 'wearable', 'rideable',
  'rollable', 'floats', 'electric', 'magnet', 'sharp', 'soft', 'throwable', 'climbable', 'pourable', 'hot', 'cold'] as const;
export const SIZES = ['tiny', 'small', 'medium', 'large', 'huge'] as const; // largest extent < 0.1, 0.5, 1.5, 5 m, else huge
export const EVENTS = ['heat', 'cold', 'wet', 'impact', 'shock', 'cut', 'magnet', 'noise', 'scare'] as const;

export const EmitSchema = z.object({
  event: z.enum(EVENTS),
  at: z.string().max(40),                 // anchor selector, a set field (§3.2): '@slot' = every slot, '@base'
  when: z.string().max(40).optional(),    // must hold: a state key ('on_fire') or an anchor ('@slider' = its mover is on)
  temp: z.number().min(-80).max(1200).optional(), // °C, for heat and cold
  power: z.number().min(0).max(10).default(1),
  radius: RelSchema.optional(),           // default: the anchor's extent; its `of` defaults to the emitting entity
}).strict();

export const PropsSchema = z.object({
  mat: z.enum(MATERIALS),
  parts: z.record(z.string().max(40), z.enum(MATERIALS)).optional(), // per-part override: { screen: 'glass' }
  flags: z.array(z.enum(FLAGS)).max(12),
  size: z.enum(SIZES),
  mass: z.number().positive().max(1e5).optional(),  // kg; default below
  unit: z.string().max(40).optional(),              // part name of one serving: 'slice', 'sheet', 'phone'
  becomes: z.partialRecord(z.enum(['toast', 'burn', 'melt', 'freeze', 'break']), z.string().max(60)).optional(), // §2.4 rows
  emits: z.array(EmitSchema).max(4).optional(),
  conf: z.number().min(0).max(1).optional(),
}).strict();
export type Props = z.infer<typeof PropsSchema>;
```

The default mass is material density × the sum of the part volumes × a fill factor (0.3 for hollow kinds: containers, vehicles, appliances, buildings; 1 otherwise), not the box volume, which counts the air around a chair's legs.

The toaster's props: `{mat: 'metal', flags: ['electric', 'conductive', 'holdable'], size: 'small', emits: [{event: 'heat', at: '@slot', when: '@slider', temp: 250}]}`. Its lever being down *is* the heat source (named by type, so a re-themed toaster's `handle` works too); no act writes heat.

**Props of a unit.** `propsOf('cheese#slice')` is the owner's props (material, flags, `becomes`, emits) with the size class and mass of the unit part, so a slice taken off the wedge melts like cheese and is small. `propsOf` strips a harness variant suffix (`toaster~mirror`, §4.4) the same way.

### 2.2 Inference and storage

1. **Rules** (free): material from part kinds and names, with colour only breaking ties, since colour names a material for just 20.9% of parts and 17.2% of figures (measured) and makes dark toaster parts rubber. Flags follow from material and kinds (`edible` from food, `holdable` from size ≤ small and not alive, `sittable` from a seat, `openable` from hinges and sliders, `rideable` from wheels plus a stand or seat, or from a quad rig big enough to carry a person; `alive` from any rig but `prop`, while the LLM batch flags prop-rig creatures such as a clam or a ladybug, and unflags rigged toys, so the doll, the dolly, the action figure and the gnome, all small, stay holdable). `holdable` says a thing can be held; whether a given actor lifts it goes by weight (1b): its mass × scale³ at most 0.4 of the lifter's (`LIFT_SHARE`, `canLift` in program/rel.ts), so a man (78 kg) lifts up to about 31 kg, a boy (36 kg) 14 and a baby (9 kg) 3.6. The overrides give the chair (7 kg), the watermelon (10 kg, carried in both arms), the lever (15 kg) and the microwave (15 kg) a hand-set mass and `holdable`: a boy carries a chair or a watermelon, only an adult the microwave.
2. **LLM batch** (in 1b on the MVP set, the rest at scale-out, §8.5): 50 words per request, each with its size, part kinds and anchor names, returning `PropsSchema` JSON; two passes, disagreements to step 3.
3. **Jev second opinion** on disagreements (client in §4.7).
4. **Human spot check**: in 1b every MVP word (about an hour); at scale-out 200 random words, every `magnetic`, `electric` and `edible` call and every rigged thing left not `alive` (about 2 hours).

Storage: `src/shared/props/props.gen.json` (about 220 KB raw, estimate), `props.overrides.json` (hand edits win) and a server `thing_props` table for generated words; `figureProps(word)` returns the memoised merge, and structures use `thingProps` (§1.9).

### 2.3 Materials, meters and the kernel

Entities carry sparse meters, `Entity.sim?: Partial<Record<'temp' | 'wet' | 'brown' | 'melt' | 'char' | 'frost' | 'dmg', number>>`, saved with the world and quantised to 1/4096. Discrete outcomes mirror into `Entity.state` (`on_fire`, `wet`, `frozen`, `melted`, `toasted`, `burnt`, `broken`, `sparking`, `knocked_out`), so the fire and smoke effects (rules.ts:89-98) and the LLM's world line follow them. Meters and states **carry through `becomes`**: toast made from bread keeps its temperature and browning.

Material thresholds (°C; see decision 2):

| mat | density kg/m³ | ignite | burn s | melt | toast | notes |
|---|---|---|---|---|---|---|
| paper | 700 | 230 | 3 | — | — | becomes ash |
| wood | 600 | 300 | 20 | — | — | |
| cloth | 300 | 250 | 6 | — | — | |
| plastic | 950 | 400 | 10 | 160 | — | |
| wax | 900 | 250 | 30 | 60 | — | |
| food | 600 | 300 | 30 | — | 120 | toasting needs the `toastable` flag; cheese, chocolate and butter are also `meltable` at 60 |
| electronic | 2000 | — | — | — | — | broken at ≥ 120, or wet ≥ 0.5 while `electric` |
| metal | 7800 | — | — | — | — | conducts; `magnetic` only when flagged |
| glass, ceramic | 2500 | — | — | — | — | break on impact above 2 or 3 m/s |
| ice | 900 | — | — | 0 | — | becomes puddle |

**The kernel** (`src/shared/sim/kernel.ts`) runs at 10 Hz, every third fixed logic step (§7.6), over *active* entities only (non-zero meters, or inside an emitter's radius), in sorted id order. Local entities (§7.6) are not simulated. Each tick:

1. **Emitters:** `props.emits` whose `when` holds; burning entities (600 °C, radius 0.5 + 0.5 × max(height, width)); and the existing `water_spray` and `rain` effects as wet sources with the radii of today's extinguish rule (2.5 m and 5 m, rules.ts:100-113).
2. **Exchange.** *Contact heat*: a thing attached at an emitter's anchor (slot, inside or pocket contents) while the emitter's `when` holds gets `temp += 1/s × dt × (T_src − temp)`. *Air heat*: inside an emitter's radius but not at its anchor, the rate is 0.15/s × falloff. Otherwise it cools toward 20 °C at a rate set by its size class: tiny and small 1/s, medium 0.3/s, large 0.1/s, huge 0.03/s. An emitter never heats its own entity, so a toaster can't pass 120 °C and break itself. Wet rises 1/s in rain or spray and dries at 0.05/s.
3. **Thresholds:** rows of the reaction table (§2.4) fire on crossings, with a 0.5 s cooldown per entity and row.
4. **Quantise** every meter to 1/4096.

Kernel arithmetic is limited to + − × ÷ √ min max floor (no `exp`, `sin` or `pow`), so every JS engine gives the same bits. Measured on a 220-body prototype (MAX_ENTITIES is 220, src/shared/types.ts:120): median 0.026 ms per tick in a town scene (p99 0.25, max 0.44) and 0.057 ms in a dense all-flammable one (max 0.87).

### 2.4 Reaction table

Rows are data in `src/shared/sim/reactions.ts`. A row can set states, swap the word (`becomes`), start effects, or `call` a verb on the reacting thing: that is how "the toaster triggers that object's melting animation".

| When | Requires | Outcome |
|---|---|---|
| in contact heat at temp ≥ toast (120) | toastable | brown += 0.21/s, only while in contact heat; brown ≥ 0.5 → `becomes.toast` (bread → toast, which is toastable too); ≥ 1.0 → `becomes.burn` (→ burnt toast) and smoke |
| temp ≥ melt | meltable | melt += 0.5/s; melt ≥ 1 → state melted and drip particles, then `becomes.melt` if set (ice → puddle), else `call melt(self)` |
| temp ≥ ignite | flammable, wet < 0.3 | on_fire; char += 1/burnS per s; char ≥ 1 → `becomes.burn`, else remove (fade) and spawn `ash` |
| temp ≥ 120, or wet ≥ 0.5 while electric | electronic or electric | shock event, sparks, state broken, lights off |
| wet ≥ 0.5 | on_fire | on_fire false and steam |
| temp ≤ 0 | liquid, alive or food | frost += 0.2/s; ≥ 1 → frozen, and `becomes.freeze` if set |
| impact speed above the brittle limit | breakable | broken, `becomes.break` |
| impact | soft or rubber | bounce: hop scaled to its own height |
| impact above 3 m/s, shock, cut, or heat above 60 °C | alive, or breakable | dmg += the row's amount (impact (v − 3)/5, shock 0.5, cut 0.3, heat 0.1/s); dmg ≥ 1 → `knocked_out` and `fall_over` if alive, else broken |
| magnet in range | magnetic, mass ≤ 20 × the magnet's | pulled at min(4, 0.5 + 2·power/d) m/s, d the distance in metres, to the emitting anchor and attached; later arrivals stack along its normal on the previous one, at most 8 |
| shock | conductive and touching | passes the shock on (depth ≤ 4) |
| noise, scare | alive | a percept for its mind (§5) |
| a **directed delivery** (its host's emitter heating it in a slot or inside, an impact, a thrown arrival, a magnet pull) that no row can match for this thing at the source's strength | — | `inert`, once per (entity, source) episode: contents hop out of the slot, a thrown thing bounces |

**As built (appliances act on what is in them, and it lasts).** Before, a microwave only heated (110 °C), so a phone, a fork or an egg in it did nothing and "Mmmmmmmm... Ding!" was all; in the demo 8 of 37 things that fit showed anything and 3 kept a state. Now what an appliance does to a thing is one table, `PROCESS_TABLE` in src/shared/sim/appliances.ts: a **process** (`radiate`: a microwave's waves; `heat`: a toaster's slot or an oven; `cold`: a fridge; `wet`: water; `shock`: metal in a live slot) × a **content class** worked out from the thing's material and flags, first match wins (`alive`, `electronic`, `metal`, `bursts`, `pops`, `puffs`, `watery`, `flammable`, `inert`). A cell gives what is seen at once (an effect and a line), what goes on while it lasts, and a result after a dose (seconds of exposure) or a temperature: lasting states, the host's states, a char floor, lights off, a lit flame, a new scale, and a beat (effect and line). Radiation is a new event, `radiate`, emitted by the microwave's props `@inside` while its turntable turns (so the click act and the `cook` verb both do it, and nothing else in `cook` heats); the kernel accrues a `dose` meter on what is inside and three rows (`radiate`, `radiate_during`, `radiate_result`, reactions.ts) play the cell: a phone sparks ("Bzzt! Krrk-krrk!") and after 1.5 s goes POP, broken, charred and smoking; a fork arcs and chars; an egg or a sausage bursts and gunks the microwave; popcorn pops and grows; a marshmallow puffs up; food and drink heat with steam; paper, chocolates and a candle catch fire (a fire inside an electric thing breaks it too: it heats past 120); a living thing refuses and hops out. New flags `bursts`, `pops` and `puffs` come from the word in inference (egg, sausage, popcorn, marshmallow...) and the props prompt. A metal thing in a live slot (an electric host's `@slot`, not broken) zaps once per time it goes in: sparks and "BZZZT!", the thing chars, and the nearest person within 1.6 m jolts (shakes, sparks, surprised face, hair on end via the `frazzled` state for 3 s); the player yelps as narration. Lasting states and their consequences: **broken** and **charred** stay (saved, replayed), a broken electronic thing does nothing when used: its buttons become "Try to call someone" and the like and only fizzle ("*bonk* ...nothing. It's dead."), typed commands that call its verbs fail with that line, clicking it fizzles, and the evil button no longer offers gadget pranks with it; a charred page crumbles when read, a **soggy** one (paper wet ≥ 0.5, clears once dry) has run ink; **frozen** drink can't be drunk until it thaws (frost falls 0.1/s above 0 °C, dripping); **hot** (≥ 50 °C, off below 40) and **cold** (≤ 6 °C, off above 10) fade with the air, slowly for watery things (they exchange heat at a tenth of the rate between 0 and 100 °C), and eating something burnt, hot or frozen gets its own line ("*cough cough* Ugh, burnt!", "Hot! Hot! Hot!", "Brain freeze!"); **burst**, **popped** and **puffed** keep their look. Things done put "Take X out" first. Looks: a `crack` level (`uCrack`, broken → pale crack lines over darkened bright parts), a char floor of 0.4 when charred and a melt floor of 0.7 when burst; new particle specs `arcs`, `splat` and `popcorn`. The sweep (tests/unit/appliances.test.ts) puts every holdable or living demo word (and egg, popcorn, marshmallow) through each process and checks the table's expected state and effect come up, that every class with an expectation was met, and that no device button that worked before still reads the same once it is broken; with `APPLIANCE_AUDIT` set it writes the full table. After: microwave 30 of 37 things that go in show something and 25 keep a state; toaster 9 of 10 and 6; fridge 45 of 56 keep `cold` (1 before); water 13 lasting (8 before). All rows are arithmetic at the kernel step in id order, so replays digest the same.

Two rules keep this calm. Undirected exposure (rain on a lamp post, a heater's air warming a sofa) never produces `inert`, so the world doesn't twitch in rain. A thrown item arriving at a target that has reserved a hand for it (a `catch`, §10 example 9) attaches to that hand and emits `caught` instead of `impact`.

**Causes.** Every event and warning carries `cause: {cmd?: string; actor?: string; verb?: string}`, the command, entity and verb that led to it through emitters and reaction chains. Budgets count per `cause.cmd`, the viewer groups warnings by it, and Phase 2's narrator and D&D rules read it.

**Budgets**, each warning when hit: reaction depth ≤ 4; ≤ 64 events, ≤ 4,000 pair checks (round-robin over the three logic steps) and ≤ 24 transitions per tick, with work over a budget deferred to the next tick, never dropped; ≤ 64 reaction firings per command. Today `Rules.onEvent` (rules.ts:87-119) has no budget.

**Fire has no cap** (decision 6): any number of things can burn at once, as in Minecraft, and fire scales instead of being limited. Spread checks go through a uniform 2 m spatial hash rebuilt from active entities each kernel tick, so a burning thing tests only the cells around it, and the cost grows with the number of burning things, not the square of the world's size. A big fire takes longer to spread, never stops spreading: pair checks over the budget wait for the next tick, in round-robin order, like Minecraft's random ticks. Every fire ends by itself, since burning raises `char` until the thing becomes its `becomes.burn` or ash (§2.4), so a fire stops when its fuel runs out. Fire, smoke and steam are drawn by one GPU particle system (§7.7). A per-world switch, like Minecraft's fire-tick rule, turns spread off (default on); ignition by a direct source (a match, a toaster, lava) still works when it is off. The kernel owns fire and water: today's extinguish path (rules.ts:100-113, with delays of up to 1.5 s) is deleted, and water puts a fire out within 0.5 s of reaching it (wet rises 1/s and `on_fire` clears at 0.5).

### 2.5 Looks for states

Generic looks are uniforms, not new meshes: `uBrown`, `uChar`, `uWet`, `uFrost`, `uMelt` and `uTime`, added through `chainShaderHook` (tint.ts:44-53) with a constant cache key and set on the materials each figure already owns, so there are no new shader programs or draw calls. Melt sags vertices toward the base: `y' = y − uMelt·k·(y − yBase)`, `x' = x·(1 + 0.6·uMelt·(1 − y/H))`. `sparks` and `drip` join `SPECS` (effects.ts:31-42), sharing the 320-particle pool (effects.ts:77). Uniforms and kernel are profiled on a mid-range phone in 1d, behind a per-world kill switch.

### 2.6 Offers: affordances as one query

```ts
// src/shared/engine/offers.ts (new)
export interface Offer {
  id: string;          // stable: `${verb}:${target}:${anchor ?? ''}`
  target: string; verb: string; anchor?: string; slot?: number;
  class: 'act' | 'interact' | 'evil';   // a motion aimed at something (swing, stab, throw); open, use, sit, talk; harming or stealing
  ok: boolean; why?: 'no_slot' | 'too_big' | 'too_heavy' | 'unreachable' | 'busy' | 'state';
  dist: number;
  utility: number;     // static value of the verb for this actor and target
  score: number;       // utility in context: distance, the target's state, what the actor holds, recent commands
}
export function queryOffers(engine: Engine, actor: string,
  o: { target?: string; radius?: number; verbs?: string[]; classes?: Offer['class'][]; reflex?: boolean; limit?: number }): Offer[];
```

Each verb's needs are precompiled against every figure's anchors and props into a static table (word → verbs), for the role an offered thing fills. When the querying actor can fill `self` (a person and `sit`, `eat`, `open`), the thing fills `target`, else the verb's first other role (`item` in `eat`, `other` in `handshake`); otherwise the thing fills `self` (the toaster's `insert` and `toast`), the actor only starts the verb, and an `item` role takes what the actor holds. A query checks only what changes (free slots, open or closed, on fire, distance, the actor's own needs); `pick_up` says `too_big` for a thing longer than 0.8 of the actor's height and `too_heavy` for one past what it lifts (§2.2). Results sort by `score` descending, then `dist`, then `id`. Measured: under 0.1 ms per target, under 0.3 ms per radius query. `queryOffers` ships in 1b with stub verbs (sit, open, pick up, eat); the 1d library fills the table. Three users:

- **Jev console buttons** (Phase 2, not blocked): A = the top `act` offer by score (swing, stab), X = the top `interact` offer (open, use), the two contextual buttons = the next two offers, and the evil button = the top `evil` offer.
  *As built (the player's buttons, ahead of Phase 2):* the player has hands. `engine.hold(id)` takes a thing into them (`world.player.held`, saved with the world) and `engine.release(how, onto?)` lets go: `drop` (it falls onto what is under it), `place` (onto a thing's top), `throw` (along the view) or `eat` (food). Both are command-log inputs, so replays and digests keep them. A carried thing rides before the eyes, a little below where the player looks, so in first person it shows between the hands. A program that attaches it or moves it (the toaster's `insert`) takes it out of their hands. The offers count it as what the player holds, and the command LLM's world gets a `HELD:` line. Four buttons (`planActions`, shared/engine/player-actions.ts; keys F, Q, G, X on a desktop) read the offers on what the player looks at: **interact** (the thing's own act, as a click), **pick up / drop**, **use** (what is carried with the thing, the best verb that binds: "Put cheese in toaster", "Feed slice of bread to dog", else "Put cheese on table"; with empty hands the thing's own verb, "Toaster: toast"), and **eat / throw** what is carried, or call a creature over. They run as a typed command's `call` step would, with no LLM. On a phone the target is the thing drawn nearest the middle of the view within 5 m (a thing inside another's slot counts as the other), or a thing tapped in the last 8 s. The walk pad is a fixed, faintly drawn ring in the bottom-left corner: touches outside it look around or tap, on either half of the screen.

  *As built (the player's body):* a command can make the player do something. A step that names `player` as what a body op works on (`move`, `anim`, `reach`, `use`, `operate`...), as what is attached to, by an anchor (`player@hand:r`), or as a call's `self` (or another role the verb's programs give needs) gives the player a **body** (`engine.embody`, shared/engine/body.ts): an entity `player_body`, a code-drawn person (the avatar's word when it has a figure, else `man`) at the avatar's height, where the player stands and facing where they look, with what they carry in its right hand. Its arrival is a logged input (`embody`, with the person and height), so replays make the same body; the step's references to the player then name it, except a place's `of`, a `face` and a `say`'s id, which stay the player's (a say is narration). While a command drives it, the player goes where it goes and turns the way it faces (each logic step: derived, not logged); when no command does and it sits on nothing, the player has their place back where it stands, holding what its hands held (through the hold path, so it rides in front), and it is removed. Sat on a chair or a horse, it stays until the player pushes to walk: `free('stand')` runs `stand_up` on it, then hands back. Pushing to walk while a command drives it is held off and builds struggle (looking round never does), which drains when they let go; 1.2 s of it is `free('struggle')`: what drives the body is cancelled and the player stands where it stood ("You break free"). Both `free`s are logged inputs. The body is not in the world line (what it holds is the player's `HELD`), the offers, picking or the player's collisions. Third person draws the body in place of the avatar. First person rides it calmly (client/app/ride-cam.ts): the view keeps looking where the player looked, the player may look round all along, and until they do it turns toward where the body faces no faster than 1.4 rad/s and tilts toward a reaching hand within −0.8..0.15 rad (and back to where they looked once the player has their body back). The eye is over the body's feet at the player's eye height while it stands or walks, so a stoop, a lean, a bow or a gesture never rocks it, and the body's real eye (damped, at most half its height over the seat) while it sits, lies or rides; it never rolls, stays above the ground and under what hangs over it (the top bunk over the bottom one: `headroom` over the parts of the things near it, body.ts), and waits outside a thing the body goes into (the frame of the bunk bed it climbs) until the body has sat down on it, for up to 4 s. The body is not drawn; the first-person arms viewmodel acts out what its hands do (see §8's "As built (first-person arms viewmodel)"). The router reads a subject "I", "me" or "myself" as the player ("I pick up the cheese" is `call pick_up {self: player, item: cheese_1}`, no LLM), the request engine has a man standing in for the player so the ladder's dry bind passes, the validator checks the player's anchors on a person's, and the command prompt says "I" can be the actor. With empty hands, the **use** button offers what the player does to the thing themselves when the thing has no verb of its own ("Sit on chair", "Open door", "Eat toast"; else on **extra**). A click act whose first step makes a person who then gets on the thing (the bunk bed's boy to the top bunk, the chair's sitter; v2 acts only) is the player's own when they click it (`castPlayer`, body.ts): they walk over and do it in their body, staying up there until they walk off, rather than a stranger appearing who looks just like them (the "clone" on the bunk bed). It runs as an unlogged command of theirs inside the logged poke, so a replay's poke does it again.

  *As built (the evil button, mischief round two):* everything on the evil button (Z, program/mischief.ts) is animated, not only said. The player's body always does something: what they hold is thrust at the victim with the arm (so the item moves), or carried to the mouth first for what is spat or blown; an item lying near does its own move; empty-handed they point or do the entry's gesture. Whatever lands from a distance flies there as bits (`shot`: watermelon seeds as little black lumps from the mouth, a spit-take as water blobs, ash and fart clouds as grey fluff, a burp as white puffs; an entry with a `hit` and no `launch` or contact gets one from its hit by default, `shotFor`), spawned at the mouth, hip or item and arcing to the victim's head or feet one after another, popping as they land. The victim flinches as it lands, wipes their face when it is wet (`wipe` beats), staggers before a knock-out; reactions otherwise are the tag tables' as before. A test plays every entry of both sets in the lab and checks the player's body or the item moves, the victim's body reacts, and that what lands at range travelled from the doer to the victim (tests/unit/mischief-anim.test.ts). Fire sources set things alight for real (`ignite`): holding a candle (or a lantern, a lighter) and looking at something that burns offers "Set sofa on fire", at a person "Set woman's hair on fire", at an animal its tail; a campfire or fireplace flicks an ember. The item's flame is lit for real (`on_fire` on a contained flame), an ember flies, and the victim's `on_fire` is set so the kernel burns and spreads it (a sofa catches the rug beside it); a person yelps, runs, pats their hair out with one hand and the other (put out with a hiss of steam) and glares; an animal bolts and rolls it out; bystanders shout "FIRE!" and step back from the heat by themselves. A thing that cannot burn gets the item's other entry. The butt smack is its own look target: the client passes the crosshair's (or the click's or tap's) hit point to `planActions(engine, target, at)`, and `lookZone` maps it to `butt` when it is behind the person's hips (the way their chest faces) and from a little below to a little above the hip point; there, and only there, the button is "Smack her ass" (an adult only), and the smack is never in the rotation elsewhere on them. The point only chooses what the button offers; what it does is logged as steps, so replays never read it. Every direct prank is also a library verb (`smack_butt`, `wedgie`, `wet_willy`, `noogie`, `fart_at`, `moon`, `flip_off`, `swear_at`, `burp_at`, `spit_at`, `fake_sneeze`, `spitball`, `raspberry`; verbs-react.ts, not offered), `{self, target}`: a call plays exactly the button's steps (`prankSteps`, run by the call in place of the stand-in steps), done by whoever the command names (someone else walks up first), and to a child the doer only shakes their head. The system prompt lists them and says rude slapstick pranks are in bounds, to call the verb and never refuse or lecture, with groping the one line (the target slaps the hand away); the mock answers "I smack her butt" with the call.

  *As built (dialogue suggestions):* looking at or tapping a creature (a person, humanoid or animal, `canTalk`) shows three lines to say to it as speech-bubble chips at the top of the action buttons' column (client/ui/talk.ts; keys 1, 2 and 3 on a desktop unless the command box has focus), clear of the walk pad and the command bar on a phone. They come from `POST /api/worlds/:slug/talk {mode: "suggest", target, name?, history, context}` (server/routes/talk.ts, prompt server/llm/talk-prompt.ts): a job call on the command model, 120 tokens at most, asking for one friendly line, one asking the character to do something it could do here, one silly or curious, each at most about 40 characters. The model is shown words only (the character, its name, look and what it carries, the words near it in A-Z order, what the player holds, the conversation), so that message is the server's cache key and walking round the character asks nothing again; the client also caches by character and state (`suggestKey`: its look, what the player holds, the conversation). Until they come (1.2 s grace), or when the model is away, slow (4 s), over budget or writes nothing usable, the templated lines from the character's kind and word (`fallbackLines`, shared/talk.ts: a dog's "Who's a good boy?", a blacksmith's "Can you make me a sword?", "Want my cheese?" when holding cheese) show, replaced when the real ones arrive. A chip is a turn: `mode: "say"` streams NDJSON like a command, the character's reply as a `say` step and then up to four steps it does (gestures, a face, coming over, a library `call` such as fetch, sit, dance or give to the player, or a new verb through the ladder), each through the command validator; a step whose actor is not the character is left out. The client opens one script with the player's own line in it (`say` by `player`: the engine says it though the player is no thing, drawn low on the left in first person, over the avatar in third, over the body when there is one) and streams the server's steps into it, so the turn is in the command log and replays. Each character's last six lines are remembered on the client and sent with its requests; the chips stay greyed until the answer is said. A turn spends from the command budget (per-IP and per-world limits, the daily cap); suggestions that call the model have their own per-IP limit (40 a minute) and daily count (`talk:<day>` in the usage table, `talkToday` in /api/health, capped at four times the command cap, then templated). Both are logged in `commands` (`[talk] dog: Want to play fetch?`, `[suggest] dog`) with their tokens and cost. The mock answers both jobs (`mockTalk`).
- **Minds** (§5): score picks among offers.
- **The LLM's world line**: `does:` with up to three verbs per entity (§6).

### 2.7 Units: putting a slice of something in

If the whole thing doesn't fit, a program can insert one **unit**: the part named by `props.unit`, taken off as its own entity. The piece machinery already makes `word#part` a figure (`getFigure`, figure/items.ts:312-320, through `pieceFigure`, pose.ts:107-130, for any named part).

**Fit uses the principal box.** Many unit parts are drawn turned (`srot`), so their world box is bigger than the thing: `paper#sheet` is 0.210 × 0.006 × 0.297 m but its world box is 0.249 × 0.006 × 0.323 (turned 8°); `smart phone#phone` is 0.080 × 0.154 × 0.011 but 0.040 thick (tilted −12°). `fits` (§3.4) and the postconditions use each unit's principal box, measured with the part's own rotation removed: slice of bread 0.122 × 0.115 × 0.014, toast 0.020 thick, `cheese#slice` 0.012 × 0.110 × 0.120, and `watermelon#slice` 0.190 × 0.110 × 0.037, which does not fit the toaster's 0.032 m slots.

**Attaching turns it to fit.** `Entity` has only `yaw` and a sprite `tilt` about z (src/shared/types.ts:52, :70; view.ts:249-251), so a sheet attached as it lies would go in flat. `Entity.rot?: Vec3` (new, degrees, applied inside yaw and tilt) is set when a thing is attached at a slot, inside or pocket anchor: its thinnest principal axis goes across the opening, the middle one along it and the longest down into it. Detaching clears it.

**Saying it.** Today "slice of cheese" resolves to the whole wedge through the tail rung (vocab.ts:99-105) and "cheese slice" to nothing (measured). Words resolve in **one order** in the engine, server and validator:

1. the exact figure key (figure/items.ts:309), so "slice of bread", an act-only prop, is itself;
2. the **unit rung**: `(slice|sheet|piece|wedge|bit) of X` and `X (slice|sheet|piece)` return `X#<unit>` when X has a `props.unit` part, with `how: 'unit'`; `Vocab.entry` builds it from the piece figure (today it needs a manifest row, vocab.ts:152-165);
3. the server vocabulary's exact, alias, tail and fuzzy rungs (vocab.ts:84-120).

A tail or fuzzy hit for a word with no exact entry is accepted only if Jev confirms the sense (one question in the same `ask` call, §4.7); otherwise the word is unknown and starts a model job (§4.6). Measured today: fuzzy turns "lightsaber" into "lighter" and "e-scooter" into "scooter", the tail rung turns "slice of bread" into "bread", and "segway" and "hover board" resolve to nothing.

## 3. The act language, version 2

v2 replaces today's step language (schema.ts:9-187; act.ts:24-62) in click acts, cached programs, models' acts and streamed commands. Today's ops keep their meaning with typed fields, and v2 adds measures, anchor references, roles with needs, conditions and eight ops (`src/shared/program/schema.ts`); `build`, `sky`, `set.params` and `remove all` appear only in streamed commands (§3.10). Typed commands move to v2 in 1b and the MVP set's clicks in 1c (§8.2); other clicks stay v1 until scale-out deletes `StepSchema` and its parser (§8.5). Every v2 object is `.strict()` (an unknown key is a parse error), because zod 4.6.7 strips unknown keys and today's tuple `.catch(undefined)` (schema.ts:136-137) silently drops `move: [0, '0.5h', 0]` and plays a stripped `unit: 'part'` move in metres (measured).

### 3.1 Measures

```ts
export const UNITS = ['h', 'w', 'd', 's', 'r', 'travel', 'leg', 'reach', 'm'] as const;
export const RelSchema = z.object({
  v: z.number().finite().min(-50).max(50),
  u: z.enum(UNITS),
  of: AnchorRefSchema.optional(), // default: the anchor or part the step acts on, else the role itself
}).strict();
export type Rel = z.infer<typeof RelSchema>;
/** A length: a measure, or the current height of an anchor above the ground under its entity. */
export const LenSchema = z.union([RelSchema, z.object({ y: AnchorRefSchema }).strict(), z.literal(0)]);
```

The unit names the extent, and so the axis, that `v` is a fraction of:

- `h`, `w`, `d`: height (y), width (x) or depth (z) of a role's body, or of an anchor's `ext` (w = across, d = along, h = depth), else of its host part's box. A role's `h` is its **crown height** when it has a head (the top of the head at rest) and its box height otherwise: the box overstates it by more than 10% on 110 of 554 bipeds (measured). Lengths come from the figure (box, kit) × the entity's scale, never from the vocabulary height `Entity.heightM` that `renderHeight` uses (sizing.ts:23-25).
- `s`: the largest extent of the part, anchor or role, so a lever 1 cm thick that moves 9 cm is `{v: 0.8, u: 's'}`, not 9 of its thickness.
- `r`: a wheel or ball radius. `travel`: a slider's travel. `leg`: leg length (for legless rigs, half the body length, §7.5). `reach`: arm reach.
- `m`: metres. Cached programs use it only for world-scale distances (`move.by`, a place's `dist`, `near.within`), and the validator rejects it in their part motions (§4.4); streamed commands may use it anywhere (§3.10).

Every unit but `m` scales with the entity. Measures become metres **when the task starts**, at the current scale, so a toaster grown earlier in the same script gets the bigger travel.

### 3.2 Anchor references, cardinality and program classes

```ts
// role | role.name | role@type[:side] | role%kind[:side][.type]
// e.g. 'self', 'self.brow', 'self.slot2', 'self@slot', 'self@hand:r', 'self%hat.grip', 'target%door:l.grip', 'g', 'toaster_1@slot'
// The role part is a declared role, a bound name or, in a streamed step, an entity id. Ids are [A-Za-z0-9_],
// up to 35 characters today ('declaration_of_independence_1_quill', 'odin_1_ravenL'; measured). Names are
// [A-Za-z0-9_]; a part named otherwise can't be named until scale-out renames it (§1.2).
export const AnchorRefSchema = z.string().regex(
  /^[A-Za-z0-9_]{1,64}(\.[A-Za-z0-9_]{1,40}|@[a-z]{2,8}(:[lrc])?|%[a-z_]{2,16}(:[lrc])?(\.[a-z]{2,8})?)?$/);
```

- `role` alone is the role's entity, or an anchor bound by `pick`, `use … as` or `each … as` (bound names share the role namespace).
- `role.name` matches a canonical name exactly. In `thing` programs and streamed steps it may instead name a part: in a point field the part itself, its box centre and size (`self.cueball`, example 7); in `operate`, a mover part or a structure's joint (§1.9). A name that is both (the stool's `seat`, the tree's `top`, a biped's `head`) is the part in a `part` field and the anchor elsewhere.
- `role@type[:side]` matches every anchor of that type (and side), except that in place and point fields `role@top` is the derived top alone (§1.3).
- `role%kind[:side]` matches parts of that kind. In a `part` field or a measure's `of` it takes the highest such parts in the tree, each with its subtree, and several are ambiguous (a car's four wheels, a dresser's drawers, two shoes) unless a side, `pick` or `each` picks one. The one exception is the grouped kind, `hat` (§1.1): hat parts hung from one parent are one group, posed as one rigid body about their combined box and measured by it. So a cap's `hat_cap_0` and `hat_cap_1` (accessories.ts:27) are one hat; 178 of the 244 bipeds with hat parts have 2 to 7, each set hung from one parent (measured). With `.type`, the anchors of that type hosted on those parts (`self%hat.grip` is the brim of whatever the hat part is called; a hat group has one grip, §1.3).
- An anchor in a `part` field (a type reference, a bound name or a canonical name) means its host part for `pose`, `detach` and `reattach`, and for `operate` the mover it belongs to: its own for a hinge, slider, spinner or light, its hinge's or slider's for a grip (`operate part: g` in example 4).

How many anchors a reference may match depends on **the field it is in**, the same everywhere (binder, runtime, validator, offers). Every reference field of §3.1, §3.4 and §3.5 is in one row:

| Field class | Fields | Several matches | No match |
|---|---|---|---|
| place | `attach.where`, `use.at` | the first free one, in canonical order, that the entity fits (with `attach.unit`, the entity or else its unit), chosen when the step starts; only openings test the fit, however named (§3.4), except at a name bound by a `use … for` the same item, which tested it | none free that fits: `NO_SLOT`; `use` runs its `else`, and `attach` is skipped with `STEP_SKIPPED` |
| point | `part` fields (`operate`, `pose`, `detach`, `reattach`), `reach.to`, `reach.bring`, `pose.move.to`, `pick.to`, a place's `anchor` (`spawn.at`, `move.to`, `roll.to`, `effect.at`), `emit.at`, a measure's `of`, a length's `y`; and the fallbacks, a place's `alt` and `reach.alt` | `ANCHOR_AMBIGUOUS` at bind, so validation fails: write `pick`, `each` or a side | `ANCHOR_MISSING`, but a place's `anchor` and `reach.to` first fall through to their `alt` entries, resolved when the step starts (§3.7) |
| entity | a role in an `Id` field (an op's `id`, `face`, `rel.of`, `attach.to`, `use.for`) and the role fields of conditions | a `many` role runs the step once per member, together (§3.3) | — (roles are bound before the program runs) |
| occupant | an `Id` field given an anchor (`self@slot`, `self.slot2`, a bound name) | in an op's `id`, every occupant of every matching anchor, as of the step's start, and the step runs once per occupant, together; in `face`, `rel.of`, `attach.to` and `use.for`, the first occupant | the step does nothing and notes `EMPTY` |
| test | `free`, `fits.into`, `has.anchor`, `has.kind`, emitters' `when` | true when any matching anchor (for `kind`, part) passes | false |
| set | `each.in`, `pick.from`, props `emits.at`, needs | all of them | `each` does nothing; `pick` warns `ANCHOR_MISSING` |
| role value | `call.roles` values, with their own grammar (§3.5): an entity, or `entity.hint` (§3.3); never an occupant reference | — | an unknown entity is `BIND_FAILED` when the call binds; a hint that names no anchor warns `ANCHOR_MISSING` and is ignored |

`operate.part` may also be a list of point references (≤ 40, the most movers `operateFigure` runs at once, engine/index.ts:305), so one step works a group ("gates" becomes gateL and gateR, §8.2).

Every program has a **class**:

- **`shared`** programs (the verb library, LLM-written verbs, anything cached under a `ProgramKey`) may use roles, types, kinds and canonical names only. A part name in one is `NAME_IN_SHARED`, a static error. They are validated on a variant with every part renamed and only kinds kept (§4.4), so one that passes cannot depend on an author's part names.
- **`thing`** programs (one word's own click acts, converted or LLM-written, and a generated model's acts) may also use part names. They are cached by word and model hash, and validated on the renamed variant through that model's rename map.

### 3.3 Roles and needs

```ts
export const NeedSchema = z.object({
  anchors: z.array(z.string().regex(/^[a-z]{2,8}(:[lrc])?$/)).max(8).optional(), // ['seat'], ['hand:r', 'mouth']
  flags: z.array(z.enum(FLAGS)).max(8).optional(),
  not: z.array(z.enum(FLAGS)).max(8).optional(),
  rig: z.array(z.enum(['biped', 'quad', 'bird', 'dragon', 'fish', 'bug', 'snake', 'prop'])).max(8).optional(),
  kinds: z.array(z.enum(PART_KINDS)).max(4).optional(),
  many: z.literal(true).optional(),   // the role is a set of entities ("everyone claps"); steps on it run for each, together
}).strict();
export const RolesSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,15}$/), NeedSchema)
  .refine((r) => 'self' in r, 'a program needs a self role');
```

`self` runs the program (the person for `sit`, the toaster for its click). Needs are the binder's checks (`BIND_FAILED`, never a silent drop), the offer table's filter, and the **read set** cache keys are projected on (§4.2). A role value in a `call` may carry a **hint**, `entity.name` (`fridge_1.slider` for "open the freezer"), which `pick … by: 'primary'` applies first (§3.5): a canonical name, or in streamed calls and `thing` programs a part name.

A role's **guaranteed anchors** are the types its needs list plus those the class contract (§1.4) requires of every thing the needs admit: base and top always, a grip with `holdable`, and with `rig: ['biped']` the biped's hands, feet, hip, chest, head, mouth and face points (brow, templeL, templeR, chin, face). The static check (§4.4) and the binder (§3.7) work from this set.

### 3.4 Conditions

```ts
export type Cond =
  | { fits: string; into: string; unit?: true }       // the role (or, with unit, its unit) fits a free matching opening
  | { free: string }                                  // a matching anchor has a free slot
  | { has: string; flag?: Flag; anchor?: string /* type selector, 'hand:r' */; kind?: PartKind }
  | { mat: string; is: Material }
  | { held: string; by: string }                      // attached at one of `by`'s hand, chest or mouth anchors
  | { liftable: string; by: string }                  // holdable, and light enough for `by` to lift (§2.2)
  | { state: string; key: string; eq?: boolean | number | string }
  | { meter: string; key: Meter; gte?: number; lt?: number }
  | { cmp: [Len, '<' | '<=' | '>' | '>=', Len] }
  | { near: [string, string]; within: Rel }
  | { chance: number }                                // the command's seeded stream, never Math.random
  | { not: Cond } | { all: Cond[] } | { any: Cond[] };

const Role = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);   // a role, a bound name, or in a streamed step an entity id (§3.2)
export const CondSchema: z.ZodType<Cond> = z.lazy(() => z.union([
  z.object({ fits: Role, into: AnchorRefSchema, unit: z.literal(true).optional() }).strict(),
  z.object({ free: AnchorRefSchema }).strict(),
  z.object({ has: Role, flag: z.enum(FLAGS).optional(), anchor: z.string().regex(/^[a-z]{2,8}(:[lrc])?$/).optional(),
    kind: z.enum(PART_KINDS).optional() }).strict(),
  z.object({ mat: Role, is: z.enum(MATERIALS) }).strict(),
  z.object({ held: Role, by: Role }).strict(),
  z.object({ liftable: Role, by: Role }).strict(),
  z.object({ state: Role, key: z.string().max(32), eq: z.union([z.boolean(), z.number(), z.string().max(40)]).optional() }).strict(),
  z.object({ meter: Role, key: z.enum(METERS), gte: z.number().optional(), lt: z.number().optional() }).strict(),
  z.object({ cmp: z.tuple([LenSchema, z.enum(['<', '<=', '>', '>=']), LenSchema]) }).strict(),
  z.object({ near: z.tuple([Role, Role]), within: RelSchema }).strict(),
  z.object({ chance: z.number().min(0).max(1) }).strict(),
  z.object({ not: CondSchema }).strict(),
  z.object({ all: z.array(CondSchema).min(1).max(8) }).strict(),
  z.object({ any: z.array(CondSchema).min(1).max(8) }).strict(),
]));
```

**fits**: with the item's principal extents (§2.7) sorted e0 ≤ e1 ≤ e2, it fits when e0 ≤ across and e1 ≤ along of the opening's `ext`, and sinks min(0.6 × e2, 0.9 × depth), keeping today's 0.6 sink for slots (transform.ts:50). With `unit: true` the whole is tried first, then its unit. Only openings test the fit: slot, inside and pocket anchors, in a `fits` test and in a place field however they are named (§3.2), so a slot bound by `pick` refuses a watermelon too. On any other type (a top, a seat, a hand, a mouth, a grip) everything fits and `slots` alone limits it, so a person can `use` a watermelon's top to bite it (§10 example 3) and a sombrero goes on a man's head. In the set only the piggy bank's penny (objects-07.ts:2820) fails it (§8.2); 6 more of the catalog's 25 attaches to a named slot or inside socket wait for scale-out (§8.5). Conditions are evaluated **at run time**, when their step starts, on the live world.

### 3.5 Steps

```ts
const T = z.number().finite();
const Sec = T.min(0).max(20);
const Deg = T.min(-1080).max(1080);
const Ref = AnchorRefSchema;                                    // an anchor reference; its field class is in §3.2
const Id = AnchorRefSchema;                                     // a role, a bound name, an entity id (streamed), or an occupant reference
const RoleValue = z.string().regex(/^[A-Za-z0-9_]{1,64}(\.[A-Za-z0-9_]{1,40})?$/); // `call.roles`: an entity (world id, role) or entity.hint
const Name = z.string().regex(/^[a-z][a-z0-9_]{0,15}$/);
const NewName = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);      // a spawned or detached thing's ref, in the id grammar (§3.2)
const Params = z.record(z.string().max(32), z.union([z.number(), z.boolean(), z.string().max(40)]));
const Word = z.string().trim().min(1).max(60);
const Len3 = z.tuple([LenSchema, LenSchema, LenSchema]);
const at = { delay: Sec.optional() };

/** A place: the relation form (strict, no catches, `of` takes a role), or an anchor with fallbacks. */
export const Place2Schema = z.union([
  z.object({ rel: z.enum(REL), of: Id.optional(), dist: z.union([z.enum(DIST), LenSchema]).optional(), height: z.enum(HEIGHT).optional() }).strict(),
  z.object({ anchor: Ref, alt: z.array(Ref).max(3).optional(),  // the first of anchor, then alt, that the entity has
    side: z.enum(['front', 'back', 'left', 'right', 'above']).optional(), dist: LenSchema.optional() }).strict(),
]);

export const Step2Schema: z.ZodType<Step2> = z.lazy(() => z.discriminatedUnion('op', [
  // today's ops with typed fields
  z.object({ op: z.literal('spawn'), ref: NewName, word: Word, alt: z.array(Word).max(5).optional(), at: Place2Schema,
    face: Id.optional(), scale: T.min(0.2).max(5).optional(), ...at }).strict(),
  z.object({ op: z.literal('move'), id: Id, to: Place2Schema.optional(), by: Len3.optional(), speed: z.enum(SPEED).optional(),
    dur: Sec.optional(), style: z.enum(['walk', 'hop', 'slide', 'fly', 'arc']).optional(), face: Id.optional(), ...at }).strict(),
  z.object({ op: z.literal('set'), id: Id, word: Word.optional(), scale: T.min(0.2).max(5).optional(), tilt: T.min(-180).max(180).optional(),
    face: Id.optional(), state: z.record(z.string().max(32), z.union([z.boolean(), z.number(), z.string().max(40)])).optional(),
    expression: z.enum(EXPRESSIONS).optional(), alt: z.array(Word).max(5).optional(), params: Params.optional(), // params: buildings
    dur: Sec.optional(), ...at }).strict(),
  z.object({ op: z.literal('anim'), id: Id, name: z.enum(ANIM), times: T.int().min(1).max(10).optional(), ...at }).strict(),
  z.object({ op: z.literal('attach'), id: Id, to: Id, where: Ref.optional(), unit: z.literal(true).optional(), ...at }).strict(),
  z.object({ op: z.literal('drop'), id: Id, ...at }).strict(),
  z.object({ op: z.literal('detach'), id: Id, part: Ref, ref: NewName.optional(), ...at }).strict(),
  z.object({ op: z.literal('reattach'), id: Id, part: Ref.optional(), ...at }).strict(),
  z.object({ op: z.literal('operate'), id: Id, part: z.union([Ref, z.array(Ref).min(1).max(40)]),
    to: z.union([z.string().max(20), T.min(0).max(1)]).optional(), dur: Sec.optional(), screens: z.literal(true).optional(), ...at }).strict(),
  z.object({ op: z.literal('pose'), id: Id, part: Ref, rot: z.tuple([Deg, Deg, Deg]).optional(),
    move: z.union([Len3, z.object({ to: Ref, off: Len3.optional() }).strict()]).optional(), roll: z.literal(true).optional(),
    scale: T.min(0).max(10).optional(), spin: z.tuple([Deg, Deg, Deg]).optional(), times: T.int().min(1).max(20).optional(),
    dur: Sec.optional(), ...at }).strict(),
  z.object({ op: z.literal('remove'), id: Id, how: z.enum(REMOVE_HOW).optional(), ...at }).strict(),   // id 'all': everything
  z.object({ op: z.literal('say'), id: Id.optional(), text: z.string().trim().min(1).max(120), dur: Sec.optional(), ...at }).strict(),
  z.object({ op: z.literal('effect'), name: z.enum(EFFECTS), id: Id.optional(), at: Place2Schema.optional(), dur: Sec.optional(),
    loop: z.boolean().optional(), ...at }).strict(),
  z.object({ op: z.literal('wait'), dur: Sec, until: CondSchema.optional() }).strict(),   // with until, dur is the limit
  z.object({ op: z.literal('par'), do: z.array(Step2Schema).min(1).max(32) }).strict(),
  // streamed commands only (§3.10); parts are CustomPartSchema (schema.ts:62-79) made strict and range-checked
  z.object({ op: z.literal('build'), ref: NewName, word: Word, at: Place2Schema, gen: z.string().max(24).optional(),
    params: Params.optional(), parts: z.array(CustomPart2Schema).max(MAX_CUSTOM_PARTS).optional(), ...at }).strict(),
  z.object({ op: z.literal('sky'), time: z.enum(SKY_TIMES), ...at }).strict(),
  // new ops
  z.object({ op: z.literal('if'), cond: CondSchema, then: z.array(Step2Schema).max(40), else: z.array(Step2Schema).max(40).optional() }).strict(),
  z.object({ op: z.literal('each'), in: Ref, as: Name, do: z.array(Step2Schema).min(1).max(20) }).strict(),
  z.object({ op: z.literal('pick'), as: Name, from: Ref, by: z.enum(['nearest', 'farthest', 'free', 'primary']), to: Ref.optional() }).strict(),
  z.object({ op: z.literal('reach'), id: Id, limb: z.enum(['handL', 'handR', 'hands', 'footL', 'footR', 'head', 'mouth']),
    to: Ref.optional(), off: Len3.optional(), bring: Ref.optional(), alt: z.array(Ref).max(3).optional(),
    lean: z.boolean().optional(), follow: z.boolean().optional(), meet: z.boolean().optional(), back: z.boolean().optional(),
    hold: Sec.optional(), times: T.int().min(1).max(10).optional(), dur: Sec.optional(), ...at }).strict(),
  z.object({ op: z.literal('roll'), id: Id, by: LenSchema.optional(), to: Place2Schema.optional(), speed: z.enum(SPEED).optional(), ...at }).strict(),
  z.object({ op: z.literal('emit'), id: Id, event: z.enum(EVENTS), at: Ref.optional(), temp: T.min(-80).max(1200).optional(),
    power: T.min(0).max(10).optional(), dur: Sec.optional(), ...at }).strict(),
  z.object({ op: z.literal('use'), id: Id, at: Ref, as: Name.optional(), for: Id.optional(),
    do: z.array(Step2Schema).min(1).max(40), else: z.array(Step2Schema).max(20).optional() }).strict(),
  z.object({ op: z.literal('call'), verb: Name, roles: z.record(Name, RoleValue), prog: z.string().regex(/^[0-9a-f]{16}$/).optional() }).strict(),
]));
```

`move` takes exactly one of `to` and `by` (a refinement). Field meanings beyond today's:

- **`move.by`** arrives on the **3D** distance, over `dur` if given, else at the speed; today's move tests arrival horizontally and then snaps the height (tasks.ts:233-236, :256-262), so a purely vertical move finishes at once. Style `arc` detaches the item (as move tasks do, tasks.ts:170) and flies a parabola peaking 0.25 × the distance up.
- **`operate.to`** takes a state word (`open`, `on`, `up`, `toggle`...) or a number 0..1, a fraction of travel or range; with `screens: true` the moved part's screens follow (§1.3).
- **`pose.move`** takes `[Len, Len, Len]` or `{to, off}`; `roll: true` turns a ball by distance ÷ r. `pose.move.off` and `reach.off` are in the `id` entity's frame (+x left, +y up, +z front, figure/types.ts:7-8).
- **A place's `side`** moves it from the anchor along its entity's axis for that side (`above` is up) to `dist` (default 0) beyond the anchor's host box.
- **`roll.by`** is a signed distance along the entity's facing; negative rolls back.
- **`attach`** with no `where` goes to the target's derived top (§1.3); with `unit` it attaches the whole if it fits the chosen place, else one unit taken off it (§2.7).
- **`pick`** runs when its step starts: `nearest` and `farthest` measure from `to`; `free` takes the first free one; `primary` keeps the grips on a role hint's mover or host part (§3.3, example 4), and with no hint, or no grip there, ranks grips by mover kind, door > lid > hatch > drawer > gate > flap > curtain > zip, then takes the nearest. Ties within 1 mm go to the lowest x, then z, then y (canonical order), never to names.
- **`use`** reserves its place (for `for`, an arriving item, else the actor), approaches (0.75 × the actor's reach out along `n`, on the side a hinge's free edge swings away from), aligns (faces it, IK), runs `do` and releases. An anchor with no `n`, or `n` within 45° of vertical (a base, a top), is approached from the nearest edge of its host's footprint. A rig without hands (a dog eating from the ground) reaches with its head and neck. A place on the actor itself (a catch's own hand) or a set `for` skips approach and align; a place below the actor's leaning reach that a `reach … lean` in `do` targets is only faced, and that reach approaches (§7.4). Inside `do`, `as` names the reserved anchor.
- **`reach`**: `hands` puts both palms on one point, each offset by half its hand's thickness along the contact normal, or, on another entity's grip, one palm on each side of it, half its width out along the actor's x; `head` is a look-at; `mouth` moves neck and head (quads eating); `lean` lets the body help out of reach (a lean, then a crouch and stoop, or a bow, §7.4); `bring` puts a held thing, or an anchor on it, on the target instead of the palm, first moving it to the reaching hand if it is held elsewhere; `meet` solves both actors' arms to the midpoint (handshake); `follow` keeps solving while the target moves (a door handle during `operate`); `back` returns the limb to its clip pose.
- **`call.prog`** pins one cached program by hash: the server pins the ladder's choice in a streamed `call` and sends its body first (§4.8); an unknown or unbindable pin is `BIND_FAILED`.
- **`wait.until`** ends the wait early when the condition holds (a catch waiting for the ball).

### 3.6 Programs

```ts
export const ProgramSchema = z.object({
  v: z.literal(2),
  class: z.enum(['shared', 'thing']),
  verb: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
  roles: RolesSchema,
  setup: z.array(Step2Schema).max(12).optional(),
  steps: z.array(Step2Schema).min(1).max(40),
  note: z.string().max(200).optional(),
}).strict();
export type Program = z.infer<typeof ProgramSchema>;
```

v2 numbers are range-checked, not clamped: an out-of-range number fails validation. Until v1 goes at scale-out, its `num()` (schema.ts:22-25) and tuple catches warn `CLAMPED` with the path; the catalog's nine silent clamps, none in the set, are converted then (§8.5).

In 1c each MVP word's `ActDef` (act.ts:65-68) becomes v2 `setup` steps and one `thing` program per click (verb `click`, §8.2), stored in `FigAct.v2` (§7.2), and `Engine.act` (engine/index.ts:312-340) runs a figure's v2 programs when it has them, else its v1 list. At scale-out the rest follow (§8.5), and the `A` helpers emit v2 and gain `A.reach`, `A.roll`, `A.use`, `A.if`, `A.emit`, `A.call` and `rel(v, u, of?)`, and the metres example at act.ts:1-17 is rewritten with them. When built-in programs share a verb (eat for people and for quadrupeds), the first whose needs bind wins, rig-restricted before general.

### 3.7 Binding

`bindProgram(engine, prog, roles: Record<string, string>, opts) → { steps: ResolvedStep2[]; warns: Warn[] }` lives in `src/shared/program/bind.ts`, and `Engine.prepareAct` (engine/index.ts:358-427) calls it. It:

1. checks every role's entity against its needs (`BIND_FAILED` with what is missing); a `many` role binds each member;
2. checks the class rule (`NAME_IN_SHARED`);
3. resolves every name to an anchor (canonical names, and part names in `thing` programs and streamed steps), and checks that every type and kind reference matches at least one anchor on its role's figure (`BIND_FAILED`; after §4.4's static check, which uses the guaranteed anchors of §3.3, this fails only on a figure that breaks its class contract). Three kinds are exempt and resolve when their step starts: test and set fields (`free`, `fits.into`, `has`, `each.in`, `pick.from`; a test that matches nothing is false); references with fallbacks (a place's `anchor` or `reach.to` with its `alt`), which warn `ANCHOR_MISSING` only if every alternative misses; and those in an `if` branch guarded by a `has`, `fits` or `free` test on the same role and type or kind. So a throw at a wall, which has no hands or chest, skips the catch and lands on its top (§10 example 9);
4. resolves **point** fields to exactly one anchor (`ANCHOR_AMBIGUOUS`, `ANCHOR_MISSING`), except those naming a bound name and the exempt ones of step 3, which resolve when their step starts, as do **place**, **occupant** and `pick` fields, because occupancy and attachments change while the script runs;
5. keeps measures as `Rel` until task start;
6. counts bound steps against the budget (≤ 200) and splits a `par` over 32 into chunks with a `BUDGET_STEPS` warning, replacing today's silent cut to 10 (engine/index.ts:418, :423).

Binding also fixes two bugs: refs persist per entity across clicks (engine/index.ts:359), and an unknown id or attach target warns `STEP_SKIPPED` where `one()` silently returns `[]` today (engine/index.ts:373-406).

### 3.8 Runtime tasks

Today a script is a flat list: `beginStep` pops one step and starts its actions, a `par`'s together (scheduler.ts:145-153), and nothing can insert steps. So `if`, `each`, `use` and `call` run as **sub-scripts**:

- **SubScriptTask** (`src/shared/engine/subscript.ts`) owns a child `Script` with its own `steps`, `cursor`, `running` and `lost` (scheduler.ts:19-32) and claims no channel. The per-script body of `Scheduler.update` (scheduler.ts:107-140) becomes `advance(script, dt)`, which the scheduler calls for each root script and a sub-script task calls for its child in its own `update`; `beginStep` is unchanged. `Script` gains `parent` and `vars` (bound names, looked up through the parent chain). `claim()` compares **root** scripts (scheduler.ts:93 compares scripts directly today), so a child never marks its own parent `lost`; when a claim from another root marks a child `lost` for an entity, the notice goes up the child's parent chain, and every UseTask on it whose actor that is cancels its child and runs `fin` in the same tick (§1.8); when a child ends, its `lost` set merges into the parent's. `cancel()` cancels the child's running tasks, then runs the task's `fin` (occupancy release, IK `back`) in a `finally`. Child scripts are not in `scheduler.scripts`, so `busy` still counts commands only. Budgets count on the root command id.
- **IfTask** evaluates its condition when it starts and runs the chosen branch as its child; inside a `par` it runs beside the other actions, so `float_up` flaps while it rises.
- **EachTask** fixes its set when it starts (≤ 8 members) and runs `do` once per member, in order.
- **UseTask**: reserve (sorted actor id order within a tick, §1.8) → approach → align → `do` → release in `fin`; on `NO_SLOT` it runs `else`.
- **CallTask** binds the callee when its step starts (so it sees things spawned earlier in the script) and runs it as its child; depth ≤ 4, cycles rejected at validation and at run time.
- **ReachTask** runs analytic two-bone IK (§7.4) over `dur`, claims `pose:<joint>` channels by **resolved** joint names, and writes the pose deltas.
- **RollTask** moves the entity like a move task, turning its wheels (§7.5).
- **EmitTask** registers a timed emitter with the kernel. **PickTask** binds its name and finishes in the same tick.

### 3.9 Budgets per command

Call depth ≤ 4; `each` ≤ 8; ≤ 200 bound steps; ≤ 32 actions per bound `par`; ≤ 8 concurrent reaches; ≤ 64 reaction firings; total command time ≤ 60 s. Each limit emits its `BUDGET_*` warning with its cause; the viewer shows counts per program.

### 3.10 Streamed commands

The command LLM streams v2 steps (§6.2), checked as they arrive (§6.4). A streamed command declares no roles: each world entity id it names is a role bound to that entity, as are `player` and the refs of things it spawns or detaches, and the id allocators (validate.ts:84-92, engine/index.ts:660-669) cut the stem so every id fits the role grammar's 64 characters (§3.2). A name may be a canonical name or a part name the world line prints (`dump_truck_1.bed`, §6.1); other parts are reached by kind (`dog_1%tail`). `m` is allowed anywhere, part motions included. `call` reaches the shared verbs (§6.2). `build`, `sky`, `set.params` and `remove all` are allowed only here. A name that matches nothing is `ANCHOR_MISSING`, repaired or dropped as §6.4 says.

### 3.11 As built (chains, preconditions and agendas)

A typed sentence is a chain of actions with steps it leaves out ("the woman grabs the sword, cuts off the man's arm, then swings it around her head": she picks the sword up, strikes, the arm comes off, she frees a hand for it, picks the arm up and whirls it). The model writes the calls and the timing; the engine fills in what each verb needs first, says why when it cannot, and keeps goals for later. Code: engine/plan.ts (the planner), engine/hands.ts (the hand model), engine/subscript.ts (`CallTask`), engine/agenda.ts (goals and the clock); tests: tests/unit/chains.test.ts over the sentences in tests/unit/chains-cases.ts, tests/server/repair.test.ts.

**Preconditions.** A program may list `pre`, up to six conditions over its roles in the COND language, which gained `{handfree:id, [for:id]}`, `{standing:id}`, `{mounted:id}`, `{open:id}`, `{loose:id}` (not shut in a closed container) and `{idle:id}`. The library's `holdFirst` wrappers are gone: carry, give, throw, fetch (a person), drink, whirl, strike with a tool and extinguish with a vessel have `pre: [{held: item, by: self}]`; pick_up has `[{standing}, {loose: item}, {handfree: self, for: item}]`; mount, walk, run and a biped's dance need `{standing}`, sit `{not: {mounted}}`. The planner runs late, when a `call` starts (the world as it is then), not when the command arrives: `CallTask` binds the callee, reads each precondition in the callee's names, and for one that does not hold runs an achiever as a child script before the next, then the verb's steps. A typed `call` and `engine.runProgram` both go through it.

| Condition not met | What is done first | When that cannot work |
|---|---|---|
| `held X by A` | call pick_up (which plans its own preconditions) | "It's too heavy!" (pick_up strains first when it is holdable), "I can't pick up the X!" (not holdable, stuck), "I can't get the X!" after two tries |
| `handfree A [for X]` | a thing in both arms is put down; a small thing in the right hand goes to the free left hand (the left hand reaches over and takes it), else it is put down; a two-handed X also needs the left hand, whose thing is put down | "My hands are full!" |
| `loose X` | call open on the container it is shut in | "The X won't open!" |
| `open X` | call open | "The X won't open!" |
| `standing A` | call dismount when mounted, else stand_up | "I can't get up!" (knocked out) |
| `not mounted A` | call dismount | "I can't get down!" |
| `not held X by A` | call put_down | "I can't let go!" |
| `near A B` | move A near B (a second try goes behind) | "I can't get there!" |
| `all [...]` | the first that does not hold | |

Nesting is bounded by the call depth (4); everything is in a fixed order of ids and conditions with no random draws. The player's body acts from where it stands within `REACH_M` (4 m): `near` and standing count as met for it; NPCs walk as the verbs' own `use` and reach steps take them (approach.ts).

**Two hands.** What a person holds is what is attached at their hand, chest and mouth anchors (hands.ts `handsOf`). A thing wider than their chest is two-handed (carried in both arms at the chest). A hand holds one thing: the reach IK and the reach take no longer put a second thing in a hand that has one. So the arm example ends with the arm in the right hand and the sword in the left.

**Failures.** When a precondition cannot be made to hold, or no program of the verb binds because the thing to hold is too heavy or cannot be held, the actor says why in a bubble, the verb is not done (`PLAN_FAILED`, an outcome) and the command remembers it: a later precondition that needs the same thing fails quietly, and the command's own steps that show what the failed verb did to a thing it would have acted on (detach, set, anim, say on the man the anvil was thrown at) are skipped. The rest of the chain goes on. A call naming a world id that is not there has its actor ask "Where's the cheese?" (a ref the command was to make and did not is passed over quietly). Each failure is a `planFail` event. **Repair:** with `?repair=1` on the page (client/app/repair.ts) and `REPAIR_LLM=1` on the server, the client asks the command route, once per typed command, with the text `[repair] girl_1 could not whirl (item anvil_1): "It's too heavy!" while doing "..."`; the user prompt then adds a REPAIR note (1 to 4 steps of what they do instead, not repeating what failed), the router is skipped, and the mock answers a shrug and "Oh well.". The answer is opened and logged like a typed command, so a replay plays it without asking. With the server flag off the route answers `done` with reason `repair off`.

**Agendas.** A streamed-only step `{op:"goal", id, do:[steps], [name], [at], [every], [when], [until], [after], [follows], [times]}` (or `{op:"goal", id, stop:true, [name]}`) gives an actor a goal: run `do` at a time of the world clock (`"HH:MM"` or a part of the day), every day or every 2..3600 s, when a condition comes true (again each time it becomes true), until a condition comes true (repeating till then), after another actor is done with what it is doing (the same actor for "then": a queue), after a named goal has run, at most `times` times. The world now has a clock (`world.clock`, minutes since the first midnight, from noon; one game minute per second of game time, so a day is 24 minutes); setting the sky moves it on to the next dawn (06:00), day (12:00), sunset (18:00) or night (22:00). Each logic step, after the scheduler, the agenda goes over the goals in id order: a goal whose `until` holds ends (its run cancelled); a due goal starts a run, a script `goal_<id>_<n>` whose steps are bound like a typed command's (with the names the giving command had bound, so it can name what it spawned), unless a command other than the one that gave it has the actor busy (a player's command first) or another goal of theirs is running (one at a time). A command that takes the actor from a running goal stops the run, and the goal starts again once the actor is free. Idle life leaves an actor with a running goal alone. Runs are not inputs: a replay of the log fires them at the same ticks. The agenda and clock are saved with the world (`World.agenda`, `World.clock`; a run in progress is saved as waiting to start again), sent by the client in its world view (`CLOCK`, `BUSY`, `GOALS` lines in the user prompt), and in the digest while there are goals.

**Prompt.** The system prompt (static, so it caches) gained the goal action, the new conditions, a CHAINS rule (write each actor's calls in order; never the walk-overs, pick-ups, hand changes, openings or getting up: the engine does them and says why when it cannot) and a TIMING rule (then/after/at/every/until/when as goals; for a BUSY actor "then" queues with `after` itself and "stop and" interrupts with plain steps; "stop doing X" is `stop:true`), with the arm sentence and a noon-and-every goal as examples. The program-writing prompt can write `pre` (and must not write goals).

**Test set.** tests/unit/chains-cases.ts holds 56 sentences, each with a small world, the goal-style program a model should write, later commands where the sentence is about timing, and checks: the owner's example and nine other implied pick-ups, full hands (to the other hand, put down, two-handed), containers (a fridge, a crate, a cooler, a microwave, the toaster), getting up and off (horse, chair), failures (too heavy, not holdable, not there, the rest of the chain going on, dependent steps skipped), parallel actors, and timing (after, then as a queue, stop and as an interruption, at noon, at 12:05, every morning across a night and dawn, every 5 s, three times, until the music stops, when the dog comes near, follows a named goal, stop, a goal interrupted and resumed, at sunset, a goal naming a thing its command spawned) plus the player acting from where they stand. All pass, as do save/load/digest and log-replay checks of the agenda. `scripts/chains-live.ts --live` sends each sentence through the real model with the server's prompts and validator, plays it, and has a judge model say whether it was carried out; it is not run by the tests (offline it prints each case's trace).

**Not done.** An achiever is chosen from the table above, not searched for, and only one way per condition is tried after the other side; there is no planning across verbs (fetching a stool to reach a high shelf). The repair's answer is a new command, so it is not merged into the chain it repairs. Two actors reaching for one thing at once: one gets it, the other's take fails with `NO_SLOT` and no bubble. A condition on the sky or the clock is only `at`; there is no `{time:...}` COND.

## 4. Generation, cache and validation

### 4.1 The ladder

The owner's cost order is "procedural << embed << jev << LLM" and the quality order "physics > logical animations > cached custom animations > custom". A request for verb V with roles R climbs these rungs:

| Rung | What | Cost | Accept when |
|---|---|---|---|
| 0 | built-in shared verb (the 1d library's 41 verbs, §8.4) | 0 | needs satisfied |
| 1 | exact cache: `ProgramKey` hit (§4.2) | < 1 ms (SQLite) | a validated program for the key, not retired |
| 2 | embedding: nearest cached program for a similar verb phrase, in the same role-signature partition | 3-50 ms | cosine ≥ 0.92 and it binds |
| 3 | Jev: pick among the top three of rung 2 with cosine 0.80-0.92 | ≤ 2.5 s timeout | p ≥ 0.7 and it binds |
| 4 | LLM writes a program (job), validated (§4.4) | 2-6 s (estimate) | passes validation |

The embedding rung scans by brute force within a partition (verb family × role signature). A 100k scan takes 32 to 48 ms (measured), so an ANN index comes when a partition passes 10k. **If the embedding API fails, the rung is skipped**, never replaced by lexical matching.

While a rung-4 job runs, the actor plays `think` (anim.ts:168) and a short `say`; after two failed attempts the nearest cached program that binds runs, else a `say`.

**Latency depends on the entry point.** The ladder starts once a verb and roles are known:

| Entry point | Path | Cache hit | First time |
|---|---|---|---|
| typed command | the command LLM streams steps (provider.ts:47-60); each `call` in it climbs the ladder | 2-6 s | 2-6 s plus the rung |
| typed "subject verb object" that the router parses | the ladder directly, no command LLM | < 0.1 s | the rung's time |
| console button, offer, NPC mind | the ladder directly | < 0.1 s | the rung's time |
| click on a thing | its own `thing` program | 0 | 0 |

The **router** (`src/server/gen/router.ts`, decision 14) runs before the command LLM: if the text parses as subject, verb and optional object, the subject and object each resolve to exactly one entity in the world line, and the verb is a library verb or a cached verb phrase, the server streams a single `call` step at once; anything else goes to the LLM.

### 4.2 Cache keys

`ProgramKey = verb | sig(role) for every declared role, in role-name order` for `shared` programs (for `throw`, the signatures of `item`, `self` and `target`); `thing` programs are keyed by word, model hash and click index. Each `sig` is the role's anchor set **projected on the program's read set**: only the anchor types, kinds and flags its needs and steps mention, with counts capped at 2+, plus side and axis class where the steps use them, plus the size class only if the program reads size (a `fits`, a `cmp`, an `m` measure, or a place field that can resolve to an opening, which tests the fit, §3.4), so figures that read the same share a key. Rung 1 projects a request's roles on each distinct read set among the verb's cached programs and takes the best-ranked validated, unretired hit. Measured on the catalog with the size class always in the key (so real counts are equal or lower), `open` needs 4 keys for 616 things (vertical hinge, horizontal hinge, slider z, slider y), `sit` 2 for 749, `roll` 4 for 203, `insert` 3 for 77, `switch` 3 for 588, `wave` 1 for 554 bipeds, `walk` 7 for 875 and `eat` 3 for 366. Per-thing click acts don't share like this (3,952 distinct templates, 3,460 used once, measured), so they are `thing` programs.

### 4.3 Storage

New SQLite tables in `src/server/db.ts`, created like the existing ones at db.ts:54-90:

```sql
CREATE TABLE IF NOT EXISTS programs (hash TEXT PRIMARY KEY, verb TEXT NOT NULL, class TEXT NOT NULL,
  contract INTEGER NOT NULL /* the contract it was validated under */, body TEXT NOT NULL,
  source TEXT NOT NULL /* builtin|llm|human */, parent TEXT, created_at INTEGER NOT NULL,
  retired INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS program_keys (key TEXT NOT NULL, hash TEXT NOT NULL, rank INTEGER NOT NULL DEFAULT 0,
  traffic REAL NOT NULL DEFAULT 1, PRIMARY KEY (key, hash));
CREATE TABLE IF NOT EXISTS program_vecs (hash TEXT PRIMARY KEY, part TEXT NOT NULL, phrase TEXT NOT NULL, vec BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS validations (hash TEXT NOT NULL, subject TEXT NOT NULL, contract INTEGER NOT NULL, ok INTEGER NOT NULL,
  report TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (hash, subject, contract));
CREATE TABLE IF NOT EXISTS program_votes (hash TEXT NOT NULL, voter TEXT NOT NULL /* 'owner' | 'dev:<id>' */, score REAL NOT NULL,
  weight REAL NOT NULL DEFAULT 1, comment TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY (hash, voter));
CREATE TABLE IF NOT EXISTS thing_props (word TEXT PRIMARY KEY, props TEXT NOT NULL, source TEXT NOT NULL, conf REAL);
CREATE TABLE IF NOT EXISTS gen_models (hash TEXT PRIMARY KEY, word TEXT NOT NULL, contract INTEGER NOT NULL,
  body TEXT NOT NULL, anchors TEXT NOT NULL, status TEXT NOT NULL /* trial|live|retired */, requester TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS gen_jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mind_memory (world TEXT NOT NULL, entity TEXT NOT NULL, at INTEGER NOT NULL, note TEXT NOT NULL,
  PRIMARY KEY (world, entity, at));
-- and on the existing commands table (db.ts:62-71): tokens_in, tokens_out and cost_usd columns
```

Hashes are SHA-256 of canonical JSON (sorted keys, no whitespace), truncated to 16 hex, over the body only. `worlds` (db.ts:54-60) gains a `contract` column too. At every start the server deletes each world, non-builtin program, generated model (with its word's props) and validation stored under an older `CONTRACT`, with their keys, vectors and votes, and re-inserts the builtins from source (§8).

**Cost counting.** The provider asks for usage on every stream (`stream_options: {include_usage: true}` at provider.ts:47-60, which reads none today), and the command route and job runner write `tokens_in`, `tokens_out` and `cost_usd` per command and job, which the viewer shows.

### 4.4 Validation

Every program from rung 4, a conversion (§8.2, §8.5) or bulk fill passes all of these before it is cached or kept:

1. **Parse** with the strict `ProgramSchema`.
2. **Static checks**: roles declare `self`; every reference's role is declared; every `@type` is one of its role's guaranteed anchors (§3.3), every `%kind` is in its role's `needs.kinds`, and in a `shared` program every canonical name is a body point its role is guaranteed (`brow`, `templeR`), so the binder can't fail on a figure that passed the offer filter, except in the references §3.7 exempts, where a fallback chain needs one guaranteed entry; no part name in a `shared` program; no `build`, `sky`, `set.params` or `remove all` in any program; no `m` units in part motions; no point field that could be ambiguous on a subject; budgets (§3.9) statically possible; `call` targets exist, form no cycle, and get roles whose guaranteed anchors and flags cover the callee's needs, unless a guard on the call covers them (eat's `pick_up` runs only when `has item holdable`).
3. **Bind** against up to eight **subjects**: the requester, up to four things with the same `ProgramKey` (sampled deterministically from the MVP set, whose anchors are reviewed, and from the catalog after scale-out), and three **fuzz variants** of the requester: re-proportioned (§1.7), mirrored, and renamed (every part renamed, kinds kept; for a `thing` program, the renames go through a rename map applied to the program too).
4. **Simulate** each subject headlessly with the act-lab harness (`runAct`, scripts/lib/act-lab.ts:74-145, moved to `src/shared/engine/lab.ts` for the server), at the fixed 1/30 s instead of today's 0.05 s (act-lab.ts:93), with seed 7 (act-lab.ts:77) and `ANCHORS_STRICT`: 0.3-0.5 ms per click on ordinary things, 1.3-1.6 ms for the toaster (measured). **The harness never touches the shared figure registry**, which `runAct` overwrites today (§8.3). Subjects get unique keys (`toaster~mirror`, `toaster~p3`) and go through a `FigureSource` overlay that `getFigure` (figure/items.ts:309) consults first during the synchronous run and removes in a `finally`; the global piece cache (figure/items.ts:312-319, :318) is skipped for overlay owners, and re-registering a generated word evicts its `<word>#*` pieces. A stock word can never resolve to a variant.
5. **Postconditions** per verb, on every subject, checked against geometry, not just against anchors:

| Verb family | Postcondition |
|---|---|
| insert | the item (or its unit) is attached at a slot or inside anchor and its principal box lies inside the opening's box (`ext` across and along, `depth` down) |
| sit | the hip anchor is within 0.1 × leg above the top face of the seat's host part, and no part of the sitter's pelvis or thighs is inside that part's box |
| reach-based (eat, drink, salute, clap, tip hat, handshake) | end effector, or the point `bring` names, within 0.15 hand sizes of the target at hold time, or a declared fallback fired |
| roll, ride | each wheel's turn within 5% of distance ÷ (r × scale) |
| open, operate | mover state on, part moved ≥ 80% of its range or travel; on a structure, the joint's state reads open (§7.2) |
| walk, run | foot slip < 5% of stride during stance |
| throw | the item left the hand and arrived within 0.5 × target width of the target anchor, or was caught |
| any | zero `ANCHOR_MISSING`, `ANCHOR_AMBIGUOUS`, `NAME_IN_SHARED`, `BIND_FAILED`, `STEP_SKIPPED`, `NO_CLIP`, `CLAMPED` or `BUDGET_*` warnings |

A failed rung-4 program gets **one repair turn** with the validation report (failing subject, warning codes, real anchor names), in jobs only, never in the command stream (§6.4).

### 4.5 Ratings and regeneration

Today `anim_ratings` holds one verdict per (word, click) (db.ts:73-81) and keeps serving the viewer. Votes need voters, and today none can be told apart: the ratings routes sit behind the one passcode every player shares (`APP_PASSCODE`, server/env.ts:8) and record no voter (anim-ratings.ts:100-122). So `program_votes` has two kinds of voter:

- **`owner`**: a request carrying an owner cookie, issued by `POST /api/auth` for a second, owner-only passcode (`OWNER_PASSCODE`, new; the shared one cannot tell the owner from players). The owner's vote is a veto: a thumbs-down retires the program at once and queues a regeneration; a thumbs-up pins it (never retired by crowd votes). The viewer's new "regenerate" action does the same without a vote.
- **`dev:<id>`**: anyone else, identified by a random device id the client keeps in local storage; one vote per device per program: up = 1, meh = 0.5, down = 0. Unpinned programs are **retired and regenerated** when the 95% Wilson *upper* bound of the crowd votes drops below 0.6 with at least 3 votes: three downs give 0.56, one up in eight 0.47 (computed). A lower-bound rule would regenerate a perfect program: three ups of three reach only 0.44.

**A/B:** a regenerated program enters as a challenger on the same key with `traffic` 0.5; once both have 5 crowd votes, the higher Wilson lower bound wins and the loser retires. `parent` keeps the lineage. **Looks** are rated separately in the existing `anim_looks` (keyed by word, with `look_hash`, db.ts:83-89); generated models are voted on in `program_votes` under the model hash.

**As built (1f votes).** The rules are `src/server/gen/votes.ts` (`VoteService`, `wilson`, `tallyOf`), the routes `src/server/routes/votes.ts`, the owner cookie `src/server/auth.ts` (`isOwner`), regeneration and the A/B pick `src/server/gen/ladder.ts` (`regenerate`, rung 1) and `src/server/gen/models.ts` (`regenerate`), the client's fetch wrappers `src/client/net/votes.ts`; the tests are tests/server/votes.test.ts. The routes: `POST /api/votes {target, hash, vote: up|meh|down}` answers `{ok, tally: {n, up, meh, down, lo, hi}, pinned, retired, regenerating}`, `GET /api/votes?target=&hashes=` answers `{[hash]: {tally, mine, pinned, retired}}`, `POST /api/programs/:hash/regenerate` and `/api/models/:hash/regenerate` (owner only, 403 otherwise) answer `{ok, job}`, and `GET /api/me` answers `{owner}`. Choices made along the way:

- **Owner.** `POST /api/auth` with `OWNER_PASSCODE` sets the session cookie and an HMAC-signed, httpOnly `pw_owner` cookie keyed by the secret and the owner passcode (changing the passcode ends every owner cookie) and answers `{ok, owner: true}`; the shared passcode answers `owner: false` and drops an owner cookie. With no owner passcode, or one equal to the shared one, nobody is owner.
- **Table.** `program_votes` is `(voter, target, hash, vote, at)`, one row per voter per program or model (`target` program or model), not §4.3's `(hash, voter, score, weight, comment)`: there are no comments or weights yet. A voter is `owner` with the cookie, else `dev:<X-Device>` (16 to 64 of `[a-z0-9-]`; the client keeps random hex in `localStorage.pw_device`). The tally counts crowd votes only, with the standard Wilson interval (z = 1.96) on their mean, a meh counting 0.5.
- **Owner veto.** A down retires and queues a regeneration (and unpins); an up pins, and puts back a program the crowd or an A/B retired; a meh unpins. On a model an up makes it live and pins it.
- **Regeneration** is a rung-4 job (the ladder's own job path) for the cast the program was written for, now kept per key in `program_casts` (verb phrase and each role's word, scale and state), told what it replaces (`meta.regen` for the mock, a note with the old body in the prompt). The new program enters as a challenger at traffic 0.5 on its own key and the old one's, with `parent` the old hash. An answer that repeats a retired program fails its turn and gets the repair turn, on every job. A program with no stored cast (a builtin, or one written before 1f) is written for the first set word, in an order fixed by the verb, that meets each role's needs.
- **Builtins** are never deleted from source: a retired builtin is a flag on its `programs` row, which the start-up re-insert keeps while its source (its hash) is unchanged, and rung 0 skips the library program it would choose, so the ladder climbs to the challenger. The flag holds for every key the builtin served, not one: builtins have no stored keys. A cached program's own nested `call` to that verb still lets the receiving engine choose, and it may choose the retired builtin.
- **A/B.** When a key holds several live programs of the best rank, rung 1 picks one by their traffic weights from the command's seed (`slug:time:text`, through the router and the validator) and tries the others after it, so the client receives the chosen program and replay holds. Once every live program on the key has 5 crowd votes, the best Wilson lower bound gets traffic 1 and the others retire (pinned ones stay). Any program written onto a key that already has a live one is a challenger too.
- **Models.** The same crowd rule and veto; a regenerated model is a trial for the retired one's requester. Beyond the brief, §4.6's promotion is in: crowd votes whose lower bound reaches 0.5 make a trial live. Retired models are dropped from what `GET /api/models/:word`, a command and a world's load send.

### 4.6 Models

An unknown word (§2.7: nothing at any rung, or a tail or fuzzy hit Jev rejects) starts a **model job**: the LLM writes the model in the catalog builder's own terms, as data rather than code:

```ts
export const ModelPartSchema = z.object({
  shape: z.enum(['box', 'cyl', 'ball', 'cone', 'capsule', 'torus', 'wedge']),
  size: z.tuple([z.number().min(0.001).max(2), z.number().min(0.001).max(2), z.number().min(0.001).max(2)]), // units of h
  at: z.tuple([z.number().min(-2).max(2), z.number().min(0).max(2), z.number().min(-2).max(2)]),              // units of h
  pivot: z.tuple([z.number().min(-2).max(2), z.number().min(0).max(2), z.number().min(-2).max(2)]).optional(), // units of h; default at
  name: z.string().regex(/^[a-z][A-Za-z0-9]{0,23}$/), kind: z.enum(PART_KINDS).optional(),
  parent: z.string().optional(), rot: Vec3Deg.optional(), color: z.string().max(24),
  mover: z.object({ kind: z.enum(['swing', 'spin', 'slide', 'light']), axis: z.enum(['x', 'y', 'z']).optional(),
    amount: z.number().min(-1080).max(1080).optional() /* degrees for swing and spin; a fraction of the housing for slide */ }).strict().optional(),
}).strict();
const Vec3H = z.tuple([z.number().min(-2).max(2), z.number().min(-2).max(2), z.number().min(-2).max(2)]);        // units of h
export const ModelAnchorSchema = z.object({ type: z.enum(ANCHOR_TYPES), on: z.string(), at: Vec3H, ext: Vec3H.optional(), n: Vec3.optional() }).strict();
export const ModelSchema = z.object({ v: z.literal(1), word: z.string(), h: z.number().min(0.01).max(60),
  rig: z.enum(['prop', 'biped', 'quad']),
  kit: z.record(z.string().max(24), z.union([z.number(), z.string().max(24), z.boolean()])).optional(), // person()/quadruped() options
  parts: z.array(ModelPartSchema).max(40),        // props: the whole model; bipeds and quads: extras on the kit body
  anchors: z.array(ModelAnchorSchema).max(16).optional(),   // declared anchors the derivers can't find
  props: PropsSchema, acts: z.array(ProgramSchema).max(2).optional() }).strict();
```

- **Pivots.** `part()` defaults a part's pivot to its centre (`o.pivot ?? at`, dsl.ts:92), so a generated door without `pivot` would swing about its middle; the checks require every swing mover's pivot on its part's box edge.
- **Creatures.** `rig: 'biped'` or `'quad'` builds the body with the catalog kits, `person()` and `quadruped()` (kit.ts:92, :191), from `kit` options drawn from their option types (kit.ts:47-71, :158-188), with `parts` as extras (a hat, a saddle). Birds, bugs, fish and snakes stay out of generation in Phase 1 (the kits exist, kit.ts:259, creatures.ts:23-99, but their option surfaces are not yet a schema).
- **Interactions.** A model job also writes up to two validated `thing` click programs for the new word.

`compileModel` turns it into builder calls, `m(word)` (dsl.ts:300) through `done()` (dsl.ts:286-296), registering it under its own key. It and `ModelSchema` live in `src/shared/figure/model.ts`, so the server's checks and every client that receives a model (§4.8: binding happens in the receiving engine) build it the same way. Checks: ≤ 40 parts; connected (each part within 2% of h of its parent's box); height within ±40% of the LLM's stated real size; pivots on edges; the class contract for its props and rig (§1.4); anchors derived as for catalog things, plus declared ones within 0.25 host sizes of their host, all named canonically (§1.2); then validation (§4.4) of every shared verb its offers list and of its own acts. A passing model is stored in `gen_models` as `trial` with its anchors and requester, and goes live on the owner's thumbs-up, or once device votes in the viewer, which lists trial models, put its 95% Wilson lower bound at 0.5 or more (four ups and no downs give 0.51).

**Delivery.** The command stream sends `{t: 'model', word, hash, body, anchors}` before the first step that uses the word. Other clients fetch `GET /api/models/:word` (latest live, or trial for its requester), and a world's load prefetches every generated word it contains. Who sees a `trial` model is decision 3 (§13); the others see the placeholder card (vocab.ts:141-150) until it is live.

**As built (1e models).** `ModelSchema`, `buildModel`, `compileModel`, `checkModel` and `receiveModel` are `src/shared/figure/model.ts`; the job is `src/server/gen/models.ts` (`ModelService`), its prompt `src/server/llm/model-prompt.ts`, its engine run `src/server/gen/model-lab.ts`, the route `src/server/routes/models.ts`. Changes from the schema above, each because the code needed it:

- `kit` stays a record of scalars, parsed per rig by `BipedKitSchema` (person() options) or `QuadKitSchema` (quadruped() options with its vectors spelled as scalars, `bodyLen`, `headH`, `snoutW`..., in units of h).
- Declared anchors are author sockets, so their `type` is one of the socket kinds (slot, inside, top, seat, hand, hook, mouth) and `ext` becomes the socket's one `size`; `n` is dropped (sockets carry none; openings derive theirs). A stand, hinge or wheel comes from a part's kind or mover.
- `props` is `PropsSchema` without `size` (always the shape's) and `conf`. A slide mover's `amount` is in units of h, not a fraction of the housing (the figure's slide is in metres).
- `rig` is checked against the kit names: an extra cannot reuse a kit joint's name, and its `parent` is a part named before it or a kit joint.
- The checks report in the model's terms (part names, units of h) for the repair turn. "Pivots on edges" means the pivot lies on both faces across the swing axis, within 0.02 h or a fifth of the part's extent there. The engine run binds and runs, for a person, every verb the offers list and the verbs its flags promise (ride, sit, open, pick_up), and its own clicks, and fails on any warning §4.4 forbids; the per-verb postconditions and fuzz variants wait for the ladder's harness. The `gen_models.contract` column holds `MODEL_VERSION` until the shared `CONTRACT` lands.
- Decision 3 (b): there are no accounts, so the requester is the world the model was asked for in (`world:<slug>`): every client of that world sees the trial, others get the card and start no job of their own until it is live. A fuzzy vocabulary hit counts as unknown unless it looks like a typo (one letter more or less), standing in for Jev's answer (§2.7), so a jackalope is not a jackal. The server registers each word's current model (newest live, else newest trial) at start and when a job passes.
- A part `kind` off the closed list does not fail the model: a near word maps to its kind (deck and platform → stand, pole → post, axle and hub → deco, headlight → lamp) and any other is dropped, so the part is only a shape and the class check asks for what is missing. The first live segway failed on invented kinds alone.
- Where the builder puts a kit's joints is not the answer's to know, so before the checks an extra hung on a kit joint that floats off it (the live jackalope's antlers, twice) is slid the shortest way onto it, with the extras under it (`mendModel`); a gap between the answer's own parts is still a fault, and its repair report says where the parent is. A kit can also come out taller than h (a quadruped's head and antlers over its body): the places are in units of h, so `mendModel` sets h to the top when it is more than 40% off, keeping the real size the answer meant, and the check takes a top within 0.5-2 h. Colours are forgiving the same way: a near name, a known name inside the word ("light brown" → brown), else a mid gray; a wrong shade is better than no model.
- The mock (`MOCK_LLM=1`) writes a segway (a deck of kind stand between two spinning wheels, a handlebar column) and a jackalope (the quad kit as a hare with antlers); pictures in docs/review/1e-models.

### 4.7 Models used

- **Program and model writing:** the command model, `grok-4-1-fast-non-reasoning` through the OpenAI SDK, `response_format: json_object` (provider.ts:58); `max_tokens` 3,000 for program jobs and 4,000 for model jobs (commands keep 2,000, provider.ts:56); temperature 0.2 for jobs (commands keep 0.4, provider.ts:42); usage reported on every call (§4.3).
- **Embeddings:** hosted `text-embedding-3-small` truncated to 256 dims, or local MiniLM (384 dims) in the server process (decision 5).
- **Jev:** today's client asks one fixed question (is it a building, classify.ts:49-50), thresholded at p ≥ 0.5 (classify.ts:84). It becomes `ask(state, questions) → Record<string, number>`: several typed questions per call, the same 2.5 s timeout (classify.ts:65), a per-(word, question) cache. Uses: buildings, word sense (§2.7), rung 3, console verbs, material tie-breaks.

### 4.8 Delivery to clients and version skew

- `CONTRACT` (one integer in `src/shared/program/schema.ts`) is bumped when kinds, anchor meanings, props or the program schema change meaning.
- `CommandRequestSchema` (schema.ts:268-271) gains `contract`. On a mismatch the server streams `{t: 'error', msg: 'reload'}` and `{t: 'done', steps: 0, reason: 'contract'}` (`done` already has `reason`, schema.ts:237), and the client reloads. The `meta` event (schema.ts:233) carries the server's contract, so a new client meeting an old server mid-deploy also stops. `WorldBody` (routes/worlds.ts:19-31) gains `contract` too: a PUT under another contract saves nothing and gets 409 `{error: 'reload'}`, and the client reloads, so a tab left open across a bump cannot write its old world back (today a PUT recreates a missing world, db.ts:115-117).
- The stream gains `{t: 'program', hash, body}` (once, before the first `call` that uses it), `{t: 'model', ...}` (§4.6) and `{t: 'warn', code, msg}`. A `call` crosses the wire as one step, so the `MAX_STEPS` = 40 abort (routes/command.ts:71-75) counts calls; the 200-step budget (§3.9) applies after binding.
- **Binding happens in the receiving engine** (today the client's, later the server's), which has the live state for `if`, occupancy and scale; the server still dry-binds each `call` against the request's world first, so an unbindable program fails loudly there.

## 5. The placeholder mind

```ts
// src/shared/mind/types.ts (new)
export interface Traits { bravery: number; curiosity: number; energy: number; sociability: number; playful: number } // 0..1, seeded from word+id
export interface Percept {
  t: number; self: string;
  near: Array<{ id: string; word: string; dist: number; flags: Flag[]; state: Entity['state']; moving: boolean }>; // <= 12, sorted
  events: Array<{ kind: 'fire' | 'thrown' | 'impact' | 'noise' | 'scare' | 'said' | 'used'; from?: string; at?: Vec3; text?: string; cause?: Cause }>;
  offers: Offer[];                                                                            // queryOffers, <= 8
  players: Array<{ id: string; pos: Vec3 }>;                                                  // every player, sorted by id
}
export interface Intent {
  kind: 'do' | 'move' | 'flee' | 'say' | 'face' | 'idle';
  verb?: string; target?: string; to?: Place; text?: string;
  urgency: number; ttl: number; source: 'reflex' | 'plan';
}
export interface Brief { self: { id: string; word: string; traits: Traits; mood: string }; percept: Percept; memory: string[]; goals: string[] }
export interface Mind { readonly name: string; reflex(p: Percept, rng: () => number): Intent[]; plan?(b: Brief, signal: AbortSignal): Promise<Intent[]> }
```

- **Where minds run.** `MindSystem` (`src/shared/mind/system.ts`) runs inside the shared engine's fixed step: in each client's engine in Phase 1, and on the server when it becomes the authority, with no change to the minds. Every 8th fixed step (about 0.27 s) it calls `reflex()` on at most 20 minds, round-robin in id order, and turns intents into scripts through `call` and offers. A reflex may preempt idle life, never a command. Today's idle becomes LocalMind's "nothing urgent" branch, keeping its 12 s hands-off after a command (idle.ts:13) and two starts per tick (idle.ts:15).
- **LocalMind** is classic game AI: a **wiring table** (data: percept kind → reflex rows, so Phase 2 adds rows, not code) plus utility over offers, weighted by traits, on the per-entity seeded stream. A thing that is not alive gets a mind only if it has rows of its own, and runs only those: that is how Phase 2's in-game buttons work (a `used` event → `call` a verb on a wired target, §10 example 16).
- **RemoteMind** is where the soul API plugs in later. It calls `POST /api/mind/plan` on our server (which holds the API key, a per-world budget of calls per minute and the `mind_memory` table), never the API directly from a client. `plan()` runs when something notable happens near the NPC, when a player names it, and otherwise at most every few minutes; it times out after 1.5 s for reactions and 8 s for plans; results replace only *queued* intents, never a running script; three failures in a row open a 60 s breaker back to LocalMind. Remote intents enter the command log with the logic tick they apply at (§7.6), so a replay uses them instead of calling the API.

## 6. The LLM interface

### 6.1 The world line

`CompactEntitySchema` (schema.ts:241-259) gains `size: [h, w, d]`, `anchors` (≤ 16 strings of ≤ 40 chars, `name(type[, free|n/m][, 0..1][, part])`), `flags` (≤ 8) and `does` (≤ 3 offer verbs), and in 1b loses `movers` and `sockets` (`moves:` and `holds:`, prompt.ts:139-140), which the anchors replace. `parts:` (pieces that come off, and a building's joints with their state) stays. `compactWorld` (net/api.ts:81-107) fills the new fields from the shipped anchors (§1.5), the props, `structureAnchors` for buildings (§1.9) and `queryOffers`. `describe()` (prompt.ts:117-149) prints:

`- toaster_1: toaster | 2m ahead | size 0.21x0.36x0.18m | anchors: slot(slot, free), slot2(slot, free), sliderL(slider, 0, lever), base, top | is: electric, conductive | does: insert, toast`

Each anchor prints its canonical name, with `(type)` left out when the name is its type and there is no state to show (`base`, `top`). A mover's anchor adds its part's name, so movers of one type can be told apart (the dump truck's `hinge(hinge, 0, bed)` and `hingeL(hinge, 0, door)`; 110 of the 1,046 things with movers have movers of one kind under different name stems, measured). Grips derived on movers are not printed (`operate` on the mover's anchor works the same part), nor are body points, which the prompt lists per body plan (§6.2). Measured on the catalog's 3,735 figures: the longest string is 33 characters (`spinnerR2(spinner, 0, propeller2)`), and anchor lists have median 9 characters, mean 26, p90 58 and max 451 before the cut to 16. At about 3 characters a token (an estimate), 40 entities add about 350 input tokens.

### 6.2 The system prompt

It stays static per vocabulary version (prompt.ts:4-7), built once like today's (routes/command.ts:25), so the provider's prompt cache keeps working. Rewritten for v2:

- ACTIONS (prompt.ts:17-34) in v2: anchor references (`toaster_1@slot`, `dump_truck_1.bed`, `dog_1%tail`), with the 82 part kinds and each body plan's points as static lists (about 120 words), measures (`{v: 0.4, u: "h"}`), `pose.move` relative to the part where shape matters, metres as `{v, u: "m"}` where a fixed distance is meant, and strict objects (an unknown key drops the step, §6.4);
- `call {op:"call", verb, roles:{...}}` and the verb list: in 1b the shared library's verbs, each with its roles (sit, open, close, pick_up, eat, insert, toast), and from 1e the ladder's too (pinned into the vocabulary version and refreshed at most daily), with one sentence: "for anything that must fit a thing's shape or size (put in, sit on, open, eat, throw at), use call";
- "use the anchors listed; name a part only as the world line prints it, else by kind" replaces the `moves:` and `holds:` rule at prompt.ts:52, whose last sentence ("Any named part can also be moved with pose") is wrong today, since an unknown part fails silently (tasks.ts:816-817); prompt.ts:22's `open_<part>` state flags go too, since they do nothing for code-drawn things;
- the 17 examples (prompt.ts:57-90) in v2, plus `call`s (eat, and insert then toast) and one kind `pose` (`dog_1%tail`) with a relative move.

**Output size** against the 2,000-token cap (provider.ts:56), at about 3 characters a token (an estimate; the characters are measured): the 17 examples grow from 4,417 to 4,423 characters, and a long script, 40 steps (`MAX_STEPS`) that each move a part on two axes in metres, from about 960 to 1,440 tokens. At the cap the provider ends the stream: the steps already sent stand, and a step cut off mid-object gets an `error` event, where today the parser drops it silently (stream-parser.ts:1-5).

### 6.3 Job prompts

New in `src/server/llm/`: `program-prompt.ts` (the v2 reference, units, anchor types, the cardinality table, the two program classes and six example programs; the user message gives the verb phrase, props, and each role's anchors and sizes for the requester and two same-key subjects); `model-prompt.ts` (`ModelSchema`, class contracts, kit options, two example models); `props-prompt.ts` and `kinds-prompt.ts` for the 1b batches. All parse strictly and allow one repair turn.

### 6.4 Validation of streamed commands

`CommandValidator.handle` (validate.ts:39-58) parses each step with `Step2Schema` instead of `StepSchema`; a step that fails the parse is dropped with an `error` event (validate.ts:40-44). Today's id mapping reads v1 fields (validate.ts:94-240) and descends one `par` (:47-55), so it is rewritten: the validator walks every `Id`, `Ref`, `Role` and `RoleValue` field, through `par`, `if`, `each`, `use` and conditions, and maps each role part. `player` becomes the player's id; the ref of a thing the command spawned or detached becomes its allocated id (§3.10); a world entity id stays, and so does a name bound by `pick`, `each` or `use … as` inside its step; any other role drops the step with an `error` event. It resolves `call` through the ladder (before 1e, a `call` runs only a shared library verb, given a `self` and only roles the verb has; any other is dropped with an `error` event that lists the verbs there are) and checks every anchor and part name as the engine will bind it (§3.7; a building's joints by name through `findMovers`). On the client, `Engine.append` (engine/index.ts:643-645) binds each arriving step as a one-step program whose roles are the ids it names.

Repairs are **free and inline only**. Before the parse, a reference the model spelt loosely is respelt with a `warn` event (`spellRefs`, 1b): a named part written as an anchor (`toaster_4@sliderL` → `toaster_4.sliderL`), a space for the dot (`dog_1 tail`), a capitalised type (`door_2@Hinge`), or a bare part name on `operate`, `pose`, `detach` or `reattach` (prefixed with the step's id); it is then checked like any other. A reference that resolves to nothing is replaced, with a `warn` event, when exactly one anchor the field can take fits (for `operate`, one on a mover); a part name is never guessed. Otherwise the step is dropped with an `error` event listing the real anchors (errors already stream, routes/command.ts:66-68). No LLM repair turn runs inside a stream.

## 7. Engine and runtime changes, by file

### 7.1 New files

| File | Contents |
|---|---|
| `src/shared/figure/kinds.ts`, `kinds.overrides.json` | `PartKind`, lexicon, tagger, sides, joint map |
| `src/shared/figure/anchors.ts`, `anchors.lock.json` | `FigAnchor`, derivers and body plans, `resolveAnchor`, class contracts, signatures |
| `src/shared/structure/anchors.ts` | `structureAnchors`, `thingProps`, the shared hinge-side rule (§1.9) |
| `src/shared/props/{schema,infer,figureProps}.ts`, `props.gen.json`, `props.overrides.json` | section 2 |
| `src/shared/program/{schema,bind,rel,codemod}.ts`, `verbs/*.ts` | section 3; 1d's shared verbs as data |
| `src/shared/engine/{subscript,ik,gait,wheels,occupancy,offers,log,digest,lab}.ts` | 3.8, 7.4, 7.5, 7.5, 1.8, 2.6, 7.6, 7.6, 4.4 |
| `src/shared/sim/{kernel,materials,reactions}.ts` | 2.3, 2.4 |
| `src/shared/mind/{types,local,remote,system}.ts` | section 5 |
| `src/shared/figure/model.ts` | `ModelSchema` and `compileModel` (§4.6), shared by the server's model jobs and the clients that build delivered models |
| `src/server/gen/{ladder,router,embed,jobs,validate-program,models}.ts`, `src/server/routes/{programs,models,mind}.ts` | sections 4 and 5 (`models.ts` runs model jobs) |
| `src/server/llm/{program,model,props,kinds}-prompt.ts` | the job prompts (§6.3) |
| `scripts/{gen-anchors,check-contract,fuzz,pairing}.ts`, `scripts/mvp-set.json`, `.github/workflows/ci.yml` | sections 8 and 9; the MVP set (appendix A) |

### 7.2 Changed files

- **engine/index.ts:** `advance(realDt)` runs a fixed 1/30 s `step()` from an accumulator and exposes `alpha` for rendering; `update(dt)` (:625-632) stays a thin wrapper while `engine.fixedStep` is off (§7.6). `rngFor(salt)` = `makeRng(hash32(worldSeed, commandId or tick, entityId, salt))` replaces `pokePiece`'s `Math.random` (:209). `act()` (:312-340) runs a figure's v2 click program, else its v1 list until scale-out (§3.6); `prepareAct` calls `bindProgram` (§3.7) and keeps refs per entity, `append` (:643-645) binds each streamed step (§6.4), and the engine gains hooks for occupancy, the kernel, minds, budgets and the command log. `operateFigure` (:254-307) reads hinge range and slider travel from anchors, accepts `to` in 0..1, reaches derived sliders on moverless buttons (§10 example 4) and switches screens with `screens` (§1.3). The structure branch of `operate` (:218-247) takes an anchor's joint (a hinge, its grip or a door decal's key, §1.9) or a joint name, reads a number `to` as open or on at ≥ 0.5, and keeps joints two-state (`e.state[key]`, :229). `EngineEvent` (:29-48) gains `cause` on every event and `code` on `warn`.
- **engine/scheduler.ts:** the per-script body of `update` (:107-140) becomes `advance(script, dt)`; `Script` gains `parent` and `vars`; `claim()` (:86-96) compares root scripts (§3.8).
- **engine/tasks.ts:** the v2 move (3D arrival, `dur`, `arc`); the sub-script tasks, ReachTask, RollTask, EmitTask and PickTask; channel claims after resolution (:800 vs :816); every move turns wheel anchors through the wheel helper (§7.5); attach places through `resolveAnchor`; arrivals (:288) and landings (:395-397) attach at `@top` (§1.3), and `anchorFor` (:850-865) stores canonical names (§1.2) and falls back to `@top` (:864) until it goes with v1 at scale-out; height-scaled whole-body anims, Froude speeds, the fly bob and angle wrapping at script end (§8.1); `FallTask` (:312) takes an optional starting velocity and gravity scale (§11), which `push` uses.
- **engine/sizing.ts:** footprints come from the figure's box, not the sprite's aspect (`renderWidth` and `footprintRadius`, :28-41).
- **engine/place.ts:** `on` attaches at `@top` (:139-142), and `above` and `supportAt` (:146, :216) use the derived top, not `renderHeight`.
- **engine/world.ts:** `attach` defaults to `@top` (:169); `Transient` (:9-18) gains `clip?: {name, t0, rate, phase}`, `seated?` and `frames?` (memoised `solve()` keyed by pose version and scale).
- **shared/types.ts:** `Entity.sim?`, `Entity.rot?` (§2.7), `Entity.local?` (§7.6); `World.seed` (:100), else `hash32(slug)`, seeds every random stream.
- **engine/transform.ts:** `anchorOffset` (:41-70) resolves `@name` by canonical name on `poseOf` (§7.3), with re-hosted and merged geometry and §1.3's holding rule, and `@top` on a structure rides the surface under the child (:58-61); plain `top` (:57-62), used only by v1 until scale-out, returns the derived top's point, not the render height; `worldPos` (:73-89) reads memoised frames; `figureOfEntity` (:29-33) ignores the client's look (decision 12).
- **figure/pose.ts:** `anchorWorld(e, fig, anchor, t)` on `poseOf` replaces `socketOffset` (:81-94); `findPart`'s case and prefix rungs (:165) go with v1 at scale-out.
- **figure/anim.ts:** no `Math.random` defaults (:671, :825); re-authored biped walk and run and procedural gaits by body plan (§7.5); kind-driven `flap` and `hover` clips for every figure with `wing` parts, and clips address joints through the joint map (§1.3); `clipForGesture` (:846-860) warns `NO_CLIP` for a gesture (`isGesture`, gestures.ts:52) whose clip the rig lacks (§7.3); `setSpeed` (:699-704) uses leg length × scale, not unscaled `heightM` (:701), and flies any figure with wings, not only rigs with a `hover` clip (:702); prop wheel clips (:511-512) give way to the wheel helper and idle spinners come from spinner anchors instead of words (:508-510).
- **figure/sculpt.ts:** `standsApart` (:267-274) also keeps opener, control, wear and hand kinds apart, because programs pose them.
- **figure/types.ts:** `FigPart.kind?`; `FigAct` (:59-62) gains `v2?: {setup?: Step2[]; click: Program[]}`, which `Engine.act` prefers (§3.6) and which the 1c codemod writes at each set word's entry through a new act.ts helper, `withProgram(fig, v2)`; at scale-out `setup` and `click` become v2 and the `v2` field goes (§8.5); the mover doc at :25 is corrected (slides move along the *parent* frame's axes, figure/math.ts:60).
- **figure/items.ts:** `figureFor` tries the exact key before stripping articles (:344-347); `getFigure` (:309) consults the `FigureSource` overlay first (§4.4).
- **client/app.ts:** the engine is seeded from the world, not `Date.now()` (:122); from 1c the client sets `engine.fixedStep`, so `engine.update(dt)` runs `advance(dt)`, and drawing interpolates (§7.6); contract check and reload; the dev console (:341-344) sends v2 steps, and its offline fallback, `resolveStepsLocally` (engine/resolve-local.ts), is deleted; the look reaches only the renderer (`setFiguresDrawn`, :197, :209).
- **client/app/state.ts:** a 409 `reload` on save (§4.8) reloads the page; other 409s load the server's copy as today (:161-166).
- **client/traffic.ts:** its cars and passengers (:1232, :1301) are `local: true`; their wheels turn through the wheel helper, not a spin switched on above 0.3 m/s (:746-748); `seatSpots` (:1634-1667), also used by driving (client/drive.ts:205-282), returns seat anchors.
- **client/render/figure/view.ts:** `Entity.rot` (§2.7) applies inside yaw and tilt (:249-251); locomotion clip and phase come from engine `clip`; the seated pose comes from the engine (§7.3) instead of the client-only `sit()` (:156-173), which today runs for bipeds only (:219); the airborne test becomes 0.25 × h instead of 0.35 m (:207); lights work in every look, not only cel (:220-223).
- **client/anim/{ratings,viewer}.ts:** votes (the `PUT` at ratings.ts:238) carry the device id; the viewer lists trial models and gains the regenerate action (§4.5, §4.6).
- **client/render/figure/paper.ts:** a posed part's scale applies to its subtree, as in the solid looks (:267).
- **client/render/scene.ts:** held things use engine `anchorWorld`, not just a facing fix (:404-420).
- **client/render/structures.ts:** the door hinge side comes from the shared rule (:382-407 moves to `structure/anchors.ts`).
- **client/render/{tint,toon,cel,effects}.ts:** surface uniforms; `sparks` and `drip` particles.
- **server:** prompt, validator, command route (router, usage), provider (usage), db, classify and vocab as in sections 2, 4 and 6; the mock provider's canned scripts (llm/mock-scripts.ts, provider.ts:3) in v2, in 1b; `WorldBody`'s contract (§4.8); routes for models and mind plans; `auth.ts` and `env.ts` gain the owner passcode (§4.5).

### 7.3 Clip state, seated pose and held things

`poseOf(e, t) = samplePose(fig, clip.name, phase) + seatedPose(e) + partOverrides(e, t, fig) + IK deltas` is computed in the shared engine; the client's `Animator` reads `Transient.clip`, not its own random start (anim.ts:673). The **seated pose** moves from the client's `sit()` into `poseOf`, for every rig with hips and legs, so headless validation and the sit postcondition see it: the hip anchor goes onto the seat anchor; leg IK plants the feet when the seat is at most 1.05 × leg high, else the legs hang, and a seat whose part's lexicon stem is `saddle`, or a mount's back seat, straddles. Blinking and talking stay client-side. `worldPos` (28 callers, measured) solves the whole figure on every call today (pose.ts:86-87 via transform.ts:73-89; scene.ts:398 calls it per figure per frame), so it moves to the memoised frames.

An `anim` gesture whose clip a rig lacks warns `NO_CLIP` (strict in tests). The seven whole-body moves at the head of `ANIM` (schema.ts:15) are engine tasks that need no clip (`clipForGesture` returns null for `spin` by design, anim.ts:853-854, and prop rigs have no `hop` or `bounce` clip), so they never warn: a slice of bread hops and a watermelon bounces on any rig. Today `anim flap` on the winged fairy and angel finds no clip and does nothing (anim.ts:846-860).

### 7.4 Reaching

Analytic two-bone IK on kit chains (shoulder → elbow → hand, hip → knee → foot; poles down and back for elbows, forward for knees) writes pose deltas, `toEuler(R_local) − rest` (pose.ts:145-158), because `solve()` builds rotations from `rest + extra` (figure/math.ts:57-58). Out of reach, the fallbacks run in order: an `alt` anchor; with `lean`, a head ≤ 25° and torso ≤ 15° lean (CCD), then a crouch and stoop, then down on all fours, or a bow; bring the object to the hand (hats); else `UNREACHABLE` and the canned clip. The **crouch and stoop**, for a target below the lean, is one path from the lean to knees bent from 180° to 45° and the torso to 80°, the hips dropping while leg IK keeps the feet planted (§7.3); bisection finds its first pose that brings the target within reach of the shoulder (for `mouth`, of the mouth). Past the deepest crouch a person goes **down on all fours** (1b): the hips come up onto the knees, the shins flat behind and the feet laid back, sinking toward the heels at the end; the back tilts past level to 125° while the face comes round to looking straight down and no further (past that the brow, not the mouth, meets the ground); the hands turn palm down and go from the thighs to the ground under the shoulders, planted a third of the way down. Measured: the man, the woman, the boy and the baby each bring the mouth to a point 1 cm off the floor with no body part below it; a man crouches for a top 0.42 m up and kneels for one 0.3 m up or lower. A quadruped's mouth **bows** instead: the body pitches nose-down up to 25° about the hind feet while the front legs swing forward to stay planted. Such a reach does its own approach, which a `use` around it leaves to it (§3.5): the actor walks to where the found pose puts its reaching shoulder (the shoulders' midpoint for `hands`, the mouth for `mouth` and a bow) straight above the target, then lowers. The search runs once, when the reach starts, at most two per logic step (the rest wait), and the body keeps the pose until the next reach or `back`.

Measured on the set's 12 bipeds, a salute reaches the brow on 5 and the right temple on all 12 (on the catalog's 549 people, 460 and 549), so the temple fallback makes it universal; the brow is out of reach for big-headed figures (for the boy it is 0.375 m from the shoulder against a 0.343 m reach, for the baby 0.241 against 0.179), which is what `lean` is for. Clap leaves a gap of −0.01, −0.01 and −0.03 hand widths at 1×, 0.25× and 3× (palms just touching, §3.5), against today's 0.717. Facepalm reaches the face on the same 5 (434 people in the catalog). No set biped that wears a hat (the fairy, the farmer, the dolly) reaches its brim with the arm alone, so tip hat brings the hat down to the hand; 1b re-measures all of these on the real anchors.

Measured on the real figures, feet planted, standing where that rule puts them: the lean alone leaves the man's palm at 0.84 m and his mouth at 1.28 m. To grip a tennis ball on the floor (0.034 m up) he bends his knees to 51° and his torso to 77°, hips 0.32 m (0.50 leg) down, with the ball 0.64 m in front of the point between his feet and 0.21 m to his right; a football (0.11 m) takes 59° and 73°. For the tennis ball the boy needs 55° and 75°, the baby 65° and 71°, the man at 3× 49° and 78°. His mouth reaches a watermelon's top on a 0.76 m tabletop (a test surface, not the catalog's table) at 128° and 40°; on the floor it stops 5 mm above the 0.262 m top, which the boy (57°, 74°) and the baby (106°, 51°) reach. A dog's neck and head alone leave its mouth 0.11 m up (a cat's 0.11, a horse's 0.43); a bow of 12° (cat 17°, horse 20°) brings it to the ground 0.24 m ahead of the dog's centre (cat 0.17, horse 0.68).

### 7.5 Walking without foot slide

Engine-side phase advances by distance, `phase += v·dt / stride`, with stride **sampled from the clip** through `solve()` on first use (0.24 ms per person, cached by rig and proportions hash), never from a formula. That is not enough: the current biped walk (anim.ts:85-94) moves the lowest foot *forward* relative to the hips for 52% of a cycle (measured). So 1b re-authors biped walk and run with a linear stance sweep and knee bend only in swing. Quadrupeds lift their feet 0.036 leg lengths against the biped's 0.148 (measured), so they get a procedural diagonal gait. Every other legged plan gets a procedural gait by kind and side for any leg count (a tripod gait for six legs, a wave gait for eight), birds walk or hop, and fish and snakes advance a swim or slither phase by distance with no foot test.

Speeds scale by Froude similarity: speed words (`walk` 1.4, `run` 4, tasks.ts:15) and kind defaults (tasks.ts:172) are multiplied by √(L·s / 0.648), with L the leg length, s the scale and 0.648 m the man's leg, so the man keeps 1.4 and 4 m/s and everyone walks at Froude number 0.31, within two limits (decision 4(b)): walking never drops below 0.6 m/s, and a walker whose cadence (speed ÷ sampled stride) would pass 4 cycles a second hops instead, or flutters if it has wings. Legless rigs use L = 0.5 × body length. Walk switches to run at Fr = v² / (g·L·s) > 0.5, with hysteresis 0.45 to 0.55.

**Wheels turn wherever a thing moves.** The wheel helper (`engine/wheels.ts`) adds `distance / (r × scale)` radians to each `wheel` anchor's spin for every metre a thing travels, accumulated, never wrapped, in every move task, `roll`, the traffic cars and the player's driving.

**As built (collision).** Things that move on their own collide with the world (engine/collide.ts `pushOut`, engine/steer.ts, engine/grid.ts; tests/unit/collision.test.ts). A mover is one circle the size of its footprint (three along its length for a long thing that keeps its facing: a rolled car, a pushed bench), pushed each step out of structure walls (part by part, stepping up onto what is within `STEP_UP_M`), out of every free-standing thing that reaches above its step-over height and below its head (code-drawn things by their turned box, the living and pictures as circles; flat walk-on things such as rugs, paths and runways are walked over), and out of the player. What it is going to, what it was sitting on and, for a push, the pusher are passed through; seated and attached things ride their parent and never collide. Walkers, runners and drivers (v1 `move`, v2 ground-to-ground `move`, a `use` walk-up) steer as bug walkers: straight on while the way is open; when it is shut they pick the side that turns least and keep the obstacle on that hand until the straight way is open again from nearer than where they were stopped. A detour may take 4× the straight time plus 8 s; a walker that gets nowhere for 2 s, or is stopped short of something it was walking up to, stops there. Unobstructed walks still snap to their mark at the 12 s chase cap, as before. Slides (a push) and `roll` do not steer: they stop at what they hit. Thrown and dropped things move in short substeps against the same obstacles (no step-up), bounce off them (35% restitution, 70% scrub) and land on the highest top under them that they came down onto, from above only: a thing with a top surface (a table, a bed, a car) holds them up whether or not it is `solid`. An `away` placement for a thing already clear of its target goes on away from it on its own side. Everything is plain arithmetic over the world at the fixed step, in id order, so replays digest the same; one client's traffic only collides with its own. The grid is a 4 m spatial hash rebuilt lazily once a step (things over 12 m across are checked from everywhere), with each thing's bound and collision shape kept for the step and each structure's part reaches cached, so a walker looks round once a step for all the headings it tries. Measured on the everytown preset (5,036 things, 956 living, 12 new 8 m walks every 2 s): 25–29 ms a step against 30–33 ms before collision (the sim kernel is most of the rest); phase1 0.51–0.55 ms against 0.58–0.59 ms.

**As built (approach).** Getting into position to do something never goes through anything (engine/approach.ts, the `use` approach in engine/subscript.ts, the reach's walk in engine/ik.ts, the v2 `move`; tests/unit/approach.test.ts). Before, a `use` stopped at the table's edge and the reach after it then walked straight into the table to put its shoulder over the cup (up to 0.98 m deep in the demo's kitchen). Now the spot a walker wants to stand in (the anchor's normal out 0.75 of a reach, where the shoulder is over a low target, a `move`'s end) is checked against what would push its body out (`pushOut`); when it is in something, `standSpot` takes the free spot round the target nearest the wanted one and the walker (the pushed-out spot, then rings of 16 candidates from as far out as it wanted, a ring past the first that has one free), so it is its own side of a table before the far one. When the straight way to that spot is shut (a free look every quarter metre, `clearWay`), a handle, a button or a thing to take that is within a reach and 15 cm of a free spot on the walker's own side is worked from there rather than walked round to; a seat, a stand, an inside or another's body is always approached the way it faces and entered at the end. Walks steer as bug walkers (above). Close enough is fine: a `use` approach stops when the way is shut within its body and 0.75 m of the spot or within a reach and 35 cm of the place, or where it got stuck; stuck further off it tries another side (twice at most), all within the detour cap. A reach's walk (its last few steps) steers with a slimmer body (0.7 of its footprint: toes go under a table's edge), gives up after 1.5× the straight time and 2 s, and from short of its spot faces the target and takes the pose that puts the hand nearest it (as planned, a lean, or the start of a crouch), the arms clamped by the IK; the act goes on whether the hand touches or not. A walker's `move` to a spot inside something goes to the nearest free one; what it goes to (a seat, a bed, a horse) it may still go into. In the demo, a man, a woman and the blacksmith taking things off the kitchen and street tables from across them, and opening or closing the laptop, the package and the microwave: deepest stand inside a table 0.36 m on average and 0.91 m at worst before, 0 after (measured at 0.7 of the footprint), with the hand within 0.01–0.3 m of what it took. All of it is arithmetic in a fixed order, so replays digest the same.

**As built (two-person acts with the player).** The player's body stays where it stands (§2.6 "As built (the player's body)"), so for an act done together (`COMES_OVER`, engine/approach.ts: handshake, hug, high five, give, feed, pet) the other comes to it: a `use` whose actor is the rooted body and whose place is on another body that walks (a person or an animal on its feet, awake) runs `ComeBeforeTask` (engine/subscript.ts) instead of turning the body. It walks, steering, to `socialSpot`: straight in front of the player, at most 36° round (the nearer side first), the act's gap away (`SOCIAL_GAP`, a share of the two arms' mean reach: handshake 1.6, hug 0.95, give 1.5), and never so near that its chest or face is within `EYE_CLEAR_M` (0.6 m) of the player's eye, which is over their feet (a woman stands 0.9 m off); then it turns to face them. The player never moves or turns. Anyone doing something to the rooted body comes to stand in front of it the same way. A reach toward the rooted body, or what it holds, never walks (ik.ts `stretch`): from where it stands the arms go out as far as they reach, with no lean, so the face stays out of the view; the player's own body may lean into a reach just out of its arm, as its eye does not go with it, and it does not turn for a target within 40° of where it faces. The hands meet when they can, else the act goes on with them short. Before, the reach to the player's held-out hand walked her to put her shoulder over it, inside the player's own body circle, and the steering pushed her round to their side: in the phase1 world in first person she ended 0.44 m off at 90° to the view, 0.11 m from the eye, filling 92% of the screen (a hug: 0.05 m, 86%); now 0.9 m off, within 10° of straight ahead, 0.64–0.70 m from the eye at the nearest, filling 51% (handshake and hug alike; tests/unit/social.test.ts). Face-to-face acts between two others stand the same gap apart (the `use` approach stands off from the other's middle, not 0.75 of a reach from its chest), the handshake's hand is held out halfway, at the chest's height. A hand reaching across the body (the right one to a point left of the chest, as to the right hand of someone facing it) turns the upper arm in: the elbow comes forward and down, a little out (`elbowPole`), a point by the chest is kept a hand's breadth in front of it (`clearOfTorso`), and an arm that would still pass through the torso's box is solved with the elbow out wide (`armThroughTorso`). Which hand: the one asked for; a handshake (a reach to another's hand) keeps the right and crosses over; any other one-hand reach that does not take hold of the thing goes to the other hand, if it is free and reaches without the body moving where the one asked for cannot (and, stretching to the rooted body, the hand whose shoulder is nearer).

**As built (riding and driving).** On something rideable (the `rideable` flag: a horse or another big quadruped, a bike, a skateboard, a scooter, a hoverboard, a car, a dump truck), the player's walk pad steers it instead of standing them up (engine/ride.ts, client/app/ride.ts; tests/unit/ride.test.ts). The client sends the pad to `engine.steer(throttle, turn)`, a logged `steer` input quantised to 1/32 that holds until it changes, and each logic step `rideStep` moves the ride by it, so a replay steers the same way and digests the same. Forward up to the run ring is up to a cruising speed (a mount's trot, Froude-scaled to its legs; 12 m/s for a car, 3.5 for a skateboard), past the ring (or with Shift) up to its top speed (a gallop, 22 m/s for a car); back is a slow reverse, and letting go coasts to a stop. A mount and a hoverboard turn at a rate of their own, slowly on the spot; anything on wheels turns by a bicycle model, only while it rolls, less sharply the faster it goes. The ride moves on the ground, is pushed out of walls, things and the world's edge with `pushOut` (slowing by how squarely it hit) and stops at water; its gait clip or its wheels go by the distance (`travel`), the rider stays attached to its seat and turns with it (as does anything else attached to it), and the player's yaw turns with it (in the step, not logged). Steering stops while a command moves the player or the ride ("I ride the horse to the barn" still plays as before), and idle life leaves a ridden animal be. A "Get off horse" button replaces the action bar while riding (E on a desktop too), running `dismount`; on a chair the pad still stands the player up. The camera follows the ride as it is drawn between steps: third person from behind (getting on swings the view round to look where the ride points, and it eases back there once the player has not looked round for 1.2 s while moving), first person at the rider's eyes with their height eased against the gait's bob and no roll. Not merged: the town's GTA-style `DriveController` (client/drive.ts, E or Drive by a car in the town) still drives with its own client-side physics, logged as `vehicle` positions.

### 7.6 Determinism

A fixed 30 Hz logic step sits behind `engine.fixedStep`: on for the server, the validation harness and tests from 1b, and for the client from 1c, with render interpolation. Before each step `advance` notes where every top-level thing stands, and after a frame's steps it notes where they ended. Drawing (`WorldModel.renderPos`, `renderYaw`) slides a thing from the first to the second by `alpha`, the share of the next step real time has reached, and anything held moves with its holder. Only what the steps moved slides: a thing the client moves between steps (traffic, the car you drive) is drawn where it is, and a jump of more than 3 m is drawn at once. Part poses and reaches show at the step rate. Before 1c the frame `dt` (client/app.ts:470) drove the scheduler (scheduler.ts:105-143), so identical commands could end in different places on different machines.

**What must be the same, and what makes it so:**

- **One seed.** `World.seed`, else `hash32(slug)`; every random draw comes from `rngFor` streams (§8.3), and the client stops seeding from `Date.now()` (client/app.ts:122).
- **One input stream.** The **command log** records everything that changes shared state, stamped with the logic tick it applies at: command text and the streamed steps as they arrived, clicks and pokes, player positions and vehicle input, and remote mind intents (§5). Replaying the log on the same world gives the same digest.
- **One view of players.** Idle life today faces the local player and keeps to things within 60 m of them (idle.ts:71; client/app.ts:131), and engine steps that mean "the player" read the local one: a move to the player (tasks.ts:177-198), a piece popping off toward them (:341, :352), an effect with no place put 3 m in front of them (:916). Minds and idle read the shared player list (§5) in id order, and "the player" in a step is the player who issued the command (its `cause`).
- **No client-only things in the simulation.** Traffic is client-only and never saved (traffic.ts:1-8), yet its cars and passengers live in the engine's world (traffic.ts:1232, :1301) and update from the camera position (client/app.ts:469). `Entity.local` keeps them out of the kernel, offers, minds, occupancy and the digest.
- **The look is render-only** (decision 12): today the sprites look makes `figureOfEntity` return null (transform.ts:29-33, set from client/app.ts:197, :209), which changes anchors, acts and poses for that client alone, and the paper look makes moving things turn toward the viewer (`isSolidFigure`, transform.ts:23-27; tasks.ts:240-252), which changes their yaw.
- **Ordered, quantised state.** The kernel runs every 3rd step and minds every 8th, both over sorted ids; meters are quantised to 1/4096.

`digest(world)` is FNV-1a over the non-local entities in id order: id, position to 1 mm, yaw, `rot` and pose angles to 0.01°, pose offsets to 1 mm, state, meters, attachments and occupancy. Digests are compared on one engine build (its id is in the digest header), since any clip or rule change legitimately changes them.

### 7.7 Performance budget (per logic step, 30 Hz)

| Item | Budget | Basis |
|---|---|---|
| anchors | 0 per frame | shipped (§1.5); 0.40 ms mean (4.2 ms max) per runtime-derived figure, once, memoised |
| frames (`solve`) | ≤ 0.2 ms | ≤ 20 holders or reachers × 0.01 ms per `solve()` (measured), memoised |
| IK | ≤ 0.16 ms | ≤ 8 reaches × about 6.3 µs (7.3 crouching), only while reaching, plus at most 2 crouch searches of 0.05 ms (all measured) |
| kernel | ≤ 0.3 ms per step | its 10 Hz tick (≤ 0.9 ms desktop worst case, measured max 0.87) spread over 3 steps |
| minds | ≤ 0.4 ms on mind steps | 20 × 0.02 ms (estimate), every 8th step |
| offers | ≤ 1.2 ms (4 radius queries); 0.3 ms on phones (1 query) | 0.3 ms per radius query, measured |
| **total** | **about 2 ms desktop worst case; about 7 ms on a phone at the assumed 3× slowdown, about 4 ms with one offer query** | sum of the rows |
| looks | 0 new programs, 0 new draw calls | uniforms on existing materials |
| download | about +160 KB anchors and +30 KB props, gzipped | lazy per district; re-measured in 1b |

The phone figures are assumptions, so 1b ends with a **phone check**: the kernel, minds and offers are profiled on a mid-range phone in a town scene, and if a step costs over 1 ms the kernel drops to 5 Hz and pair checks halve before anything else changes; a per-world kill switch turns the kernel and its looks off entirely (§2.5). The client fixed step (decision 10) waits for that check.

**Measured in 1b** (`scripts/phone-check.mjs`): the generated village (119 to 125 things, with its people's idle life), a Pixel 7-sized page in headless Chromium, the logic step timed in the page, one offer query for the player each frame. No real phone was available, so a 4x CPU slowdown stands in for a mid-range one (the budget above assumes 3x). The kernel is not built yet (1d), so it is not in these numbers. Each row is a 20 s run; the second of each pair ran while another build used a core, so the truth on a quiet phone is nearer the first.

| | step mean | step p95 | step max | minds mean | offers mean (p95) |
|---|---|---|---|---|---|
| desktop | 0.28 ms | 0.7 ms | 2.1 ms | 0.04 ms | 0.05 ms |
| desktop, busy | 0.99 ms | 4.3 ms | 10.6 ms | 0.13 ms | 0.07 ms (0.2) |
| 4x slowdown | 1.57 ms | 5.8 ms | 18.4 ms | 0.19 ms | 0.20 ms (0.9) |
| 4x slowdown, busy | 2.29 ms | 14.3 ms | 18.0 ms | 0.21 ms | 0.27 ms (0.9) |

**Measured in 1d**, the same way, with the kernel, 15 s runs: `FIRE=40` lights the village's first 40 flammable things, which spread to 41 burning.

| | step mean | step p95 | kernel per step | kernel per tick, mean (p95, max) |
|---|---|---|---|---|
| desktop, no fire | 0.39 ms | 0.9 ms | 0.02 ms | 0.05 ms (0.2, 0.4) |
| desktop, 40 fires | 0.49 ms | 1.4 ms | 0.26 ms | 0.78 ms (2.6, 5.5) |
| 4x slowdown, no fire | 1.29 ms | 4.0 ms | 0.09 ms | 0.26 ms (0.9, 2.3) |
| 4x slowdown, 40 fires | 2.51 ms | 8.3 ms | 1.07 ms | 3.20 ms (8.3, 14.3) |

The kernel meets its desktop budget with 40 fires (0.26 ms per step, 0.78 ms per tick on average). The tick's spikes are fires turning things to ash. The first build cost twice this; indexing the tick's things into arrays (children by parent, geometry in typed arrays, numeric hash cells, a stamp per source in place of a set) halved it. On the slowed phone a fire this size costs about 1 ms per step, at the fallback's threshold, and the whole step stays within 3 ms. The fallback is therefore a rule of the world's state rather than of the device, so that every client steps alike (§7.6): past 64 things burning (`BUSY_BURNING`), the kernel steps at 5 Hz with twice the step and half the pair checks, and goes back to 10 Hz when the fires die down.

The step's mean fits the phone budget above without the kernel, and an offer query fits its 0.3 ms on average. Almost all of the step is the scheduler's move tasks. Its worst spikes were each figure's first walk deriving its gait (5 to 25 ms on a desktop) and the first offer query near new things (about 20 ms); both are now worked out a little each frame from the start (`warmGaits`, `warmOffers`, 1 ms each), which brought the slowed worst step from 47 ms to 18 ms. The 5 Hz fallback is therefore decided when the kernel lands in 1d, against this baseline, and the client fixed step can go ahead in 1c.

**CPU for the rules, GPU for the drawing.** Minecraft is CPU-bound because one thread runs the world's ticks and builds its chunk meshes. Paperville keeps the simulation on the CPU, because it must give the same bits on every machine (§7.6) and GPU arithmetic doesn't promise that, and pushes drawing to the GPU wherever per-frame JavaScript work can go:

- **Particles (1d).** Fire, smoke, steam and water become one instanced particle system: each particle's position, size and fade are computed in the vertex shader from its birth time, start and velocity, so the CPU only writes new particles. Today each of 320 pooled sprites is its own draw call, moved by JavaScript every frame (client/render/effects.ts:77-190). This is what makes uncapped fire (decision 6) cheap to draw.
- **Instancing (1d).** Repeated identical models (a row of fence posts, a forest of one tree, a crowd of the same bird) draw as one instanced mesh per model and look.
- **State looks.** Char, wet, frost and toast colour are material uniforms (§2.5), not new meshes or textures.
- **Later, not in Phase 1:** the fixed step in a Web Worker, so a slow tick never costs a frame (the sculptor already runs in one, client/render/figure/cel.ts:62), and posing far figures on the GPU with baked animation textures.

## 8. Migration plan

**One path.** Every world gets each change when its step ships. The 1b deploy sets the first `CONTRACT`; at it and every later bump the server deletes saved worlds and the programs, models and validations of older contracts (§4.3), and stale tabs reload (§4.8).

**The set first.** Phase 1's commitments cover the MVP set (appendix A). The other 3,646 things keep their 5,751 click lists, unchanged, on v1 (§3.6). They get every engine change (§8.1) and best-effort anchors and props (principle 7); typed commands and shared verbs reach them where those anchors allow, else fail loudly (§1.6); the smoke test (§9) guards their clicks. Scale-out converts them and deletes v1 (§8.5).

**1b, foundations:** the shared machinery every later step uses (§12's 1b row), with the set's 13 sockets renamed in the catalog source (§1.2). Until 1c every click list runs on v1.

### 8.1 What players will notice

- **1b.** Whole-body moves scale with the thing: hop 0.4·h within [0.04, 2.4] m (today a 0.15-0.6 m clamp, tasks.ts:634), shake 0.06·h with no 0.15 m cap (:640), bounce 0.03·h (today 0.05 m, :646-648), fly_away 6·h (today 10 m, :709), the fly bob 0.08·h (today 0.2 m, :277). Speeds, gaits and wheels follow §7.5; turn targets wrap at script end, so the scooter's 980° wheels (objects-05.ts:4113) no longer jump +100° on the way back; a thing is drawn airborne above 0.25·h (today 0.35 m, view.ts:207). Winged figures flap and hover, sitting knows seat height, held and attached things ride their anchors on the posed figure, dropped things rest on the derived top, and `operate` uses anchors' range and travel (§7.2, §7.3). Typed commands stream v2: an unknown attach place is `ANCHOR_MISSING`, not today's fall back to the top (tasks.ts:864), and a full one `NO_SLOT`, not shared (tasks.ts:856-861). The §8.3 bugs are fixed.
- **1c.** The set's clicks follow each thing's size and shape; other things keep their v1 clicks.
- **1d.** The kernel and the reaction table: fire spreads, a slice of bread toasts, cheese melts, and water puts fires out instead of today's extinguish rule (§2.3, §2.4).
- **1e.** Typed commands reach the shared verbs through `call`, the router answers "subject verb object" without the command LLM (§4.1), and unknown words get generated models (§4.6).
- **1g.** Minds replace idle life (§5).

### 8.2 1c, converting the set's 158 click lists

1c converts the MVP set's 158 click lists and 3 setups once: `codemod(v1) → v2` writes each word's `setup` steps and one `thing` program per click (verb `click`, §3.6) at its entry in the catalog source, and each must pass the v2 validator (§4.4). The codemod:

1. turns a part name into `self.<part>` and a socket name, canonical since 1b, into `self.<canonical name>` (`'self.slot2'`), in an attach's `where` (all 9 of the set's attaches name a socket) and in ids, where it is an occupant reference;
2. turns the set's 18 fixed-metre moves (in 12 things) into measures, since at ±30% part sizes 35% of the catalog's land more than 15% off (measured): part motions become fractions of the part's largest extent (unit `s`), whole-thing moves fractions of `h`, and the button's cap move into `cyl1` a move to that reference, `move: {to: 'self.cyl1', off}`;
3. turns each `operate` name into the movers today's matcher reaches (engine/index.ts:257-275), resolved once: 8 of the set's 99 reach two, so "gates" becomes `part: ['self.gateL', 'self.gateR']`;
4. leaves angles, times and words alone.

A program that fails validation gets an LLM-assisted rewrite from the v1 list, the anchors and the report, plus one repair turn; one that still fails is dropped and logged, and its thing loses that click. The piggy bank's penny, which fails the fit (§3.4), is the known case; a dry run at the start of 1c finds any others.

**As built (1c).** `scripts/codemod-1c.ts` converted all 158 lists and 3 setups. They live in one file, `src/shared/figure/set-acts.ts`, keyed by word: written once by the codemod and edited by hand from then on. `getFigure` applies them with `withProgram` (figure/items.ts), and the v1 lists stay in the catalog entries until scale-out for the tools that read them. Beyond the four rules above:

- an `operate` name resolves through `moversNamed` (engine/index.ts), the same matcher v1 uses, so a list is written only where a name reaches several movers (the gate's two leaves, the french doors, the package's flaps, the car's lights);
- a socket that is its thing's only anchor of its type is named by type (`self@inside`), because a mirrored variant renames `insideR` to `insideL`;
- poses in one `par` that share a move vector share a unit, so the scooter's deck and wheels move together;
- a thing turning to face the player is dropped, as v1 dropped it at run time;
- v2 `operate` writes no state when a mover is already where it is asked to go by default (the blacksmith's lit forge, `on` at rest).

The validator, `scripts/lib/set-acts.ts` (run by tests/unit/set-acts.test.ts), does three things:

- parses each program strictly;
- runs it on the stock figure and the five contract variants, with §4.4's `any` codes failing;
- compares each click on the stock figure with its v1 list: the same parts end in the same poses, the same movers in the same states, the same things in the world, the same lines said, and no outcome (`NO_SLOT`, `EMPTY`) that v1 did not have.

One program needed a rewrite, and none was dropped. As predicted, the piggy bank's penny fails the slot fit: the catalog's penny is a pile of coins, 67 × 27 × 31 mm, against a 12 mm slot. Its click now drops a nickel (21 × 21 × 3 mm). The outcomes left on variants are physical: full-size bread does not fit a quarter-scale toaster (`NO_SLOT`, then `EMPTY`). In the browser, the phase1 demo's 80 things with acts went through three rounds of clicks on the client's fixed step with no strict warning. The demo's toaster starts empty on purpose, so that typing can load it (§8.4 1b), and clicking it empty notes `EMPTY` for its slots.

### 8.3 Audit bugs and fragilities

Bugs fixed in 1b, each with a regression test of the new behaviour:

| Bug | Where | Test |
|---|---|---|
| refs don't survive between clicks | engine/index.ts:359; check-catalog.ts:45-46 shares one ref set across lists, hiding it | the package's clicks in order, no `STEP_SKIPPED` |
| "the constitution" draws nothing | figure/items.ts:345 strips "the" before lookup, missing other.ts:3743 | `figureFor('the constitution')` finds it |
| unstable part names in animals-b (94 entries) | `uid` never reset (animals-b.ts:18, :27; animals-a.ts:19-24 resets it) | two builds give identical names |
| `shrink()` doesn't scale sockets | people-a.ts:266-269; the fairy's hand socket is 3.9 hand-widths off (measured) | sockets within 0.25 host sizes |
| lights only work in cel | view.ts:220-223 | the lamp lights in every look |
| silent clamps | schema.ts:22-25, :136-137; 9 catalog acts, none in the set | check-catalog fails on a new `CLAMPED` (§3.6) |
| prefix part matching | pose.ts:165 | the v2 resolver matches names exactly (§1.6), so `hand` never reaches `handle` |
| pose channel claimed on the raw name, so two references to one part don't preempt each other | tasks.ts:800 vs :816 | `self.lever` and `self@slider` (the same part) preempt each other |
| unknown pose part fails silently | tasks.ts:816-817 | `ANCHOR_MISSING` |
| `Math.random` in the engine | engine/index.ts:209, anim.ts:671, :825 | digest test (§9) |
| harness replaces catalog figures | act-lab.ts:75, figure/items.ts:352-354 | a validation run leaves `getFigure(word)` unchanged |
| check-catalog not in `npm test`; no CI | package.json:19 is `vitest run`; no .github | CI runs it |

Fragilities found in the audit: sizes from the vocabulary height (sizing.ts:23-25) give way to the figure's body × scale (§3.1); the sprites look, which changes the simulation (transform.ts:29-33), becomes render-only (decision 12); parts melted together can't be posed (sculpt.ts:267-274), so kinds that programs pose stand apart (§7.2); fetch, today only for a fixed list of dog words (DOG_LIKE, anim.ts:821), becomes the `playful` trait on any quad (example 16); the origami look's rebuilt face accessories (shrunk, or a rod split into `<name>` and `<name>_back`, face-layout.ts:175-251, :216) are ignored: anchors come from the engine's figure, and face anchors from the body plan (§1.3); arms assumed to hang at ±6° (anim.ts:675-684), so other rest poses read as held stances, wait for Phase 2.

### 8.4 Definitions of done

| Step | Done when |
|---|---|
| 1b | playable: typed commands load the toaster and work its lever, open a door, seat someone on a chair and wag a dog's tail, all through anchors; the set's lock file is committed and reviewed; the contract, smoke, digest and sub-script tests pass in CI, with the fixtures (toaster 2 slots, pool table 6 pockets, chocolates 0, sofa 3 seats, §9's tops and streamed commands); the phone check is measured |
| 1c | playable: the set's clicks run v2 and the client runs the fixed step; each of the 158 click lists is a validated program in the source, or dropped and logged; the set runs without strict warnings |
| 1d | playable: a slice of bread toasts and then burns, cheese melts, fire spreads through the house scene and a bucket puts it out; these 41 shared verbs validate on every rig and class in the set they claim: `sit`, `stand_up`, `ride`, `mount`, `dismount`, `insert`, `toast`, `melt` (the reaction table calls it, §2.4), `open`, `close`, `operate`, `press`, `toggle`, `switch`, `pull`, `turn`, `pick_up`, `put_down`, `drop`, `carry`, `give`, `throw`, `catch`, `fetch`, `eat`, `drink`, `push`, `roll`, `float_up`, `walk`, `run`, `extinguish`, `wave`, `clap`, `salute`, `facepalm`, `tip_hat`, `handshake`, `hug`, `bow` and `dance`; the toaster matrix and the fire digest pass; structures burn and open; the kernel meets the phone check |
| 1e | playable: a rain dance is written once, then cached; "the dog eats the toast" starts in under 0.1 s through the router, without the LLM; a segway gets a model, and a generated model and creature reach a second client; the ladder runs end to end on the mock and the real provider; costs are recorded |
| 1f | playable: every offer on the set plays a rated, validated program, and a thumbs-down retires one; the **pairing harness** (`scripts/pairing.ts`) rates 400 random (actor, verb, target) triples from the set and at least 372 are sensible, which puts the 95% Wilson lower bound at 0.90; the owner's rating hours are done |
| 1g | playable: a farmer with bravery < 0.7 flees a burning house and a dog with playful ≥ 0.6 fetches a thrown tennis ball (example 16); minds run reflexes in a town scene without budget warnings; the 1,000-command fuzz has no crashes; two clients replaying one command log reach the same digest; viewer complaints become tests |

**The world does things by itself (owner's direction, 1d).** Wherever a real thing would change on its own, the kernel should make it: candles burn down, spilled wax and oil spread fire, melted things stick, people get out of the heat. New rows come from what things are made of and how they behave (their props), never from a list of words, so a generated thing gets them too.

**As built (1d).** The kernel is `src/shared/sim/` (meters and materials, the reaction table, the `Kernel` that ticks at 10 Hz on every third logic step). Its tests are tests/unit/kernel.test.ts (the §10 toaster timings, cheese, fire spread, water, game rules, the house burning and opening, the fire digest, 200 things alight) and tests/unit/toaster-matrix.test.ts (every set word through the stock and a rethemed toaster, against a committed fixture). The 41 verbs are `src/shared/program/verbs-body.ts` and `verbs-things.ts`, with their cases in the contract test, each run on every claimant in the set on the stock figure and a representative on all six variants. Looks and particles are `src/client/render/looks.ts` and `effects.ts`, with pictures in docs/review/1d-looks. In the browser, the phase1 demo toasts and burns a slice of bread, melts cheese beside it in the toaster's other slot, and burns the house, which a boy puts out with the bucket, with no warnings. Choices made along the way:

- **Heat.** Big things burn longer (a material's burn time times the thing's size in metres, at least 1). Air heat pulls toward a temperature that falls off with distance rather than adding a fixed rate, so a thing at the edge of a fire's reach warms a little and one beside it catches. An emitter's air heat reaches from its middle: a toaster heats what is in its slots, not the bench. Candles and lanterns are contained flames: they burn fuel rather than catching (the `used` meter): a candle's wax lasts 5 minutes and it shrinks to a stub as it goes, a lantern's oil 10, then each goes out for good (`spent`). Knocked over (tilted past 45°), a lit one spills (`spilled`): the wax or oil drips, and its flame burns loose, so what it lies on can catch. A flammable thing held in heat short of catching (a slot, a burning thing it touches) smoulders: it dries and chars, smoking, and catches the sooner the more it has charred (its ignition point falls by half at full char). Toastable things brown instead. A puddle wets what stands in it, never a building beside it. Cold and hot things rest at -10 and 80 °C.
- **Burning out.** Paper and most small things become ash. A structure burns out to a ruin (`burnt_out`) and stays standing.
- **Inert.** `inert` is judged once, when a directed heating begins (a toaster's slot), so burnt toast hops out on the third heating. A fridge's cold never throws things out.
- **No cap.** Nothing limits how many fires burn. Past 64 the kernel steps at 5 Hz (§7.7). The per-command firing budget is not enforced.
- **Deferred.** The impact, magnet, shock and noise rows wait for later steps, so a thrown bottle does not break on a wall (a contract todo).
- **People and heat.** A living thing that feels the heat (45 °C) steps away from what heats it most, says so and looks scared, unless it is busy (a man throwing a bucket over the fire stays) or asleep. Bodies take heat in at a fifth of their size's rate and shed it at the full rate. Heat it cannot escape burns it (`burned`, a line and a sad face), not a faint; someone inside a burning building passes out from the smoke after about 20 s (the `smoke` meter). Minds with fears and bravery come in 1g.
- **Props.** Cheese melts where it is, and is flammable once it has dried and charred; toast is toastable, and ash no longer breaks. Something that melts in a slot or a hollow sets there: it is `stuck` (nothing lifts it out) and its host is `gunked`. Melted cheese in a toaster smoulders on the next heating, catches, and the toaster shorts.
- **The toaster.** Its two toasting clicks call the shared `toast` verb, so their lines differ from v1, and the 1c validator skips that comparison for it. A slice of a thing (cheese) goes into a slot as a unit piece when the whole will not fit.
- **Verbs.** `extinguish` has two programs, with a tool and without, since roles cannot be optional. A person with no bucket stamps out a fire no taller than half their height, else shouts for water. Gesture clips turn joints by their stock names, so a renamed body waves and bows standing still (contract todos). Quads got a play-bow clip. Leaving a seat faces the way the seat does, and stepping off one lands on the ground. A numeric `operate` on a structure's part means its second state. A reach to a point beside one's own feet walks and crouches to it.
- **Looks.** States are floors for the meters' looks (a wet thing looks wet whatever its meter). Instancing is not built: figures carry their own look uniforms and fades, and far structures already merge. Particles are one instanced draw.

**As built (1e).** The ladder is `src/server/gen/ladder.ts`, the router `src/server/gen/router.ts`, the cache key `src/shared/program/key.ts`, program validation `src/server/gen/validate.ts` on the lab engine `src/shared/engine/lab.ts`, costs `src/server/llm/usage.ts`; their tests are tests/server/ladder.test.ts and router.test.ts. On the mock, "the man does a rain dance" is written at rung 4 (about 0.2 s, the dancer thinking meanwhile) and then served from rung 1 through the router in about 11 ms with no tokens; "the dog eats the toast" is rung 0 through the router in about 11 ms. Choices made along the way:

- **Keys.** A role's signature holds only what the program reads (its rig, anchor-type counts capped at "2+", part-kind counts, named parts, flags, and material or size class only when a step tests them), so a rain dance is `rain_dance|self=rig:biped` and every biped shares it. The read set is the program's, not each role's.
- **Rungs.** A library verb whose needs fail on the requester climbs the ladder rather than failing. Rung 2 is OpenAI text-embedding-3-small at 256 dimensions, accepted at cosine 0.92; rung 3 asks Jev about 0.80 to 0.92 and accepts p ≥ 0.7. Either is skipped without its key; a hit on them is stored under the request's key, so the next one is rung 1. The vector search is a linear scan. A failed job becomes the actor saying "I don't know how to X."; there is no nearest-program fallback yet.
- **Validation.** §4.4's steps run on the requester, up to 4 set peers with its signature and 3 variants; postconditions are coarse, per verb family. The library's `push` reads `self@chest` without needing it, which the static check now flags (left as is, recorded by a test).
- **Router.** `[det] subject [do/does/please] verb [particle] [det] [object]`, 2 to 12 words, each noun matching exactly one thing; anything else (and, then, unknown verbs, ambiguous nouns, a cached verb whose key does not match) goes to the LLM.
- **Delivery and contract.** `{t:'program'}` and `{t:'model'}` go before the step that uses them, once per command; the client logs a learnt program as an input, so replay holds. `CONTRACT = 1`; a client on another contract is told to reload. There is no `worlds.contract` column or 409 on a world save yet.
- **Costs.** Every command and job writes its tokens and dollars (grok-4 fast at $0.20 in and $0.50 out per million, an estimate to check against the console; the mock costs 0). Both job kinds share one `complete()` call and the `gen_jobs` table.

**As built (1f offers and fill).** The offer table is `OFFER_VERBS` in `src/shared/engine/offers.ts`, coverage and the bulk fill `src/server/gen/fill.ts` (`Filler`), the routes `src/server/routes/offers.ts`, the local run `scripts/fill.ts`; their tests are tests/unit/offers-fill.test.ts and tests/server/fill.test.ts. On the mock, the set's 81 code-drawn words give 1,181 offers to a man (and a dog, for a quadruped's own verbs), every one with a program: 1,091 validate on their cast before the fill, 1,176 after it (10 program jobs; the rest were served from the cache those jobs filled). The 5 left are the dump truck's cab door, out of a man's reach, and the photo booth's flash (the contract test allows that one its UNREACHABLE). Choices made along the way:

- **Which verbs.** Every library verb with a role a thing can fill is offered, 30 of them, but `catch` (a reaction: `throw` calls it, and its `from` is no thing) and `melt` (the kernel's). `throw` and `push` are `act`; the rest are `interact`; no library verb is `evil` yet. Utilities run from 0.9 (`extinguish`) down to 0.1 (`run`). `walk`, `run` and `push` take any thing at all, so the world line's `does:` leaves them out (`generic`). `press` and `toggle` are not offered on a thing that opens (a door's hinge).
- **Roles.** §2.6's rule, extended: with the actor as `self` and the thing as `target` (else the first other role), a role left over takes what the actor holds when it meets that role's needs (`throw` and `give` an item, `extinguish` with a bucket as its `tool`); with nothing fit held there is no such offer, and nothing is thrown at or walked to that the actor holds. The thing plays `self` only for the verbs that allow it (`insert`, `toast`, `eat` and `drink` fed, `roll`, clicks), and starting it takes hands (but for nosing a ball along). An `insert` with nothing in hand is offered but not ok (`state`): no program binds without an item.
- **States.** A verb that means nothing out of its state is offered only in it: `extinguish` on a burning thing, `put_down` and `drop` on what the actor holds, `dismount` on what it rides. `mount` and `ride` take a free seat, else a free deck (`no_slot`); `pull` is `state` when every lever and handle is out already. Other verbs check reach (the thing's foot within the actor's hands, or mouth) and someone else holding it.
- **Clicks.** With `acts: true` each thing with a click act is offered `click` (class `interact`), the thing playing its next click program; off by default, so the world line and the model checks keep to verbs a `call` can name.
- **Cost.** Each actor and thing pair's static part (which of a verb's programs their needs allow) is compiled once, so a query runs only the dynamic checks: 0.014 to 0.02 ms a target and 0.15 to 0.2 ms a radius query over 40 things (240 offers) on a desktop; holding something (throw, carry and fetch on everything) doubles the offers and the radius query is about 0.4 ms.
- **Coverage.** Each offer is asked in a lab world (the actor, the thing beside it), empty-handed, then holding a slice of bread, then in the state a stateful verb needs (a closed thing opened first, a fire lit, the rider on, the thing in hand), or with the thing's movers shut when the offer failed on them; an ok offer wins. A role the offer leaves open gets a set word that meets its needs (for `insert`, one that fits a slot: a ladybug for the piggy bank). The program served is the library's when it validates on the cast, else a validated cached one for the cast's key (rung 1), else the failing library one. Validation is gen/validate.ts's on the cast (requester and three fuzz variants), stored in `validations` with the cast as its subject (`self=man,target=horse`); clicks run after the word's setup and the clicks before them, on the stock, re-proportioned and mirrored figures.
- **Validator fixes.** A thing that takes something in (`attach` to it) and an actor that lets go of what it held count as doing something visible; `put_down` is not an `insert`; walking up to a big thing is measured to its footprint. The library's `open` and `close` stoop to a low grip (`lean`), which with the shut state fixed them on ten set words (a bucket, a box, a drawer, a car door).
- **The fill.** Failing offers, one job per `verb|cast`, go to `Ladder.job` (rung 4 whatever the library holds), two at a time, capped by jobs and by dollars (from `gen_jobs`), each recorded as a `fill` row in `gen_jobs`: a second run skips what is filled or failed (unless `retryFailed`), and a run cut short goes on where it stopped. On the mock a written program is a placeholder (hops and a line), so a filled `push` or `hug` validates without being a push or a hug: the real provider writes the real ones, and ratings judge them.
- **Routes.** `GET /api/offers/:word?actor=man|dog` (behind the passcode, like the other routes) runs what is not stored yet, a second or two for a word. `GET /api/offers` totals only the words done and works through the rest in the background. `POST /api/admin/fill` and `GET /api/admin/fill` are the owner's, through `isOwner` in `src/server/owner.ts`, which answers no until the owner cookie's check is installed with `setOwnerCheck`. Structures (the house, the well...) are not covered: the lab runs code-drawn figures only.

**As built (1f viewer and pairing).** The viewer's programs mode is `/anim?mode=programs` (src/client/anim/programs.ts, its DOM-free part programs-core.ts) and its models mode `/anim?mode=models`; the clicks mode at `/anim` is unchanged apart from tabs to the other two. The programs mode asks `GET /api/offers/:word?actor=man` and `?actor=dog` for every set word, stands the thing in front of the actor on the client engine (the actor at the origin facing it, the thing facing back, apart by their sizes; set structures are built as mvp-set.json pins them), learns the offer's program and runs it with the offer's roles as soon as the stage is on screen. It shows the verb, actor and word, class, rung, validated and hash, and the crowd's tally; keys 1, 2, 3 vote down, meh, up through the votes API (target `program`, the offer's hash) and the next one the filter wants comes up 0.3 s later, so a rating is one key after the play; R (or a tap on the stage) replays, N or Space skips, the arrows step through everything, G is the owner's regenerate. Filters: unrated (by hash, so one vote on the library's `sit` covers every seat), failing (no program, or not validated: shown with the reason and not rateable), and one word; the progress line counts distinct rateable programs and the minutes left at 5 s each. The models mode lists `GET /api/models` (new: every model not retired, with its body) and plays each one's first click, target `model`. The votes client is a local stand-in, src/client/anim/votes-api.ts, with the functions of src/client/net/votes.ts. The pairing harness is `src/server/gen/pairing.ts` (with `scripts/pairing.ts`, `POST`/`GET /api/admin/pairing` in src/server/routes/pairing.ts and the judge's prompt in src/server/llm/judge-prompt.ts); its tests are tests/unit/pairing.test.ts and tests/server/pairing.test.ts, the viewer's tests/unit/programs-viewer.test.ts, pictures in docs/review/1f-viewer. Choices made along the way:

- **Population.** Actors are the set's code-drawn people and animals (22: rig not `prop`), targets every code-drawn set word (81); the eight structure words are left out (the lab runs figures only). 737 of the 1,782 pairs have an ok offer (934 offers, under 1d's offer table). A pair is drawn uniformly among those, then one of its ok offers uniformly, seeded, without repeats while there are enough.
- **Playing.** A fresh lab engine per triple (fixed step, seed 7, strict anchors), the program from an injected resolver: on the server the ladder's rungs 0 and 1 (`ladderResolver`), so nothing is written for the harness; at most 25 s. Strict means validation's `any` row, a failed bind, a throw, not ending, or no program at all. The trace (at most 12 lines) says what was said, attached, gestured and changed, and how far each thing moved and what it ended on.
- **Judge.** Only clean runs are judged, 20 to a `complete()` call with `{job: 'judge', items}` (one meta per batch rather than per triple), at temperature 0, answering `{verdicts: [{id, sensible, why}]}`; what an answer leaves out is asked once more, then counts as not sensible. 400 triples cost about 20 calls. The mock judge calls everything sensible except an empty trace or a ladybug, butterfly, spider or goldfish doing a person's verb.
- **Pass line.** z = 1.96: 372 of 400 gives a lower bound of 0.9007 and passes, 371 gives 0.8978 and fails. On the mock, seed 1: 369 of 400 (lower bound 0.892, FAIL): 14 `insert` offers on the toaster and the piggy bank made with nothing in hand have no program that binds (the offer leaves out the item the library's `insert` needs), and the mock judge turns down 17 small creatures sitting on things and working the toaster. Both are what the harness is for; the real judge runs on the server.
- **Owner only.** The admin route takes an `isOwner(c)` from its deps or from the context variable `isOwner` (an app-wide middleware sets it); with neither it refuses everyone (403). The app passes the owner cookie's check (§4.5) in its deps. The last report is kept in memory. `POST {wait: false}` answers 202 at once and `GET` gives the report when done; `scripts/pairing.ts --remote <url>` does that with the owner's cookies from `PW_COOKIE`.


**As built (slapstick, pieces and held animals).** Typed violence is cartoon slapstick on paper cutouts. `detach` takes any drawn part by its kind, listed or not (`man_1%head`, `robot_1%upper_arm:r`, a car's wheel by its anchor, `car_1.wheelL`: a root part comes off when it is a wheel). The piece is a thing of its own (`man#head`), with the owner's flags less `alive`, a mass that is its share of the owner's, and `holdable` when a hand can hold it. It pops out, falls past anyone standing by and bounces. A living thing that loses its head is dead (see "As built (dead is dead)" below; it used to be knocked out, which `reattach` undid). `whirl` is an anim (`anim whirl`): a held thing goes round its hand (a transient angle the renderer turns it by, not in the digest), and a free thing turns on the spot and ends as it began. Two library verbs use these: `whirl {self, item}` (pick it up, raise the right hand above the head, whirl four times) and `strike {self, target, [tool]}` (pick up the tool, walk up, wind up overhead, bring it down on the head, or across the chest for a tree). Both stay off the offers and the action bar. Holding goes by girth, not length (`heldByGirth`, props/infer.ts; `tooBigToHold`, offers.ts): a thing whose middle side fits a hand (0.45 m) and is at most 2.6 m long is `holdable`, and so is a creature whose middle side is under 1 m, or a two-legged one under 1 m tall (a snake, a cat, a dog, a baby; not a girl or a horse). Weapons and tools whose drawing is wider than a hand (axe, scythe, lasso, flag, rope, shovel) get a real mass and `holdable` in props.overrides.json. The validator reads loosely written part references (`baby_36%armR` is `%upper_arm:r`, `dog_1%paw` is `%foot`), and the prompt teaches `strike`, `whirl`, `detach` on a head and `knocked_out`, with a beheading and a whirled snake among its examples. The mock LLM answers "X cuts off Y's head with Z", "X swings Y around its head" and "X hits Y with Z". The tests are tests/unit/actions.test.ts. Not done: a man still cannot carry a girl (she weighs more than his 40% lift share and people are not `holdable`), and a thing thrown at a person is caught rather than hitting them.

**As built (dead is dead).** The owner beheaded a man and watched him walk about headless and later get his head back. Three causes: a head off only knocked him out (`knocked_out`, a temporary state, the same one a punch gives); a walk he had started before the blow (idle life's wander, a mind's flee or look, a goal) kept carrying the body along the ground with its legs going, because being knocked out stopped nothing already running; and two things put the head back and stood him up: clicking the head (a piece lying on its own jumped back onto its owner) and the action bar's top button on a body that was down ("Wake him up", which reattached every piece). Now (engine/death.ts): a living thing (alive, a person or an animal, not the player's body) that loses a vital part (`head`, `neck`, `torso` or `pelvis`: beheaded or cut in half) gets `state.dead`, a lasting state saved with the world, in the digest and replayed; `set state {dead:true}` kills the same way without cutting anything. Dying stops whatever held the body's channels (`Scheduler.drop`, as when another command takes a thing), cancels its mind's intent, drops its goals and its mind's needs, lets go of what it held (and slides it off a seat), and tips it to 85° like a dropped sack with one bounce; a puff of dust goes up. It then has no mind, idle life, goals, offers or acts. A step that would have a dead thing act by itself (say, a gesture or hop, a walk or run, reach, use, pose, a face, a goal) is passed over, and a `call` with it as `self` fails (`PLAN_FAILED`, so the command's steps on what it would have acted on are skipped); either way the nearest person up and about says "I don't think the man is getting up." once per command (nobody near: nothing). It can still be acted on: struck, shaken, poked (it wobbles), slid or thrown. Its head is a thing of its own for good: clicking it wobbles it, `reattach` puts it back without waking the body, and `knocked_out:false` does not stand a dead one up. Only a `set state {dead:false}` a command asks for brings it back, and only with nothing vital off (reattach the head first). The renderer draws the dead and every taken-off piece still: no idle loop, breathing or blinking (a body's eyes shut, a head keeps a startled face). Those near react (in the engine's own scripts, seeded streams, id order): whoever stood within 3.5 m holding something says a line ("Oops.", "Whoops!"); up to four living things within 10 m that are not busy scream ("Aaah!", "Eek!") or start, and run off. Knocked out is unchanged and still temporary. The prompt says a beheaded or killed one is dead by itself, stays dead and is never written acting; its beheading example no longer has the head speak, nor the mock's the dead man. Tests: tests/unit/death.test.ts.

**As built (item interactions).** The action bar (`planActions`, src/shared/engine/player-actions.ts) scores every candidate for what is held and what is looked at and gives the best to use and the next to the extra button; with a gadget in hand and nothing looked at, the third goes to interact. Things go *in* what has an opening (a slot, an `inside` anchor behind a door, or the mouth of an open container) and never *on* it; *on* is kept for a table-high surface wider than the thing. `Take X out of Y` is the hold button for anything sitting in a slot, behind a door or in a container, and the use button once it is done (toasted, melted, hot). A held weapon offered `Hit X with Y` (the library's `strike` with the player's body; a sharp one took the head off half the time, otherwise the target was knocked out), since replaced by the free swing ("As built (a free swing, and its arc is physical)"); the knocked-out get `Wake X up`. A held magnet offers `Use magnet on X` for `magnetic` things (the new `attract` verb: it flies over and sticks), and a rule (`Rules.magnets`) pulls loose metal within 1.1 m of a carried magnet on its own; steel things carry `magnetic` in props.overrides.json. A phone calls the nearest person (who answers and walks over) or rings out, takes a photo and plays music others dance to; a camcorder records. A microwave `cook`s what is inside it (door shut, plate and lamp on, heat at the inside anchor, ding), a creature can be petted, paper read, lights turned on and off by the control their part takes (a knob turned, a lever pulled, a candle blown out). Controls, opening and the player's own verbs are filtered so nothing is pushed, pressed or switched that should not be. The new verbs are src/shared/program/verbs-play.ts (`attract`, `phone`, `photograph`, `play_music`, `record`, `cook`, `pet`) and the insert variants in library.ts; the phase1 preset now runs each thing's setup (bread in the toaster, milk in the fridge; the microwave starts empty). Tests: tests/unit/item-actions.test.ts. Over the demo's 88 things, faced empty-handed and holding six props, odd labels went from 206 to 0 and item-specific actions from 195 to 376. Not done: lying on a bed, kicking a ball (it rolls), one thing per inside slot (the fridge holds one), and steering a ridden horse (elsewhere).

**As built (fuzz, budgets and costs, minds).** The close of Phase 1 (1g), with its tests in tests/unit/fuzz.test.ts, budgets.test.ts, minds.test.ts, complaints.test.ts and tests/server/costs.test.ts.

- **Fuzz.** `scripts/lib/fuzz.ts` (`runFuzz`, CLI `npx tsx scripts/fuzz.ts [--commands N] [--seed S] [--only I]`) runs sessions of ten commands, each on a fresh world in turn: a small kitchen (a woman, a man, a sword, the toaster and bread, cheese, a microwave, a fridge, a chair, a ball, a dog, a piggy bank), a small yard (a horse, a girl, a boy, a cat, a bucket, a magnet, a bunk bed, an anvil, a laptop, a stool) and the phase1 demo, with idle life and minds on. A command is one of: an offer's `call` from `queryOffers`; a random library verb with random roles (wrong types, a missing role, an extra one, a verb that does not exist); random valid steps of every op (spawn, detach, attach, move `by` and `to`, anim, say, set, emit, par, each, wait...); a goal with a trigger; a player action from `planActions` (the evil button a third of the time it is there), or hold, drop and throw; a typed sentence from the mock's scripts, or junk steps, through the server's `CommandValidator`; a cancel, an undo (cancel all and load the snapshot taken before the last action) or a struggle; a save and load (the saved world must digest the same once loaded); a change of sky. The next command comes 0.2 to 4 s later, often while the last still runs. Each third step a watch checks that nothing has a NaN position, turn, scale or tilt, nothing stays under the ground or out past the world's edge (or 200 m up) for 4 s, and no script runs past its 60 s budget and a slack; after the last command the session runs until it is not busy, and every fourth session is replayed from its command log and must digest the same. A crash is a throw, one of those, a save that does not load the same, or a replay that differs. The fuzz runs in production mode (strict anchors off: it names missing things on purpose). It found two crashes, each fixed at the root with a test: a `move by` further down than there was ground put a baby under it (a `by` move now stops on the ground), and the player sitting on a stool could pick it up, which carried the seat they sat on up with them, ever higher (`hold` refuses a thing that carries the player's body; the hold button says so, greyed). It also found that the end-of-session check counted the short scripts life keeps starting (a mind's walk, a turn) as stuck; the check now counts only what outlived the budget. CI runs 200 commands (about 4 s); seeds 1 to 5 at 1,000 commands each end with no crash, about 2,500 simulated seconds in 15 to 20 s each.
- **Budgets.** A command stops gracefully when it goes over, and its lead (the first living thing it set doing something) says why: steps (`MAX_BOUND_STEPS`, 200 bound steps run: "That's enough for now."), things made (`MAX_MADE`, 24 spawns, builds and detaches: "That's plenty of those!", warning `BUDGET_SPAWNS`, new) and time (60 s, `TIMEOUT`: "I've been at this too long."), in engine/budget.ts (`stopOver`), checked each step. The older limits stand: 40 streamed steps (`MAX_STEPS`), calls nested 4 deep, 8 a `each`, 10 actions a `par`, 8 reaches at once. On the server each command, talk turn and fill job has an LLM budget (`COMMAND_BUDGET` in server/llm/meter.ts: 6 calls, 100,000 tokens, $0.05), spent by the command's stream and every rung-4 write or repair it starts. A call the budget cannot afford is not made: a rung-4 write fails as any failed job does (the call step is dropped as before), and the command ends with reason `budget` and its lead saying "That's all I can think of for now." (narrated when it has no lead).
- **Cost meter.** Every LLM call is recorded in a new `llm_calls` table (time, day, kind, world, command, model, tokens in and out, dollars) by `CostMeter`, which wraps the provider and the embedder the app hands to everything (`meter.provider`, `meter.embedder`). The kind comes from where the call is made (an `AsyncLocalStorage` context set by the command, talk and fill routes) and the job: command, repair, talk, ladder (rung-4 writes), model, judge, fill, embed. A failed call is recorded with its prompt's estimated tokens. `GET /api/admin/costs` (owner only, 403 otherwise, behind the passcode like the other admin routes) answers today, the last 7 days by day, each kind's calls and dollars over the 7 days and its dollars today, the ten worlds that cost most this week, and the budget. The HUD's ⋯ menu shows the owner one line, "LLM today $0.012 (9 calls) · 7 days $0.20", read from it when the menu opens (`costLine`, client/net/votes.ts; only when `/api/me` says owner).
- **Minds.** `MindSystem` (shared/mind/system.ts) runs in the engine's fixed step after the kernel, in place of the old idle tick. Each living thing that is awake, not hidden, not the player's body, not ridden by the player, and on the ground or sitting has a mind. Every 8th step (`MIND_EVERY`) it visits up to 20 of them round-robin in id order (`MAX_MINDS_PER_TICK`); each step in between only local things get idle life. A visit drifts the needs by the time since the last one (`MindState`: hunger, tired, bored, social, curious, scared, 0..1, each by the thing's seeded traits: bravery, curiosity, energy, sociability, playful, from its id and word): hunger and boredom and loneliness rise, tiredness rises standing and falls sitting, curiosity rises toward the trait while something new is near (a thing made in the last 20 s, one moving fast, someone near doing a command or a goal) and falls otherwise, fear fades. Then the mind's `reflex(world, self)` picks at most one intent. LocalMind (shared/mind/local.ts), in order: **flee** a burning thing within 6 m or a thing flying at it within 4 m (when its bravery is under 0.7, or the thing is within 2 m), crying "Fire!" or "Whoa!" and running away; **stand up** when rested and bored; **eat** food within 5 m when hungry (`call eat`); **sit** on a free seat within 6 m when tired (`call sit`); **greet** a person or the player within 4 m when lonely (face them, wave and say hello; an animal wags or nods); **look at or go to** something interesting when curious or bored (walk over through `call walk` when it is over 3 m off, then face it and think or look round); **go home** when it is one placed to stay (`state.stay`: the demo's people) and has wandered more than 0.6 m off; else nothing urgent, which is the old idle life (wander, fidget; a thing on display only fidgets), folded in as `Idle.life`. Intents run as `mind_<id>_<n>` scripts through the same v2 path as a command (`engine.openMind`, the call planner, so a seated man curious about a ball gets up first), at most 4 new ones a mind step (fleeing always starts), and what they do serves the need (eating sets hunger to 0.05). The order is player commands, then agenda goals, then minds, then idle: a thing a command or a goal is using is left alone and its own intent is stopped at the next mind step; nothing starts within 12 s of a command having used the thing unless it is urgent (fleeing); a running intent is replaced only by a more urgent one. Minds are not commands: the scheduler's `busy` ignores them, and they never count as a thing's command for the agenda. Everything is in the fixed step from seeded streams (`rngFor('mind', id)`), the needs are saved with the world (`World.minds`) and are in the digest, so a replay of the command log decides the same. The interface for the soul API later is `Mind` (shared/mind/types.ts): `reflex(world, self): Intent | null`, where `self` is what the thing perceives (its needs, traits, home, the things within 10 m in id order, what moves fast, who is busy) and an `Intent` is a goal name, v2 steps (or a place to walk to), an urgency and the needs it serves. `engine.minds.setMind(id, mind)` puts another mind in a thing (a RemoteMind will return intents the server planned, logged as inputs). On the demo (20 living things, 17 with minds) three minutes of nothing typed give 22 greetings, 45 looks, 14 walks over, one meal, one sit and a walk home. A mind step costs a median 0.34 ms of thinking (0.37 ms with starting what was chosen, which binds and plans a call as a command does), above §7.7's 0.4 ms on average (0.55 and 0.72 ms) because of occasional spikes of a few ms.
- **Complaints as tests.** NPCs walking through tables (approach.test.ts), a clone on clicking the bunk bed (player-body.test.ts), cheese put on the microwave, toast that cannot come out, a magnet that does not pull, a sword with no attack (item-actions.test.ts), a ride that cannot be steered (ride.test.ts) and things turning to face the viewer (acts.test.ts) already had theirs. New in complaints.test.ts: the camera holds still (first and third person) while the player picks up, hits with and throws things, and the third-person avatar's carry pose holds a small thing raised and in front, and a wide or heavy one in both hands at the chest.
- **Not done.** LocalMind is code, not the wiring table of rows (a thing that is not alive has no mind yet); no RemoteMind or `/api/mind/plan`; dogs fetching a thrown ball (example 16) is not a reflex; minds read the world directly rather than a `Percept` with events; the mean mind step is over its 0.4 ms budget.

**As built (show, don't tell: every act animated).** `scripts/lib/animated.ts` plays every act of the Phase 1 demo on a fresh engine and records whether whoever does it visibly does something: every button on every demo thing (`planActions`' five slots, the evil one also looked at from behind someone, empty-handed and carrying each of eight probes), every click act of the set, and every offer a standard actor gets on a set word (gen/fill.ts's coverage). An act is ANIMATED when the doer, the thing worked, what is carried or what the act spawns plays a clip, gesture or reach, poses a part, works a mover, moves, turns, tips, squashes or fades, or makes a particle effect (the player's arm pointing at what a button works is left out: it is the same for every act); else ONLY-TALK, ONLY-STATE or NOTHING. It also checks the player's own part in first person on a phone: SEEN when a hand of their body that does something is drawn inside the view, VIEW when their body acts with all of itself or goes onto a seat. `npx tsx scripts/animated-audit.ts out.md` writes the report; tests/unit/animated.test.ts fails on any act that is not ANIMATED or not seen. Before (without the evil slot): 3,901 acts, 3,768 animated, 97 only talk, 36 nothing. After: 4,203 acts, all animated, the player's part SEEN in 940 and VIEW in 57, none unseen. What changed:
- **A line said standing still comes with a beat** (engine/tasks.ts, generic): a `say` of 0.8 s or more by someone not otherwise moving (no motion of theirs beside it in a `par`, nothing playing on them, no channel of theirs held) gets one in the same script: a person nods (shakes their head at a "no", "can't", "won't"), an animal hops, a thing bounces.
- **A click on a structure that does nothing else is a knock** (engine/index.ts): a puff of dust, and a prop-like one (a bench, a stall) shakes once. A wall's click still never opens a house's door.
- **Hand fixes:** "Call someone" buzzes the phone in hand while it rings; someone too small to stamp a big fire out shouts for water with their hands round their mouth (`shout`, a new biped clip) or hops about; Read picks the thing up and holds it before the eyes, the head following the lines (`read`, a new biped clip).
- **The player's own act in first person**: the arms drawn in first person act out the gestures of the body a command moves (the engine only keeps a gesture's time and each figure in the world plays its clip itself, so they never moved for a point, a wave or a shout), and a hand that does something is brought into the view. A whole-body act of the body's (a nod, a stomp, a spin) dips the view once. How the arms do it was redone after the owner's "my arms still do crazy things in 1st person": see the next note.
- The library parses each program once per process (program/bind.ts), so a fresh engine is cheap enough to make for every act.

**As built (first-person arms viewmodel).** The owner: "my arms still do crazy things in 1st person view". A recorder (`scripts/lib/fp-arms.ts`, `npx tsx scripts/fp-arms-audit.ts out.md`) plays every player act of the demo on a fresh engine (idling, looking up, down and round, a walk of the player's own body with and without a sword, sitting and picking up a sword there, picking up and carrying each holdable, and every button slot on every demo thing, the evil one also from behind someone, empty-handed and carrying a sword, a cup, a phone, a bucket and a candle: 2,187 acts; 2,389 with the fire, water and appliance acts below) and measures the arms as the client draws them, every frame, through a phone's and a laptop's lens: how far each hand and elbow moves on screen, how much of the screen the arms cover, how big a hand is, whether an arm stretches, goes behind the eye or more than an arm's length ahead, shows its sleeve or shoulder, bends its elbow the wrong way, shows a hand at rest, holds the carried thing away from the hand or upside down, or does something with a hand never seen. Before, the player's body (which every button gives them) swapped the stance arms for the body's own arms, mirrored, stood at its feet and shifted into the view, drawn over everything; that one switch made most of it: on both screens a hand on screen at rest in 2,119 acts, a jump of more than an eighth of the screen in a frame in 1,263 (the worst 6.1 screen heights, arms flashing between the two rigs), sleeves and shoulders in view in 1,232, the held thing away from the drawn hand in 664 (the world copy at the body's hand, the drawn hand shifted), arms behind the eye in 12, a busy hand never seen in 11 (riding, sitting), hands more than 1 m ahead drawn over the world in 7, the elbow bent backwards in 5 (setting things on fire with a candle), a hand bigger than 40% of the screen in 4 (1.33 of its height) and up to all of the phone's screen covered. Now one arm model, used by the client and the recorder alike (shared/engine/viewmodel.ts `ArmsViewmodel`, on the stance rig of shared/figure/arm-stance.ts `armRig`): the arms always hang from the camera at the stance's place and scale, never from the body, and never further than an arm's length ahead. Each hand has a goal each frame: an empty hand at rest is just below the bottom of the view; a hand that holds something is in the stance, holding it by its grip and axis (`stanceHold`); a hand the body is using (`actingHands`: the body posed with its reach, gesture or non-walking clip against without it, by more than 12 cm) is where the body's hand is from its shoulder, in the chest's axes and as a share of the arm's length, carried to the viewmodel's shoulder, then kept inside a box of the view (`ACT_BOX`: on the hand's own side of the middle, clear of the bottom text box, 0.42 to 0.75 m ahead of the eye and half to 90% of a reach out from the shoulder, so the forearm never points back at the eye); it stays up 0.4 s after the body stops using it, so a hand that acts in bursts does not bob. Each goal is solved by a four-joint IK (forward, out, elbow, upper-arm roll) that pulls the elbow down, out and back, and the joints move toward it by a critically damped spring (12/s, at most 180°/s), so a hand comes into the view and goes again smoothly and the elbow never inverts. The camera never moves for any of this (act from afar). What the player holds, in their hands or their body's (`heldNow`), is drawn in the viewmodel hand and its world copy hidden. Then, from the fire, water and appliance work: what is done *with* a held thing or *to* the player shows too. The held thing is always placed on the viewmodel hand as posed, so a lit candle held to the newspaper ("Light X"), a thing hit or thrown with, goes with the hand that acts rather than staying at the stance's spot; a thing turned in the hand of its own (a `pose` on the body's hand: pouring, emptying) tips with it, its top away from the eye (`handTip`, `stanceHold`'s `tip`, at most 110°: by its grip when it has a handle, else about its own middle, which comes up to the hands as it tips), so the watering can is seen tipping as it pours, up where the hands hold it; and something done to the player themselves, who has no body to play it (a zap from a fork in the toaster: the kernel emits a `shake` on `player` with the yelp), jolts both hands up into the view and shakes them for about a second (`joltOf`, `ArmsViewmodel.jolt`: the shake added on top of the spring, 5° at 5 Hz, never a snap), then lowers them. The recorder plays these too (a lit candle to the newspaper, the watering can filled at the well, poured on the woman, poured out and tipped empty, a fork pushed into the toaster), and the test requires each to be seen; it also measures how much of the screen what the hands hold covers (its parts' boxes as drawn), at most 45% as for held things (held-audit.ts): the tipped watering can covers at most about a fifth. After, on both avatars (the man and the boy): none of those things in any act; the worst frame-to-frame jump 0.086 of the screen's height, at most 15% of the screen covered, the biggest hand 0.24 of its height, the furthest hand 0.78 m ahead, what the hands hold covering at most 32% of it. tests/unit/first-person-arms.test.ts runs the same sweeps (the basics on both avatars, every button empty-handed and carrying a sword or a cup) and fails on any of them, plus the model's own rules: an empty hand rests out of sight, a gesture brings its hand into view within 12 frames without a jump and lowers it after. Not changed: sitting on the demo's chair puts the eye against the bunk bed's post beside it (the seat camera, not the arms).

**As built (fire and water are physical).** Owner: "holding a candle to something close enough can also light it on fire; careful not to make this too sensitive", and "a watering can that actually needs to be filled and can be emptied" (universal rules 13 and 14). Flame heat (sim/kernel.ts, constants in sim/materials.ts): a heat source of at least 300 °C (`FLAME_MIN_C`) that is not aimed into a slot is a flame, and heats from its flame point (each emit anchor, wherever the thing is: on a table, in a hand, swung by a person) by the distance d from that point to the nearest surface of the heated thing (its upright cylinder), through f(d) = 1/(1 + (d/d0)²), d0 the flame's own size (half its flame part's largest extent, 3 to 50 cm). A thing is pulled toward 20 + (T − 20)·f at `FLAME_RATE[size]`·f a second (tiny 0.6, small 0.45, medium 0.2, large 0.1, huge 0.03), and heat under 5 % of the flame's (`FLAME_WEAK`) does not count. Measured with a 600 °C candle: paper in the flame lights in 0.8 s, 2 cm off in 1.5 s, 5 cm off never (about 170 °C); a newspaper in 1.5 s, a sofa in about 4 s; 10 cm off nothing catches, and a book 30 cm from a candle on a table never warms. What holds a flame (a hand, the person, the table or holder it stands on, anything but a building) is not heated by it, and heat fades as soon as the flame is taken away. Burning things keep the old spread (reach 0.5 + 0.5 × size). A candle or lantern burns as a flame, not as a fire: `on_fire` and its drawn flame go together (lit means the flame shows), it can be picked up and carried lit, nobody flees it, water puts it out for good, and a flame held to an unlit one lights it (the `kindle` reaction row). A held lit flame offers "Light X" (the library's `ignite`: hold it against X until it catches; "Get closer to light X" when out of arm's reach, 0.58 m from X's edge), and held against something long enough it lights by itself. Liquids (sim/liquids.ts): a holdable container with a rim that does not burn carries `state.fill` (0..1; unset is full when its figure draws water, like the bucket, and empty otherwise), and its drawn water shows only while it has some. Water comes from a well, fountain, sink, pond, puddle or anything that gives water off. Buttons: with an empty vessel at water "Fill X at Y"; empty elsewhere "Fill X at <nearest water>" (walks there) and "It's empty" (tips it, says so); full "Pour water on X" (a burning thing first; the new `pour` effect: drops from the spout, steam and out on a fire, a soaked person shouts, a plant is watered) or "Pour out X" (a puddle). New library verbs `ignite`, `fill`, `pour`, `empty` (program/verbs-liquid.ts, off the offers), conditions `{filled}`, `{water}`, `{lit}`, and the planner fills an empty vessel at the nearest water before `extinguish` (or says "The cup is empty!"). The demo has a plastic watering can (handle, spout with a sprinkler rose, fill opening; held by its handle) by the well, empty, and a lit candle beside a newspaper on a table by the fire. Tests: tests/unit/fire-water.test.ts (sweeps over every flame source and every liquid container in the catalog), tests/unit/kernel.test.ts.

**As built (characters remember).** Owner: "Bro the characters have no memory... if I smack his ass... he should remember that. Each character should have a running memory of the shit that happens to them." Nothing remembered anything: a reaction (the tag table, §2.4's mischief) played and was gone, minds tracked only needs, and talk sent the last six lines. The gap was in the design: §5's `Brief` had a `memory` field and RemoteMind a `mind_memory` table, but the as-built minds dropped it, and no check asked whether what is done to a character lasts (universal rule 10 covered bodies, not feelings). Now every living thing (a person, a humanoid, an animal; the player is "the player") keeps a memory, in shared/mind/memory.ts (`Memory`, `engine.memory`):

- **Written by the engine, never the LLM**, from what actually happens, through three generic hooks, so a new verb or prank is remembered for free: the reaction table's steps carry reserved `felt*` keys on the victim's first beat (`set {state: {felt: "butt_smack", felt_by: "player", felt_tag: "offended", felt_lv: 3}}`; mischief.ts `reactionSteps`, `burnSteps`, the slap back's `felt_did`, a thrown thing's `thrown_at`), which tasks.ts hands to memory instead of storing; every library `call` whose role other than `self` names someone alive (a hug, a handshake, a strike, a thing given, water poured on them) when its body starts (subscript.ts); and state changes (`on_fire`, `knocked_out`, `frazzled` from a live slot, a part coming off on the living; `broken`, `charred`, `soggy`, `burnt` on a thing with `state.owner`, the demo's phone being the man's, blamed on whoever took it), the player picking up what someone owns, a talk turn's lines (the talk script's cause verb), and those near a death (death.ts). Who did it is the cause's actor, else the player for a player's command; nobody for the world's own doings (caught fire from the sofa).
- **An episode** is the clock time (first and last), the kind, who (and what with), valence (−1..+1), intensity, `seen` (a witness: those within 6 m get it at 0.4 of the valence) or `did` (I slapped the player back), a count, and the text as the character would say it, made from the button's label (`labelMemory`: "Smack {their} ass" → "the player smacked my ass"; a witness's "the player smacked the man's ass"). Repeats by the same one merge ("smacked my ass ×3"); a generic one arriving with a specific one (the burn's `on_fire` after the prank that lit it) strengthens it. At most 40 a character, the least important forgotten first. Importance fades with the world's clock (agenda.ts: saved, a minute a second of play), halving in 2 to 17 minutes by strength and count. Memories are saved with the world (`World.memories`, the server's world schema), in the digest, and replay the same.
- **Feelings** (`feelingAbout(id, other)`, cached until the memory changes or the clock moves on): an attitude, tanh of the faded valences about that one (witnessed ones weaker), with flags: grudge (under −0.35), fond (over 0.35) and scared (something frightening from them in the last few minutes: set on fire, knocked out, a part off, someone killed in front of it).
- **It shows.** Reactions escalate by history with the doer (`times`): the second time "AGAIN?!", a stomp and a level up; the third "THAT'S IT!", a harder retaliation (both hands) and storming off; a pal's mild prank is laughed off ("Ha! Good one."). Minds (local.ts `remembered`, before needs): someone it fears within 7 m sends it running (urgency 0.75: not inside a command's hands-off); someone it holds a grudge against within 4 m gets a glare, a line ("Oh. It's YOU.") and its back turned, at most every 20 s, and never a hello; rarely (12 % of turns, at most every 2 minutes, attitude under −0.5) it gets them back, walking up to flick them on the head ("This is for earlier!"), which eases the grudge; a pal within 5 m gets a warm wave ("Hey, pal!") and may be followed. The action bar refuses a handshake, a hug or "call over" from someone angry or scared ("Hmph. Not after what you did.", a step away); a typed or talked command is obeyed, after a grumble ("Fine. But I haven't forgotten."). The world line prints `mood: angry at player (smacked his ass ×2)` (and `belongs to man_1`), and the system prompt says to keep characters in it; the talk prompts carry the character's top 8 memories (`IT REMEMBERS`, with how long ago; the suggestions' message without, to stay a cache key) and its feeling, with a rule to bring them up; the mock answers "You've got some nerve talking to me after smacking my butt." The dialogue chips show "remembers: ..." over them while it feels something about the player, and the client's suggestion key includes the mood.
- **Tests**: tests/unit/memory.test.ts (remembered with who and a drop in feeling; the escalation and the ×3 merge; a witness weaker, one far off nothing; a pal laughs it off; the cap keeps the important and feelings fade; the refused handshake and the grumbling typed one; the mind's snub instead of a hello, faded hours later; fled from after a burn; the world line fields; save, load and replay digest the same; and the sweep: every direct and item prank on a person or an animal, the reaction-setting verbs, and fire, a knock-out, a zap, a thrown thing, a ruined owned phone, a talk turn and a death seen all leave an episode on the victim) and tests/server/talk-memory.test.ts (the talk and command prompts carry it, the say route sends it, the mock brings it up).
- **Not done**: memories are the engine's facts in fixed words; a soul API's mind will get them in its `Brief`. Animals' memories show only as fleeing, growling and a wag.

**As built (a free swing, and its arc is physical).** Owner: "Swinging the sword should work like any other video game. It just swings it around and can interact with objects in the game via physics" (universal rule 20). Before, attacking was a targeted script: looking at someone with a weapon gave "Hit woman with sword" (the library's `strike`, then a `detach` half the time or `knocked_out`, chosen by the button); with nothing looked at there was no swing, and what a blow did was whatever its caller wrote after it, not what the blade met. The process gap: attacks were specified as targeted verbs with scripted results (§3's `strike`: "the blow only; say what it does after it"), and nothing in the design or the audits asked what a held thing does when it is simply swung, so there was no rule and no sweep. Now (engine/swing.ts):

- **The swing.** `Engine.swing(at?)` is a logged input (the log's `swing`), with a 0.37 s cooldown: the player gets their body where they stand (logged, as any command gives it), nothing is targeted, nobody walks and the camera does not move. One task swings the arm by two-bone IK along a fan from the right shoulder (0.12 s wind-up, 0.2 s across, 0.25 s back) and sweeps what is held; presses within 1.2 s chain and alternate (right to left, left to right), and looking down past 40° (or aiming at something under 30% of the body's height) it is a chop from overhead with the body bending into it. The fan's height comes from where they look: level is neck height, and with the crosshair on something within 2.6 m it passes through that point's height (the direction is still where they face). While it lasts the held thing runs on along the swing's line (`Transient.swing`, read by figure/hold.ts, so the world, the third-person body and the engine agree): a blade points along it, a thing held by its middle leads the fist. First person shows it through the acting-hand path (`actingHands` reads the same reach hold).
- **The arc.** Each step the held thing's segment (grip to tip for a thing held by a handle and pointed, else the hand to its far side; half its thickness as radius, 4.5 cm for an edge) is swept from where it was to where it is in sub-steps no longer than its thickness, against what was gathered within 4.5 m at the start (not the holder, what they hold or wear, things inside something, pools): a ball round each thing first, then a code-drawn thing's part boxes as posed, a building's solid spans, a low slab for someone lying down. Nearest the grip first; each thing once a swing; only between the end of the wind-up and the end of the sweep, and only at 2.5 m/s or more.
- **What meeting does** (`meet`: from flags, material, mass and the speed of the point that met it; the tool's impulse J = mass × speed, capped at 14 m/s): a hat or glasses drawn on someone are knocked off by anything; an edge (sharp, at least 30 cm, with a flat blade part: a sword, an axe; never a hammer, whose head is a block, whatever its flags) takes off the limb it meets, the head for a hit on the face, hair or an ear, and a vital part is death (death.ts); an edge cuts plants, paper, cloth, food and wax (a piece comes off where it met, else `state.cut`); something soft (the flag, or cloth, foam, paper, leather, rubber, flesh, food) makes someone flinch, annoyed; something hard hurts by J over the victim's mass (0.1 and up knocked out, 0.04 staggered, less "Ow!"); a breakable thing (the flag, glass, ceramic, electronics) breaks under something hard when it cannot get out of the way (a kilo or more, fixed, or hit from above): brittle ones shatter, `becomes.break` swaps the word, else `broken`; a loose thing light enough for the blow (0.35 J/m of at least 1 m/s) is knocked off whatever it is on, along the swing, in the throw's arc with a tumble (a cup off a table, a ball batted, a hat off a head, a thing out of someone's hand); anything else stops the swing, which rebounds: "CLANG!" and sparks for metal on metal or stone, else a clonk or a thud, and a brittle thing held breaks on it. A full open container swung spills (a puddle in front, empty after); a lit thing carries its flame through the arc and the kernel's heat does the rest (a brief pass lights nothing, rule 13).
- **Reactions and memory.** Everyone hit reacts through the reaction table (`reactionSteps`, tag `pain` or `annoyed`, act `strike`), so they remember it with who and what ("the player hit me"), a repeat escalates, and a grudge follows; people near someone hurt react (`bystanders`), and a death is death.ts's (screams, and everyone near remembers who).
- **Scripted blows.** The library's `strike` keeps its own swing and walk-up, and its swing is now swept the same way (`strikeSweep`, on its target only): a hammer knocks out, a soft thing annoys, a cup flies, a vase breaks, an anvil clangs, with no result scripted. What an edge takes off someone in a scripted blow stays the caller's to say with `detach` (the model writes "cuts off his arm"; the sweep cannot know which part the sentence meant), and a second `detach` of a part already off does nothing. The prompt's `strike` line says so.
- **Buttons.** No "Hit X with Y" and no "Swing X round" for what is held: `swingAction` ("Swing sword", kind `tool`) is the `use` button for a weapon whatever is looked at, and the `use` button's default for anything else, after every more particular use (cheese is eaten, a cup poured out, a phone calls: those keep `use`, and are swung the other ways). On a desktop a click with something in hand swings it, and so does H; G stays use. On a phone a tap on one's own hands, or on empty air, swings what is held. Mid-swing the `use` button stays the swing, so presses chain.
- **Tests**: tests/unit/swing.test.ts (a swing with nothing in range; cooldown, chain and chop; a replay to the same digest; a head at neck height, an arm at arm height; a hammer knocks out and never cuts; a soft thing only annoys; a cup batted off a table; a vase broken; an anvil and a wall stop it with a clang; nothing met twice, the holder never; a bucket spills; a scripted strike; and a sweep: every holdable demo word swings with no warning, the hand acting and the thing moving). The animated audit and the first-person arms audit cover the new button as they do every button.
- **Not done**: NPCs do not swing freely by themselves (only `strike`); two-handed swings; a thing knocked away does not break where it lands; a swing does not push the kernel's heat or water onto what it meets; pieces cut off plants are whatever parts the figure has.

A step of its own, off Phase 1's critical path: about 20 days and 12 hours of owner rating (§12). Recommended after the Phase 2 demo, which acts only on set things and merely draws the rest, so the engine has settled first.

- **Rename** the other sockets, helper-made ones included (440 of the 1,140 come from direct builder calls, measured): a helper's once (`hand` → `handR`), a loop's by a per-index list; and the 255 parts on 41 figures whose names hold characters other than letters, digits and `_` (`armR~0`, people-c.ts:515), each such character becoming `_`.
- **Convert** the other 5,751 click lists by §8.2's rules, editing helpers and expressions too: a metre value computed from a figure's dimensions becomes a measure there, else per figure, and a move to the ground goes to `self@base`. They hold 965 fixed-metre moves in 624 things and `operate` names reaching up to 24 movers; moves beyond 50 h, the nine clamped lists and the six failed fits go to the LLM pass, at most 650 entries (about a dollar, estimate).
- **Fill and test** the rest: the kinds batch (863 parts on 609 things) and opening candidates (329 on 113 props), props and their spot check (§2.2), the catalog's lock file and review, bulk fill and ratings, validation subjects from the whole catalog (§4.4), and the catalog-wide contract, re-theme, IK and toaster-matrix tests (§9).
- **Delete v1**: `StepSchema`, its parser, `anchorFor` and `FigAnchor.sock`, `FigAct`'s v1 `setup` and `click` (`v2` takes their place), the operate matcher and `findPart`'s case and prefix rungs, with their tests (tests/unit/acts.test.ts:113); the `A` helpers emit v2 (§3.6).

## 9. Testing and CI

- **Contract test** (`scripts/check-contract.ts`, also a vitest suite) builds the MVP set and its eight structures (appendix A), diffs the figures' anchors against `anchors.lock.json`, checks class contracts and clip coverage per rig, then binds and simulates every program with postconditions on the stock figure and five variants (re-proportioned, mirrored, renamed, scale 0.25, scale 3): about 2 s (estimate). It is the roadmap's re-proportion test; the **re-theme test** runs it on every model the theme workshop emits for a set word, and the **class-contract test** on every generated model. Scale-out widens it to the catalog (about 14 s).
- **Smoke test:** check-catalog (scripts/check-catalog.ts:36-135) builds a chunk's figures and runs each v1 click list headless. CI runs every chunk, with `ANCHORS_STRICT` only for the set, and fails on a crash, a check-catalog error or a coded warning outside a baseline reviewed in 1b (the nine clamped lists, §8.3, and the penguin costume's `anim flap` on a biped; never an attach to an author-named socket, §1.2), which scale-out works down. From 1c the set's v2 clicks are the contract test's.
- **Tops** (§1.3): on the bunk bed, whose top bunk absorbs the `top` socket (objects-02.ts:1153), a point field's `@top`, an attach with `where: "bunk_bed_1@top"` and one with no `where` reach the top bunk, and `bunk_bed_1.topL2` (:1154) the bottom one; the blacksmith's `@top` is his derived top, not the anvil's `topR2` (people-a.ts:843). A ball dropped on a chair rests on the seat (0.50 m, not the 0.92 m render height) where it fell, with no snap, as an occupant of its top.
- **Streamed commands** (§3.10, §6.4): `attach` with `where: "toaster_1@slot"` and one slice already in takes the free slot; `operate biplane_1.spinner` starts the propeller and `operate dump_truck_1.bed` tips the bed; `operate stool_1.seat` spins the stool's seat part, and a move to `tree_1.top` goes to the derived top (§3.2); `pose dog_1%tail` wags the tail; a misspelt anchor name is repaired inline when exactly one anchor the field can take fits, never into a part name, else dropped with an `error` event; a `use … as` name and a spawned ref inside an `if` both map, and a `call` before 1e is dropped with an `error` event; a 35-character detached-piece id (`declaration_of_independence_1_quill`) binds as a role.
- **Toaster tests:** the three-click fixture with the real task timings (example 1): toast at about 2.8 s, burnt toast on the second click, not the first; the toaster with 0, 1 (in either slot) and 2 slices; the toaster matrix: every MVP word goes into the stock and the re-themed toaster, checked against stored outcomes.
- **Occupancy and sub-scripts (§3.8):** 0 to 4 people told to sit on the sofa in the same tick; a `sit` preempted by a `walk` mid-approach, or mid-hop two `if`s deep, releases its seat in the same tick, as does a `use` whose target is removed; nested `call` depth 5 fails with `BUDGET_DEPTH`; `float_up` takes its 1.2 s to rise, flapping from the same tick on the fairy and the angel, and bobs at most 0.1 h.
- **Openings and units:** the opening fixtures (§1.3); a paper sheet, a phone and a cheese slice go into a slot turned to fit; a watermelon slice is refused, also by a slot bound with `pick`, and a person's `use` of a watermelon's top is never refused for size (§3.4).
- **IK contact harness:** clap, salute, facepalm and tip-hat on the set's 12 bipeds; any drop from §7.4's counts fails. Standing where §7.4 puts them, the man, the boy, the baby and the man at 3× pick a tennis ball and a football up from the floor with no `UNREACHABLE`, a dog, a cat and a horse eat from it, and the boy and the baby bite a watermelon's top there; the man bites it on a 0.76 m test surface, and on the floor goes down on all fours to it; the man, the woman, the boy and the baby kneel to bite a point 1 cm off the floor with no body part below the ground.
- **Gait and wheels:** foot slip < 5% for every legged rig at walk and run, at scale 0.25, 1 and 3; a car driven 10 m turns its wheels 10 / r radians within 1%; the french doors' doorL and doorR (objects-04.ts:2993-2994) both open on one click of their converted act.
- **Throw and catch:** a bottle a person catches doesn't break; one thrown at a wall does.
- **Determinism:** a command log run twice, or with entities inserted in reverse order, gives the same digest; two simulated clients with different looks, cameras and traffic replay one log to the same digest; the fire-spread scene gives a fixed digest, with its house's plank walls pinned (a typed house picks its walls by seed, structure/index.ts:221); the rain-dance scene makes nothing hop out (undirected exposure, §2.4).
- **Command fuzz:** `scripts/fuzz.ts` runs 1,000 commands (the mock provider's scripts, src/server/llm/mock-scripts.ts, and recorded LLM ones) against random worlds; crashes fail, warnings are counted, and viewer complaints become fixtures (1g).
- **Ladder and cache tests:** key projection, Wilson thresholds, trial-model promotion and the owner veto, contract rejection, a world saved under an old contract (409, nothing saved), the rows a bump deletes and the builtins it re-inserts, the router, and the embedding rung skipped on API failure.
- **CI:** `.github/workflows/ci.yml` runs typecheck, vitest, check-catalog, the contract test and a 200-command fuzz on every push, and the full fuzz nightly; `npm test` gains check-catalog and the fast contract subset.

## 10. The sixteen worked examples

Programs appear exactly as the LLM or a verb author writes them; numbers are bound values for the named things.

**1. Toaster.** Two shared verbs from 1d, `insert` (rung 0) and `toast` (the converted click 1, made generic); the reset click (fresh bread, objects-10.ts:245) stays the toaster's own `thing` program.

```json
{"v":2,"class":"shared","verb":"insert","roles":{"self":{"anchors":["slot"]},"item":{}},"steps":[
 {"op":"if","cond":{"free":"self@slot"},"then":[
  {"op":"if","cond":{"fits":"item","into":"self@slot","unit":true},
   "then":[{"op":"attach","id":"item","to":"self","where":"self@slot","unit":true}],
   "else":[{"op":"if","cond":{"cmp":[{"v":1,"u":"h","of":"item"},"<=",{"v":3,"u":"h","of":"self"}]},
     "then":[{"op":"move","id":"item","to":{"anchor":"self@top"},"style":"hop"},{"op":"anim","id":"item","name":"bounce"},
             {"op":"move","id":"item","to":{"rel":"front","of":"self","dist":"touch"},"style":"hop"}]},
    {"op":"say","id":"self","text":"Won't fit!"}]}],
  "else":[{"op":"say","id":"self","text":"Full!"}]}]}
{"v":2,"class":"shared","verb":"toast","roles":{"self":{"anchors":["slot","slider"]}},"steps":[
 {"op":"operate","id":"self","part":"self@slider","to":1},{"op":"say","id":"self","text":"Tick tick tick...","dur":2.5},{"op":"wait","dur":3},
 {"op":"operate","id":"self","part":"self@slider","to":0},
 {"op":"par","do":[{"op":"anim","id":"self@slot","name":"hop"},{"op":"say","id":"self","text":"Ding!","dur":1.5}]}]}
```

`item` needs nothing: a `holdable` need would fail the bind on a thing nobody holds (a sofa) instead of saying "Won't fit!". `self@slot` is a place field in `attach` (the first free slot the item fits), a test field in `free` and `fits`, and an occupant field in the final `anim` (both slices hop); `self@slider`, a point field, has one match.

The toaster's props emit heat at 250 °C into its slots while its slider is on. The real task timings set the heat window: `operate` lasts 0.5 s (tasks.ts:867-878), and `say` holds the script for at most 0.8 s whatever its `dur` (tasks.ts:880-895), so the lever goes up at 4.3 s. Contents take contact heat at 1/s, reach 120 °C after about 0.5 s, cool at 1/s once the lever is up (below 120 °C 0.8 s later), and brown only in contact heat (kernel prototype, measured):

- **Slice of bread** (principal box 0.122 × 0.115 × 0.014) fits and becomes `toast` at about 2.8 s, with brown 0.80 when the lever goes up. A second click finishes it: `burnt toast` about 1.5 s into the second heating, as the hand-made act does today (objects-10.ts:240-247).
- **Cheese:** the wedge (0.12 thick) doesn't fit, so its unit `cheese#slice` (0.012) goes in, turned to fit, and melts at about 2.0 s; `call melt(self)` sags it and drips.
- **Paper:** the ream doesn't fit, so one `paper#sheet` (0.006 thick) goes in, ignites at about 2.3 s and becomes ash about 3 s later.
- **Smart phone:** 0.07 thick with its stand, so its unit `smart phone#phone` (0.011) goes in and, at 120 °C after about 0.5 s, sparks, breaks and goes dark.
- **Watermelon:** neither the whole nor its slice (0.037 thick against a 0.032 opening) fits. It is under three toaster heights tall, so it hops onto the toaster, bounces off, and the toaster says "Won't fit!".

**Re-themed toaster** (wider 0.30 × 0.052 slots, lever on the other side, every part renamed): both programs and the heat emitter bind by type, and the lever travels 0.5 of the body height either way. The watermelon slice now fits; heating it is a directed delivery that no row matches (food but not toastable, and 250 °C is below its ignite point), so it goes `inert` once and hops out: the outcome changed because the shape did, not because anything broke.

**2. Sit** on a chair, bench, stool, sofa, rock or horse.

```json
{"v":2,"class":"shared","verb":"sit","roles":{"self":{"anchors":["hip","foot"]},"target":{"anchors":["seat"]}},"steps":[
 {"op":"use","id":"self","at":"target@seat","as":"s","do":[
   {"op":"if","cond":{"cmp":[{"y":"s"},">",{"v":1.2,"u":"leg","of":"self"}]},
    "then":[{"op":"if","cond":{"has":"self","kind":"wing"},
      "then":[{"op":"move","id":"self","to":{"anchor":"s"},"style":"fly"}],
      "else":[{"op":"move","id":"self","to":{"anchor":"s"},"style":"hop"}]}]},
   {"op":"attach","id":"self","to":"target","where":"s"}],
  "else":[{"op":"say","id":"self","text":"No room."}]}]}
```

`use` reserves one seat and names it `s`, so the move and the attach go to that seat. Seat heights (measured): chair 0.50, stool 0.48 (swivel), sofa three seats at 0.50, bench 0.455 with three slots (1.6 m across), rock 0.58 (its top, at 1.0 of its height), horse back 1.314 (0.73 of its 1.8 m). The man (leg 0.648) sits on the chair with his feet planted (§7.3) and hops onto the horse, whose back is above 1.2 × his leg (0.78 m); the fairy (leg 0.075) flies up to every seat. On a **mount** (a `rideable`, `alive` quad, §1.4), sitting is the first step of `ride`, which then makes the rider follow the mount's moves.

**3. Eat any food, drink from any cup.**

```json
{"v":2,"class":"shared","verb":"eat","roles":{"self":{"rig":["quad"],"anchors":["mouth"]},"item":{"flags":["edible"]}},"steps":[
 {"op":"use","id":"self","at":"item@base","as":"b","do":[
  {"op":"reach","id":"self","limb":"mouth","to":"b","lean":true,"hold":0.4},
  {"op":"if","cond":{"has":"item","flag":"holdable"},
   "then":[{"op":"attach","id":"item","to":"self","where":"self@mouth"},{"op":"remove","id":"item","how":"pop"}],
   "else":[{"op":"say","id":"self","text":"Munch!","dur":1},{"op":"set","id":"item","state":{"bitten":true}}]},
  {"op":"reach","id":"self","limb":"mouth","back":true}]}]}
{"v":2,"class":"shared","verb":"eat","roles":{"self":{"anchors":["hand:l","hand:r","chest","mouth"]},"item":{"flags":["edible"]}},"steps":[
 {"op":"if","cond":{"liftable":"item","by":"self"},
  "then":[{"op":"call","verb":"pick_up","roles":{"self":"self","item":"item"}},
   {"op":"if","cond":{"held":"item","by":"self"},"then":[
    {"op":"if","cond":{"cmp":[{"v":1,"u":"w","of":"item"},">",{"v":1,"u":"w","of":"self@chest"}]},
     "then":[{"op":"par","do":[{"op":"reach","id":"self","limb":"hands","to":"self@mouth","off":[0,{"v":-0.3,"u":"h","of":"item"},{"v":0.5,"u":"d","of":"item"}],"dur":0.5},
       {"op":"attach","id":"item","to":"self","where":"self@mouth","delay":0.3}]},
      {"op":"say","id":"self","text":"Nom!","dur":1},{"op":"set","id":"item","state":{"bitten":true}},
      {"op":"attach","id":"item","to":"self","where":"self@chest"},{"op":"reach","id":"self","limb":"hands","to":"item"}],
     "else":[{"op":"reach","id":"self","limb":"handR","to":"self@mouth","bring":"item","hold":0.6},
      {"op":"say","id":"self","text":"Nom nom!","dur":1.2},{"op":"remove","id":"item","how":"pop"},
      {"op":"reach","id":"self","limb":"handR","back":true}]}]}],
  "else":[{"op":"use","id":"self","at":"item@top","as":"t","do":[
   {"op":"reach","id":"self","limb":"mouth","to":"t","lean":true,"hold":0.5},{"op":"say","id":"self","text":"Nom!","dur":1},
   {"op":"set","id":"item","state":{"bitten":true}},{"op":"reach","id":"self","limb":"mouth","back":true}]}]}]}
{"v":2,"class":"shared","verb":"drink","roles":{"self":{"anchors":["hand:l","hand:r","chest","mouth"]},"item":{"flags":["drinkable","holdable"],"anchors":["mouth"]}},"steps":[
 {"op":"call","verb":"pick_up","roles":{"self":"self","item":"item"}},
 {"op":"reach","id":"self","limb":"handR","to":"self@mouth","bring":"item@mouth","hold":0.3},
 {"op":"pose","id":"self","part":"self@hand:r","rot":[-60,0,0],"dur":0.5},{"op":"say","id":"self","text":"Ahh!","dur":1},
 {"op":"pose","id":"self","part":"self@hand:r","rot":[0,0,0],"dur":0.4},{"op":"reach","id":"self","limb":"handR","back":true}]}
```

Rung 0 tries the quadruped program first (§3.6), so a dog bows to eat from the ground and a person brings food to the mouth. The person's needs list both hands and the chest because `pick_up` needs them (§4.4), and `bring` moves a thing held at the chest into the right hand (§3.5). A food light enough to lift (§2.2) is picked up: one that fits a hand goes to the mouth and is eaten; one wider than the chest, such as a watermelon, is lifted in both arms to the face for a bite and carried on at the chest, bitten. One too heavy for them, a watermelon for the baby or a 1.6× one for the man, stays where it is and they bend to bite its top (§7.4): crouching for a top at table height or 0.42 m up, down on all fours for one lower. Pick-up on its own, on a thing too heavy, gets hold of it, strains ("Oof! Too heavy.") and lets go. `bring` puts the cup's rim (`mouth`, derived at (0, 0.1, 0)), not the hand, on the lips; its grip is the handle torus at (0.057, 0.05, 0) (measured), or the side of a cup without one.

**4. Open and work things.** One program covers doors, lids, drawers, gates, laptops, car doors, mailboxes and house doors:

```json
{"v":2,"class":"shared","verb":"open","roles":{"self":{"anchors":["hand:r"]},"target":{"anchors":["grip"],"flags":["openable"]}},"steps":[
 {"op":"pick","as":"g","from":"target@grip","by":"primary","to":"self"},
 {"op":"use","id":"self","at":"g","do":[{"op":"reach","id":"self","limb":"handR","to":"g"},
  {"op":"par","do":[{"op":"operate","id":"target","part":"g","to":1,"dur":0.6,"screens":true},{"op":"reach","id":"self","limb":"handR","to":"g","follow":true,"dur":0.6}]},
  {"op":"reach","id":"self","limb":"handR","back":true}]}]}
```

`pick … by: 'primary'` takes the door before the lid, the lid before a drawer, and so on (§3.5), so "open the car" opens a door, not the bonnet; "open the freezer" passes the hint `fridge_1.slider`, which wins. `operate` on a grip works its mover over its full range (`to: 1`); `close` is the same program with `to: 0`. With `screens: true` the laptop's screen, a part under its lid (objects-05.ts:4578), lights as the lid opens (§1.3). The fridge door swings −110° about y (objects-08.ts:851) and the freezer slides 0.42 m (:859), measured. `use` approaches from the side the free edge swings away from, so the car door never passes through the person. `press`, `toggle`, `pull` and `turn` share the shape (`to` 1-then-0, a toggle, 1, 1) for the light switch (rocker 16°), the pry-bar lever (11°), the door knob (latch 0.015 m) and the mechanical button, which has no mover today: its kind gets a derived slider with travel 0.4 × the cap's height (16 mm on a 4 cm cap; today's default would be 0.3 m, engine/index.ts:291).

**5. Kick scooter.**

```json
{"v":2,"class":"shared","verb":"roll","roles":{"self":{"anchors":["wheel"]}},"steps":[
 {"op":"roll","id":"self","by":{"v":1.5,"u":"d","of":"self"}},{"op":"say","id":"self","text":"Whirr!","dur":1},
 {"op":"roll","id":"self","by":{"v":-1.5,"u":"d","of":"self"}}]}
```

The 0.82 m scooter rolls 1.23 m, and with wheel radius 0.07 (objects-05.ts:4103, half the wheel's vertical extent) its wheels turn 1,007° out and −1,007° back. At scale 2 it rolls 2.46 m with the same 1,007°. A theme with 0.18 m wheels makes the scooter 0.86 m long, so it rolls 1.29 m and the wheels turn 821° (measured). Because every move turns wheels (§7.5), "push the scooter to the house" turns them too. A rider uses `ride`: `use scooter@stand`, attach, then three times push one foot down and back by 0.5 leg and `roll` the scooter 0.8 leg.

**6. Fairy and angel: one "float up".**

```json
{"v":2,"class":"shared","verb":"float_up","roles":{"self":{"rig":["biped"]}},"steps":[
 {"op":"par","do":[{"op":"move","id":"self","by":[0,{"v":0.4,"u":"h","of":"self"},0],"style":"fly","dur":1.2},
  {"op":"if","cond":{"has":"self","kind":"wing"},"then":[{"op":"anim","id":"self","name":"flap","times":3}],"else":[{"op":"anim","id":"self","name":"arms_up"}]},
  {"op":"effect","name":"sparkle","id":"self","dur":1.6}]},
 {"op":"wait","dur":1.2},{"op":"move","id":"self","by":[0,{"v":-0.4,"u":"h","of":"self"},0],"style":"fly","dur":1.2}]}
```

`self` needs `rig: ['biped']`: `arms_up` plays the biped's `cheer` clip (anim.ts:848), which no other rig has. It works because the vertical move takes its 1.2 s (§3.5), the `if` runs beside the move as a sub-script (§3.8), and `flap` exists for every figure with `wing` parts (§7.3). The fairy (crown 0.221 m) rises 0.088 m and the angel (crown 1.754 m) 0.70 m. Her fly bob is 0.08 × h, 1.8 cm, not the fixed 0.2 m (tasks.ts:277), and the relative airborne test (0.25 × h) switches her hover clip on at 5.5 cm; today's fixed 0.35 m (view.ts:207) never triggers for her.

**7. Pool table: the cue ball goes to the nearest pocket.** A `thing` program, since it names the cue ball, a part with no anchor, in point fields (its box centre and size, §3.2):

```json
{"v":2,"class":"thing","verb":"pot","roles":{"self":{"anchors":["pocket"]}},"steps":[
 {"op":"pick","as":"p","from":"self@pocket","by":"nearest","to":"self.cueball"},
 {"op":"par","do":[{"op":"pose","id":"self","part":"self.cueball","move":{"to":"p"},"roll":true,"dur":0.8},{"op":"say","id":"self","text":"Clack!","dur":1}]},
 {"op":"pose","id":"self","part":"self.cueball","move":{"to":"p","off":[0,{"v":-1,"u":"h","of":"self.cueball"},0]},"dur":0.2},
 {"op":"say","id":"self","text":"...plop!","dur":1},{"op":"wait","dur":1},
 {"op":"pose","id":"self","part":"self.cueball","move":[0,0,0],"rot":[0,0,0],"dur":0.01}]}
```

The six pockets (parts `cyl7`-`cyl9` and `cyl17`-`cyl19`, tagged `opening` by the LLM batch) sit at x ∈ {−1.3, 0, 1.3}, z = ±0.68 (objects-07.ts:3823), and the cue ball at (0.65, 0.84, 0) (:3830), so four pockets tie at 0.94 m. The tie-break (lowest x, then z, §3.5) picks the side pocket at (0, −0.68), which lies ahead of the cue: it points along −x, from its butt at x 1.9 to its tip at 0.72 (:3831). The roll is 33.0 rad (1,891°) at r = 0.0285.

**8. Contact gestures.**

```json
{"op":"reach","id":"self","limb":"hands","to":"self@chest","off":[0,0,{"v":0.35,"u":"reach","of":"self"}],"times":3,"dur":0.25}
{"op":"reach","id":"self","limb":"handR","to":"self.brow","alt":["self.templeR"],"lean":true,"hold":1}
{"op":"reach","id":"self","limb":"handR","to":"self.face","lean":true,"hold":1}
{"op":"reach","id":"self","limb":"handR","to":"self%hat.grip","lean":true}
{"op":"par","do":[{"op":"pose","id":"self","part":"self%hat","move":[0,{"v":0.3,"u":"s","of":"self%hat"},0],"rot":[-18,0,0]},{"op":"reach","id":"self","limb":"handR","to":"self%hat.grip","follow":true}]}
{"op":"reach","id":"self","limb":"handR","to":"other@hand:r","meet":true,"times":3,"dur":0.3}
```

These are the cores of clap, salute, facepalm, tip hat (two steps) and handshake; every reference is a type, a kind or a canonical name, so they are `shared`. Their `self` needs `rig: ['biped']`, which guarantees the chest, hands, brow, temples and face (§3.3); tip hat also needs kind `hat` (its grip is the brim front, §1.3), and handshake's `other` needs `hand:r`. `self%hat` finds the hat whatever it is called and however many parts it has (§3.2). Hits and fallbacks are in §7.4. Wave stays a clip, because its arm angles don't depend on size.

**9. Throw anything at anything, and catch.**

```json
{"v":2,"class":"shared","verb":"throw","roles":{"self":{"anchors":["hand:l","hand:r","chest","head"]},"item":{"flags":["holdable"]},"target":{}},"steps":[
 {"op":"if","cond":{"not":{"held":"item","by":"self"}},"then":[{"op":"call","verb":"pick_up","roles":{"self":"self","item":"item"}}]},
 {"op":"reach","id":"self","limb":"handR","to":"self@head","off":[0,0,{"v":-0.4,"u":"reach","of":"self"}],"dur":0.3},
 {"op":"par","do":[
  {"op":"if","cond":{"all":[{"has":"target","anchor":"hand:l"},{"has":"target","anchor":"hand:r"},{"has":"target","anchor":"chest"}]},
   "then":[{"op":"call","verb":"catch","roles":{"self":"target","item":"item","from":"self"}}]},
  {"op":"reach","id":"self","limb":"handR","back":true,"dur":0.15},
  {"op":"move","id":"item","to":{"anchor":"target@chest","alt":["target@top"]},"style":"arc","speed":"run"}]}]}
{"v":2,"class":"shared","verb":"catch","roles":{"self":{"anchors":["hand:l","hand:r","chest"]},"item":{},"from":{}},"steps":[
 {"op":"set","id":"self","face":"from"},
 {"op":"use","id":"self","at":"self@hand:r","for":"item","do":[
  {"op":"reach","id":"self","limb":"hands","to":"self@chest","off":[0,0,{"v":0.3,"u":"reach","of":"self"}],"dur":0.3},
  {"op":"wait","until":{"held":"item","by":"self"},"dur":3},
  {"op":"if","cond":{"held":"item","by":"self"},"then":[{"op":"say","id":"self","text":"Got it!","dur":1}],"else":[{"op":"anim","id":"self","name":"shrug"}]},
  {"op":"reach","id":"self","limb":"hands","back":true}]}]}
```

The catcher starts in the same tick as the throw, faces the thrower (`from`) and has its hands up before the item arrives; its own hand is the place, so `use` skips approach and align (§3.5). `target@chest` and its `alt` resolve when the move starts (§3.7), so a wall, which has no chest, is hit at its top. An item arriving at a hand reserved for it (`use … for`) is `caught` if it is no bigger a size class than the catcher (§2.4); otherwise it emits `impact` with its speed and mass: glass breaks above 2 m/s, a rubber ball bounces, a person or animal gets a percept and maybe `dmg`.

**10. Fire spreads, water puts it out.** The kernel does it, no program. "The house catches fire" sets `on_fire` on a structure whose plank walls give it wood props (§1.9), making it a 600 °C source (§2.3): paper beside it ignites in about 3 s, wood later, stone never, with no cap on how many burn at once (decision 6). "Put it out" plays `rain` or `water_spray`, which put the fire out within 0.5 s of reaching it (§2.4), with steam; nothing ignites while wet ≥ 0.3. On the uncapped prototype, in a dense, all-flammable scene, 16 of 109 things burned in 90 s, at most 15 at once, and rain put a fire out in one tick (measured); 1d re-measures with the spatial hash and the 0.5 s rule, and adds a scale test: 200 flammable things alight at once stay within the kernel's budget per step and draw in one particle draw call.

**11. Magnet pulls metal.** The magnet's props are `flags: ['magnet']` and `emits: [{event: 'magnet', at: '@base', radius: {v: 10, u: 'h'}}]`, which is 1.16 m for the 0.116 m catalog magnet. Things flagged `magnetic` inside that radius with mass (density × part volumes × fill, §2.1) at most 20 × the magnet's slide toward its base anchor (§2.4), about 2.2 m/s from 1.16 m and faster as they close in, attach, and stack, at most 8; a heavier one, like a car, pulls a free magnet to itself; wood ignores it. Measured on the prototype with the old box-volume masses: 4 of 7 metal things in range moved; 1d re-measures with part volumes.

**12. Pick up, hold, carry.**

```json
{"v":2,"class":"shared","verb":"pick_up","roles":{"self":{"anchors":["hand:l","hand:r","chest"]},"item":{"flags":["holdable"]}},"steps":[
 {"op":"if","cond":{"liftable":"item","by":"self"},
  "then":[{"op":"use","id":"self","at":"item@grip","as":"g","do":[
   {"op":"if","cond":{"cmp":[{"v":1,"u":"w","of":"item"},">",{"v":1,"u":"w","of":"self@chest"}]},
    "then":[{"op":"reach","id":"self","limb":"hands","to":"g","lean":true},
     {"op":"attach","id":"item","to":"self","where":"self@chest"},
     {"op":"reach","id":"self","limb":"hands","back":true,"dur":0.3},{"op":"reach","id":"self","limb":"hands","to":"g","dur":0.3}],
    "else":[{"op":"reach","id":"self","limb":"handR","to":"g","lean":true},
     {"op":"attach","id":"item","to":"self","where":"self@hand:r"},{"op":"reach","id":"self","limb":"handR","back":true}]}]}],
  "else":[{"op":"reach","id":"self","limb":"hands","to":"item","lean":true,"hold":0.8},
   {"op":"say","id":"self","text":"Oof! Too heavy.","dur":1.2},{"op":"reach","id":"self","limb":"hands","back":true}]}]}
```

A thing wider than the carrier's chest is taken with both hands, a palm on each side of the part held (its handle's, else its whole box, as it faces the carrier, §3.5), and attached at the chest, against which it rests by its own depth that way (§1.3): the carrier straightens up with it and the hands settle on it; `carry` keeps the palms on it with a `follow` reach while walking. Anything else goes in the right hand. From the floor the reach crouches and stoops, after walking to where that pose reaches (§7.4). A held thing follows its hand or chest through the walk clip because anchors resolve through the engine's `poseOf`.

**13. Walk and run at any size without foot slide.**

| Walker | Leg | Walk | Run | Switch above |
|---|---|---|---|---|
| man | 0.648 m | 1.4 m/s | 4.0 m/s | 1.78 m/s |
| man at 0.25× | 0.162 | 0.70 | 2.0 | 0.89 |
| man at 3× | 1.944 | 2.42 | 6.93 | 3.09 |
| fairy | 0.075 | 0.60 (pure Froude 0.48) | 1.36 | 0.61 |

The fairy's walk is decision 4(b)'s 0.6 m/s floor; her stride on today's clip is about 5.5 cm a cycle (the man's sampled 0.47 m, scaled by leg length; evolve's measurement), so walking or running she would pass the 4 Hz cap, and she flutters instead. A spider walks with a wave gait by leg kind and side; a snake's L is half its body length.

**14. A ritual dance the LLM writes once.** The first "do a rain dance" finds no `rain_dance` verb; the nearest embedding, `dance`, is below cosine 0.92, and Jev says it is not a rain dance (p < 0.7). So the LLM writes this, in about 3 s (estimate):

```json
{"v":2,"class":"shared","verb":"rain_dance","roles":{"self":{"rig":["biped"],"anchors":["hand:l","hand:r","foot:l","foot:r"]}},"steps":[
 {"op":"par","do":[{"op":"anim","id":"self","name":"arms_up"},{"op":"say","id":"self","text":"Oh clouds, hear me!","dur":2}]},
 {"op":"move","id":"self","by":[{"v":0.5,"u":"leg","of":"self"},0,0],"style":"hop"},{"op":"anim","id":"self","name":"stomp"},
 {"op":"move","id":"self","by":[{"v":-1,"u":"leg","of":"self"},0,0],"style":"hop"},{"op":"anim","id":"self","name":"stomp"},
 {"op":"reach","id":"self","limb":"hands","to":"self@head","off":[0,{"v":0.4,"u":"reach","of":"self"},0],"times":2,"dur":0.4},
 {"op":"anim","id":"self","name":"spin"},{"op":"effect","name":"rain","at":{"rel":"near","of":"self"},"dur":6},
 {"op":"say","id":"self","text":"It worked!"}]}
```

It is validated on the requester, four bipeds and three fuzz variants. It reads no size, so its one key covers every biped; from then on it starts at rung 1. Its rain is undirected exposure (§2.4), so nothing hops out. A dog asked to rain-dance has another key and gets its own program once.

**15. An unknown word.** "A segway appears": no rung resolves "segway" (measured), so the placeholder card appears at once (vocab.ts:141-150) and a model job starts. The LLM returns about 8 parts in units of h (a platform of kind `stand`, two `wheel`s 0.33 h across, a post, a bar, two `handle` grips) with `rig: 'prop'`, `props {mat: 'metal', flags: ['rideable', 'electric', 'conductive'], size: 'medium'}` and one `thing` click program (lean forward and roll). It passes the vehicle contract (its stand), connectivity and the height check (1.2 m, within ±40% of its stated size), derives 2 wheels, the stand, 2 grips, base and top, validates `ride`, `roll`, `push` and its click, and is stored as `trial`; the requester's card morphs into it about 3 to 6 s after the command (estimate). "hoverboard" maps to "hoverboard (real)" (vocab.ts:130-139), or to "hoverboard (sci-fi)" when a Jev sense question finds the command means floating; "hover board" gets an alias. "e-scooter" fuzzy-matches "scooter", and only Jev's yes to "is an e-scooter a scooter?" skips the model job. "a hippogriff", not a catalog word (measured), gets a quad-rig model: the quadruped kit plus wings.

**16. NPC reactions.** LocalMind's wiring table:

| Percept | Who | Intent |
|---|---|---|
| something burning within 6 m | alive, bravery < 0.7 | flee: run away from it, say "Fire!" |
| something burning within 6 m | bravery ≥ 0.7, a water offer within 10 m | do the offered `extinguish` |
| a thrown, `throwable` thing in flight | quad rig and playful ≥ 0.6 | `fetch`: run to the landing point, attach at the mouth anchor, bring it back, drop it, wag |
| impact on self | alive | say "Ow!" and face the source |
| noise or scare | alive | look at the source |
| `used`: a verb ran on this thing (a button pressed) | a thing with a row of its own (Phase 2's in-game buttons) | `call` the wired verb on the wired target (open the gate) |

Any playful quadruped fetches any throw, and the soul API's `plan()` can later override the reflex.

## 11. Risks, open questions, out of scope

**Risks.**

- **Phone cost** of the kernel, minds and offers, measured on desktop only; the 1b phone check and its fallbacks (§7.7) are the mitigation.
- **Re-authored clips change the feel** of every biped walk; the owner rates side-by-side strips in the viewer before they ship.
- **Derived anchors can be wrong** (false seats, the upright skateboard, car discs, merged sockets). On the set, the lock-file diff review, the overrides file and fixture tests catch them.
- **Outside the set**, 5,751 click lists stay on v1, where the smoke test catches crashes and new warnings but not changed looks, and unreviewed anchors can be wrong or missing; each loud failure is logged for scale-out.
- **The set may miss a shape the catalog has.** Appendix A's coverage table is the checklist, and scale-out runs the catalog-wide tests before v1 goes.
- **The LLM batch decides openings and leftover kinds.** A wrong yes on a candidate opening makes a slot where there is none; the reviewed overrides file and the opening fixtures are the guard.
- **Valid but dull LLM programs.** Ratings, the owner veto and A/B (§4.5) catch them only as fast as votes come in.
- **Cache keys too coarse:** two things share a key but need different motion. Validation on four same-key subjects catches most; a key with a failing subject is split by the failing anchor's side or axis class.
- **Sub-scripts touch the scheduler**, the heart of every animation; the sub-script and contract tests (§9) come before anything lands on top.

**Open questions.** Is a hosted embedding call acceptable inside a command's latency budget (decision 5)? How much of the soul API's plan format should `Intent` anticipate (its shape is deliberately small)? Should per-part materials ship in 1b, or only for the ~200 things where they matter (phones, lamps, cars)? Should generation cover birds, bugs, fish and snakes in Phase 2 (§4.6)?

**Out of scope for Phase 1, and not blocked:** server authority, layers and construction, scale levels, Jev console buttons, D&D combat, a narrator, and the creator lab and marketplace. Their hooks: the fixed step, command log and digest; kinds, units and anchors; measures; offers with a class and score; `cause` on every event; `dmg` rows and `cut`; `many` roles; the wiring table; `FallTask`'s starting velocity and gravity scale (tasks.ts:312), so push and levitate are steps; and contract-versioned, validated models and programs.

## 12. Effort estimate

| Step | Work | Dev-days |
|---|---|---|
| 1b | kinds, tagger and the LLM batch on the set; anchors, body plans, re-hosting and merging, the set's lock file and socket rename, v1's socket bridge, contracts; structure anchors; props and the set's spot check; measures, binder, cardinality and classes; sub-scripts and occupancy; IK with crouch, stoop and bow (absorbed); wheels, gaits, stride sampling, flap and hover clips, joint map; clip state and seated pose; units and `Entity.rot`; footprints; the unit rung; kind groups; offers with stub verbs; typed commands in v2 (ops, prompt, world line, validator, mock); fixed step, seeding, command log and digest headless; coded warnings; audit bugs; contract and smoke tests; CI; phone check | 40 (was 46) |
| 1c | the codemod and the LLM-assisted pass on the set's 158 click lists; `Engine.act` dispatch; client fixed step; look render-only; local entities | 11 (was 18) |
| 1d | the 41 shared verbs of §8.4 across the set's body types; coupled screens; kernel, materials and reaction table; structures in the kernel; uniforms, GPU particles and instancing (§7.7); reaction budgets; phone profiling | 23 (was 26) |
| 1e | ladder and router; embeddings; Jev client; program and model jobs and prompts; model delivery; server validation harness and overlay; tables, votes and veto; cost counting; `call` in prompt and validator; stream changes | 23 |
| 1f | bulk fill jobs for the set; Wilson and A/B; viewer wiring; the pairing harness; plus about 1.5 h of owner rating (1,100 ratings at 5 s) | 6 (was 8) |
| 1g | MindSystem, LocalMind and its wiring table, RemoteMind through the server; per-command budgets; fuzz; two-client replay; complaints to tests | 16 |
| **Phase 1** | | **119** (was 137) |
| scale-out (§8.5) | catalog-wide work moved out of 1b (6 days), 1c (7), 1d (3) and 1f (2): rename, codemod and LLM pass, kinds, props and lock review, bulk fill, catalog tests, deleting v1; 2 more for a second pass; plus about 12 h of owner rating | about 20 |

## 13. Decisions for the owner

1. **The MVP set.** (a) Phase 1 covers the 89 things of appendix A; the other 3,646 keep today's clicks on v1 and get best-effort anchors and props until scale-out (§8.5); (b) as (a), but worlds spawn only the 89 until scale-out; (c) convert the whole catalog in Phase 1, the old plan. *Recommendation: (a)*: every step ends with something playable, Phase 1 is 18 days shorter (119 against 137), and nothing in today's worlds disappears; (b) hides 3,646 things to avoid errors that are already loud and logged.
2. **Temperature scale.** (a) °C thresholds (paper 230, wood 300); (b) a unitless 0-to-1 heat level. *Recommendation: (a)*: authors and the LLM already know paper burns before wood, and the kernel is identical either way.
3. **When a generated model goes live.** (a) at once, for everyone, as `trial`; (b) for the requester only, until your thumbs-up or enough device votes in the viewer promote it (§4.6); (c) only after your approval. *Recommendation: (b)*: the requester sees it in seconds, others after a vote, keeping the vocabulary clean.
4. **Speed of tiny things.** (a) pure Froude scaling (a fairy walks 0.48 m/s); (b) Froude with a 0.6 m/s floor, cadence capped at 4 Hz, and a hop or flutter style above that. *Recommendation: (b)*: pure physics feels sluggish when waiting for a fairy.
5. **Embeddings.** (a) hosted `text-embedding-3-small` at 256 dims (a network call, about $0 at this volume); (b) local MiniLM at 384 dims (no network, about 90 MB of server memory). *Recommendation: (b)* if the server has the memory: it removes a failure mode from the command path.
6. **Fire spread.** *Decided by the owner:* on everywhere with no cap on how many things burn, like Minecraft; it scales instead (§2.4: spatial hash, deferred work, fires burn out on their own, GPU particles), with a per-world switch that turns spread off.
7. **Can heat change a word?** (a) yes, through `becomes` (bread → toast, paper → ash); (b) looks only, and the word stays. *Recommendation: (a)*, with looks for in-between states; today's toaster act already turns bread into toast.
8. **Unreachable gestures.** (a) salute falls back to the temple, the hat comes down to the hand, and the body crouches, stoops or bows to reach the floor; (b) fall back to the canned clip. *Recommendation: (a)*: it takes salutes from 5 to all 12 of the set's people (from 460 to all 549 in the catalog) and lets people pick things up from the floor (measured).
9. **Gait fix.** (a) re-author the clips with a linear stance; (b) plant feet with IK every frame (about 1.2 ms for 20 walkers on desktop, estimate); (c) both, with IK only near the camera. *Recommendation: (a)*, adding (c) later if close-ups need it.
10. **Client fixed step.** *Decided by the owner:* a fixed-rate game clock, like Minecraft's ticks (ours run at 30 Hz, the kernel every third tick, minds every eighth), on the client at the end of 1c after the phone check; it touches every client tween, and the server and tests got it first in 1b, and the client got it in 1c, with interpolation (§7.6).
11. **First-person arms in IK verbs** (pick up, open). The engine runs the same reach and IK in every camera (client/ui/hud.ts:61), so outcomes and digests don't depend on it (§7.6). First person already draws the player's own arms and what they hold as a viewmodel (client/render/first-person.ts): an arms-only copy of the avatar, scaled to its eye height and posed by IK in a ready stance that is checked to keep the middle of the screen clear (shared/figure/arm-stance.ts). (a) those arms follow the avatar's reaches, so the hand goes to the door handle on screen; (b) they keep their stance and only the result shows (the door opens, the ball is in the hand). *Recommendation: (b)* for Phase 1: no new work; (a) can follow without engine changes, since the stance's IK can take the reach's target. *As built:* (a), through the first-person arms viewmodel (§8, "As built (first-person arms viewmodel)").
12. **The sprites look.** Today it switches the engine to treating things as pictures (transform.ts:29-33), so two players with different looks see different outcomes. (a) render-only: the engine always simulates the drawn model, and the sprites look draws pictures where it says; (b) retire the sprites look; (c) keep it as an engine mode, single-player only. *Recommendation: (a)*: it keeps the look and makes multiplayer and validation agree.
13. **Who can vote programs out.** (a) a session opened with a new owner-only passcode is the owner, whose thumbs-down retires at once and whose thumbs-up pins, and other devices' votes (players share the app passcode) count through the Wilson rule; (b) owner votes only; (c) every vote equal. *Recommendation: (a)*: you keep control, and players still help find bad programs.
14. **The command router.** (a) "subject verb object" commands skip the command LLM and start in under 0.1 s when cached; (b) every typed command goes through the LLM. *Recommendation: (a)*: it is the only way typed commands get fast, and anything the router can't parse goes to the LLM; the cost is the LLM's small flourishes on those commands.

## 14. Alternatives considered

- **Generation (the base):** kinds, host-relative anchors, the v2 language and binder, projected keys, the ladder, fuzzed validation, models in units of h. Corrected: structured measures, sampled strides (§7.5), a reaction budget, a fixed step, the Wilson upper bound.
- **Smart objects:** anchor normals and `slots`, occupancy, `queryOffers`, units, housings and free-edge grips; not its per-kind advert records.
- **Simulation:** the kernel, the °C table, the determinism rules, surface uniforms, engine-side clip state, the toaster matrix and fire digest; not physics as the main source of animation, nor its colour-based openings (§1.3).
- **Evolve:** optional `FigPart.kind`, height-scaled anims, `ANCHORS_STRICT`, IK as pose deltas with fallbacks, stride through `solve()`, Froude speeds, free inline repair, `inert`; not unit-tagged moves (§3.1).

## 15. Critique findings and where they are fixed

Every finding below held when checked against the code or the critic's script; ‡ marks blocking ones. Prefixes name the round: F and C the first critiques, FC the consistency check, VA to VC its checks, R2A to R3B and V a fourth check, LEAD the lead's review, NC the previous revision's check, MVP the small-set rescope and its checks. Related findings share a row; those whose fix only kept old worlds or v1 working share one.

| # | Finding | Fixed in |
|---|---|---|
| OWNER | "for now all changes should make it to all worlds… It's ALL tossable" | principle 6; one step language (§3, §6); canonical names (§1.2, §1.6); bumps delete saves and caches (§4.3, §4.8, §8); §8.2; §8.5; §12; §13 |
| F8, C15, FC1, FC10, FC11, VA4, VA5, VA9, VB1, VB2, VB22, VC2, R2A-VC5, R2A-VC8, R2B-VC3, R3A-V-R3d, R3A-V-R3e, R3B-V3-02, V3-01; the compatibility halves of C18, V-R3c and R3B-V3-03 | old worlds, v1 beside v2, aliases, per-world gating, the golden trace | superseded: one path (principle 6) |
| F1 ‡, FC9, VA2, VA7 | step splicing assumed; `use` kept its seat when preempted, or refused its holder; the lost notice stopped at one level | §3.8; §1.8; §9 |
| F2, C3 | bread burnt on the first click; the toaster timeline; the watermelon failed `holdable` | §2.3; §2.4; §9; example 1 |
| F3, C22 | units didn't fit as attached; unit props, runtime derivation, assemblies | §2.7; §2.1; §1.5; §1.4 |
| F4, C10 | colour-based openings; hat and pocket names defeated the lexicon | §1.3; §1.1 |
| F5, C14 | part-less and duplicated sockets; weak postconditions | §1.2; §4.4 |
| F6 | housing and re-proportioning undefined for root-level parts | §1.3; §1.7 |
| F7, FC17 | the harness replaced catalog figures; overlay pieces leaked into the cache | §4.4; §8.3 |
| F9 | vertical moves finish at once; the fly bob swamps small fliers | §3.5 `move.by`; §8.1; example 6 |
| F10 | ratings have no voter identity | §4.5; decision 13 |
| F11, C7, FC15 | generated models: schema, pivots, units, creatures, acts, delivery, promotion | §4.6; decision 3; §9 |
| F12 | the pool tie was broken by part names | §3.5; example 7 |
| F13, VB15 | anchors in `id` and `part` fields meant nothing | §3.2 |
| F14, F15, VB8 | derivation cost, lock size, IK hits and body-anchor counts mis-stated | §1.3; §1.5; §7.4; §7.7; decision 8; the summary |
| F16 | the wheel radius rule and the 783° figure | §1.3; example 5 |
| F17, C31 | latency ignored the command LLM; no per-step total or phone check | §4.1; decision 14; §7.7 |
| F18, C30 | fuzzy and tail rungs pre-empted model jobs; several resolution orders | §2.7; example 15 |
| F19, C6, C29, VB19 | the digest missed poses and the seed; clients diverged (look, traffic, local player); which units scale | §7.6; decision 12; §3.1 |
| F20, R2B-VC6, R3B-V3-03 (citations) | citation off-by-ones (classify.ts, acts.test.ts) | fixed throughout; §4.7; §8.5 |
| C1 ‡, FC3 | how many anchors a reference may match was undefined | §3.2; §3.4; §3.5; example 7 |
| C2 ‡ | the renamed variant broke every program that used names | §1.2; §3.2; §4.4 |
| C4 | `inert` fired on any unmatched event | §2.4 |
| C5, FC16, VA8, VB14, R2B-VC7, R2B-VC11 | structures had no anchors, props or tops; `operate` couldn't reach their joints | §1.9; §7.2; §4.4 |
| C8 | body plans and gaits beyond bipeds and quads | §1.3; §1.4; §7.5 |
| C9, VB5, VB6 | winged bipeds couldn't flap; `NO_CLIP` on whole-body moves; `float_up` on every rig | §7.2; §7.3; example 6 |
| C11, FC4 | sitting client-only; horse and rock seats out of range; no stand or saddle | §1.1; §1.3; §1.4; §7.3; example 2 |
| C12, FC8, VB12 | catch late and facing away; `use` on own anchors, vertical normals, armless rigs | §3.5; §2.4; example 9 |
| C13, VB3, VB21 | codemod: thin parts, operate fan-out, `pose.move.to` | §3.1; §3.2; §8.2; §8.5 |
| C16 | wheels turn only in `roll` | §7.5 |
| C17 | step, condition and place schemas unwritten | §3.4; §3.5; §3.10; §6.2 |
| C18 | hashes over the contract orphan the cache | §4.3 |
| C19 | no done criteria, offer order, cost counting or pairing harness | §8.4; §2.6; §4.3; §12 |
| C20, FC14 | Phase 2 and 3 hooks missing or partial | §1.4; §2.4; §2.6; §3.3; §5; §8.3; §8.4; §11; example 16 |
| C21 | where minds run and how the soul API is reached | §5 |
| C23 | audit fragilities unhandled | §8.3; §3.1 |
| C24, VB16 | which grip `open` takes; coupled lights | §3.5; §3.3; example 4 |
| C25 | eat fallback, quadruped eat, rung-0 choice | example 3; §3.6 |
| C26, C27 | fire caps and extinguish timing; magnet mass, pull and stacking | §2.1; §2.4; examples 10 and 11; decision 6 |
| C28, VB11, R2B-VC12 | size class in every key; keys assumed `target`; rung 1 had no read set | §4.2; §2.6 |
| C32 | the promised mapping was missing | this section |
| FC2, VA1, R3B-V3-07 | needs missed used anchors; fallbacks and guards failed at bind; the static check missed kinds and names | §3.3; §3.7; §4.4; §1.4; examples 8 and 9 |
| FC5, FC6, FC7 | strict mode overstated; today's shake mis-stated; the dragon's feet disagreed | principle 2; §8.1; §1.4 |
| FC12, FC13, VB18 | client fixed step timing; file plan and effort gaps | decision 10; §7.1; §7.2; §7.6; §4.6; §12 |
| FC18 | long against the brief's 6,000 to 10,000 words | compatibility text cut and §15 compressed (30,736 words, then 29,132, 29,100 with appendix A, now 29,031); the one-page summary is the owner's read |
| VA3 | the verb list left out `melt` | §8.4; §4.1; §12 |
| VA6 | assembled things pooled every holder's flags | §1.4 |
| VB4, R2A-VC3, R2A-VC4, R2A-VC6, R2B-VC5, R3B-V3-04 | multi-part hats ambiguous; same-kind sets grouped; ears and halos counted as hats; hat counts disagreed | §1.1; §1.3; §3.2; §7.4; example 8 |
| VB7, R2A-VC7 | the vehicle contract failed mounts and wheel-less rideables; nothing set `alive` | §1.3; §1.4; §2.2; example 15 |
| VB9 | the body described decision 4's (a), not (b) | §7.5; example 13 |
| VB10 | decision 11(b) unclear on the engine | decision 11 |
| VB13 | `top` and `base` held one thing at a time | §1.2 `slots` |
| VB17, R3A-V-R3g, R2A-VC2 | coupled lights and the button slider only in examples; screens followed only `open` | §1.3; §3.5; §7.2; example 4; §12 |
| VB20 | an emitter could heat its own entity | §2.3 |
| VB23 | the biped plan invited two `head` anchors | §1.3 |
| VC1 (fit), R3A-V-R3a | the fit test refused big-food bites, 12 of 40 top attaches and 7 of 25 named opening attaches; names skipped it | §3.2; §3.4; §8.2; §9 |
| VC1 (top), V-R3c, R3A-V-R3b | `@top` not unique (the bunk bed's bottom bunk); the plain `top` landings ride unstated | §1.3; §3.2; §3.5; §7.2; §8.4; §9 |
| LEAD-CROUCH, R3A-V-R3f, NC-A1, NC-A8, NC-F3 | nothing lowered the body to the floor; then stand-offs, shoulder offset and a search cap missing | §7.4; §3.5; §7.7; §9; examples 3 and 12; decision 8 |
| R2B-VC4 | no fridge has doorL and doorR | §9 |
| R2B-VC8, R2B-VC9, R3B-V3-05, R3B-V3-06 | `attach … unit` tried only the whole; several fields undefined (`becomes` keys, `roll.by`, emitter radius, `side`, `dist`, `off`, `call.prog`) | §2.1; §2.3; §2.4; §2.5; §3.2; §3.5 |
| R2B-VC10, R3B-V3-09 | the world line hid mover grips and silently abbreviated `base` and `top` | §6.1 |
| R3B-V3-08 | example 12's two-handed carry was prose only | example 12; §3.4; §3.5 |
| NC-V1 | the validator mapped v1 fields and one `par`; nothing bound a streamed step | §6.4; §7.2; §3.5; §9 |
| NC-V2, NC-F2 | the prompt never taught `%kind`; same-type movers printed alike (110 of 1,046 things) | §6.1; §6.2; §3.10; §6.4; §9 |
| NC-V3 | tops other than the derived one had no names | §1.2; §1.3; §9 |
| NC-V4, NC-V9, NC-V10, NC-V13 | 1c's failure path, LLM pass and click verb unclear; helpers, loops and computed metres ignored; names with `~`, `-` or spaces | §8.2; §8.5; §3.6; §4.2; §1.2 |
| NC-V5, NC-V11 | a stale tab could save an old world back; what a bump deletes was vague | §4.8; §4.3; §7.2; §8; §9 |
| NC-V6, NC-A3, NC-F1 | plain `top` rode the render height; landed and arrived things were not occupants | §1.3; §7.2; §9 |
| NC-V7, NC-V8 | token rate read as measured; cap effect unstated; mock and dev console v1; early `call` undefined | §6.2; §6.4; §7.2 |
| NC-V12, NC-V14 | a compatibility figure in the summary; decision 11(b) predated first-person arms | the summary; decision 11 |
| NC-A2, MVP-F4 | example 3's cake, then the wedding cake (0.44 × 0.478 × 0.44 m), is small and holdable | the watermelon alone; the wedding cake leaves the set (§3.4; §7.4; §9; example 3; appendix A) |
| NC-A4, NC-A5, NC-A6, NC-F4 | `pick_up` called without its needs; held placement contradicted itself | §4.4; examples 3, 9 and 12; §3.5; §1.3 |
| NC-A7, NC-A9, NC-A10, NC-A12 | rigged toys unholdable; screens under a moved part didn't follow; size-reading places lacked the size class; the prefix fix sat in 1b | §2.2; §1.3, §3.5, §7.2, example 4; §4.2; §8.3 |
| MVP-OWNER, MVP-L1 | a small set first, while the engine settles: at most 100 words covering every mechanism, example and Phase 2 showpiece | appendix A; the summary; principles 6 and 7; decision 1 |
| MVP-L2 to MVP-L5 | general mechanisms, set-scoped commitments; v1 clicks, best-effort derivations and a smoke test for the rest; catalog-wide work as its own step; each step playable | principle 7; §1.2; §1.5; §2.2; §3.6; §8; §8.2; §8.4; §8.5; §9; §11 |
| MVP-L6 to MVP-L8 | effort and decisions assumed the whole catalog; the doc must get shorter | §12; decisions 1 and 8; §8.5; FC18 |
| MVP-COV | checking the set: the bench seats three; the store's top was its parapet; a typed house's walls vary by seed; "griffin" is a catalog word, "glass" none; tests named things outside the set; 5 of 12 bipeds reach the face, none a hat brim | example 2; §1.9; §9; example 15; §8.3; §7.4 |
| MVP-S1, MVP-S2, MVP-F1, NC-V9 (bridge) | after 1b, v1 and traffic still named author sockets, and the smoke test could not pass strict | §1.2; §1.6; §7.2; §8.5; §9; §11 |
| MVP-S3 to MVP-S7, MVP-F2, MVP-F3 | structure words read as figures; part and anchor names could clash; §7.7's lost sources; 1g's seeded traits; "clicks as before"; a roadmap quote | appendix A; §1.6; §3.2; §9; §7.7; §8.4; the summary; §8.1; §4.1 |

## Appendix A. The MVP set

The 89 catalog words (`figureKeys()` keys) Phase 1 commits to, chosen to cover every mechanism, body plan, worked example, fixture and Phase 2 showpiece, core mechanisms by two or more shapes. `scripts/mvp-set.json` lists each with the checklist items it covers (301 in all); tests, tools and jobs read it, never the engine. Eight are also structure words: typed, they build a structure (§1.9) whose generator, params and seed `mvp-set.json` pins for the contract test (§9), with anchors derived at run time, not locked; their namesake figures and clicks count like any others.

| Word | Covers |
|---|---|
| you | avatar; combat |
| man | avatar; reference body |
| woman | avatar; clap, handshake |
| boy | avatar; big head |
| girl | avatar; rain dance |
| baby | smallest person |
| fairy | tiny winged biped; `shrink()` |
| angel | big winged biped |
| giant | 6.1 m; stomps a town |
| farmer | villager: hat, flees fire, sword |
| blacksmith | anvil top; crafting |
| dolly | rigged toy, holdable |
| dog | quad: eats, fetches, wags |
| cat | quad: bows, flees |
| horse | mount |
| tabby | kit quad: mouth merges |
| dragon | dragon rig |
| duck | bird |
| butterfly | six-legged bug |
| spider | eight legs, no head; `uid` |
| goldfish | fish |
| snake | snake; `uid` |
| ladybug | prop-rig creature |
| toaster | slots, slider, setup, heat |
| slice of bread | becomes toast |
| toast | becomes burnt toast |
| burnt toast | burn product |
| cheese | melts; slice unit |
| paper | sheet unit; ash |
| smart phone | phone unit; sparks |
| watermelon | refused; bitten |
| cup | rim and handle |
| ash | burn product |
| snowball | melts; grows |
| puddle | water; freezes |
| microwave | inside, turntable, keypad |
| refrigerator | door, freezer hint |
| lamp | light in every look |
| candle | hot flame; melts |
| lantern | the set's only hook |
| chair | seat |
| bench | three slots; structure word: no seat |
| stool | mover named `seat` |
| sofa | three seats |
| rock | sittable top |
| bunk bed | two tops |
| door | door |
| wooden gate | mover named `door` |
| steel gate | two leaves; wired |
| french doors | two doors, one click |
| dresser | drawers |
| mailbox | inside, setup; structure word: two hinges |
| laptop | lid; screen follows |
| package | flaps; refs |
| trapdoor | hatch |
| photo booth | curtain |
| leather jacket | zip |
| box of chocolates | no openings |
| camcorder | swinging screen |
| light switch | toggle |
| lever | pull |
| door knob | turn |
| button (mechanical) | press; in-game button |
| car | four wheels, door |
| kick scooter | stand; example 5 |
| scooter | "e-scooter" |
| hoverboard (real) | "hoverboard" |
| hoverboard (sci-fi) | no wheels |
| skateboard | stored upright |
| biplane | propeller; `pilot` |
| dump truck | six wheels; bed |
| pool table | pockets |
| declaration of independence | long piece id |
| bottle | caught or broken |
| tennis ball | thrown, fetched |
| football | floor pick-up |
| tree | part named `top`; burns |
| bucket | puts fires out |
| magnet | pulls metal |
| nail | magnetic |
| sword | blade, tip; combat |
| piggy bank | failed fit |
| hat | brim grip |
| house | structure word: door, windows; burns |
| well | structure word: slide, stretch, hinge |
| lamppost | structure word: light joint |
| wall | structure word (fence): no chest; brick piece |
| fountain | structure word: shrink joint |
| store | structure word (house): flat roof |

**Coverage.**

| Mechanism | Words |
|---|---|
| body plans and sizes | fairy, dolly, baby, man, giant; dog, tabby, horse; dragon, duck, butterfly, spider, goldfish, snake, ladybug |
| anchors: renames, tops, merging | toaster, sofa, biplane, stool, tree; bunk bed, blacksmith; tabby |
| openings and units | toaster, microwave, piggy bank, pool table; cheese, paper, smart phone, watermelon |
| eight openers, four controls | door, laptop, trapdoor, dresser, package, steel gate, photo booth, leather jacket; light switch, lever, door knob, button (mechanical) |
| seats and occupancy | chair, bench, stool, sofa, rock, horse |
| 0, 2, 4 and 6 wheels | hoverboard (sci-fi), kick scooter, car, dump truck |
| structures (typed) | house, store, mailbox, bench, well, lamppost, wall, fountain |
| reactions | slice of bread, cheese, paper, smart phone, candle, snowball, puddle, bucket, bottle, magnet, nail |
| reach and IK | man, boy, baby, woman; cup, tennis ball, football, watermelon; dog, cat, horse |
| conversion | toaster, kick scooter, steel gate, french doors, button (mechanical), piggy bank |
| minds and Phase 2 | farmer, dog, cat; giant, rock, sword, blacksmith, house |

**Gaps.** No structure generator makes a spin joint, so a unit test covers §1.9's spin row. The set's clicks spawn eight words outside it (carrot, letter, mug, teddy bear, penny, cobweb, mouse, apple), which run best effort. Nothing breaks structures yet, so a giant's stomp breaks nothing before Phase 2.

**As built (fixed buttons, tools only in the hand, aim where you look: universal rules 18, 19 and 21).** The owner found the action buttons "too random", saw actions "show up just by looking at the object when they shouldn't until you're actually holding it", and a thing put on a table did not go where they looked. The cause of the first two was one design: `planActions` listed every sensible thing to do, scored them, and gave the best to `use` and the next to `extra`, so a button's meaning followed the scores (the same key ate toast, sat on a chair, hit a man and threw a ball), and a thing only looked at was offered whatever could be done with it (picked up first, quietly). The third: `release('place', onto)` always set a thing on the middle of the top.

*Fixed buttons.* Each of the five buttons now has one purpose and one place, and all five are always shown; one with nothing to do is greyed out where it stands (on a phone just its round icon, so it takes no more of the view than it must), never hidden and never moved. Top to bottom, keys unchanged: **evil (Z)** mischief only; **use (G)** what is HELD, used: on the thing looked at (put it in, feed it, pour it on, light it, hit with it, pull with a magnet, put a hat on, photograph or call), else by itself (eat, drink, read, pour out, play music, swing); **extra (X)** throw what is held (at the thing, else the way they look), and with empty hands the thing's second act where it stands (open the car one can ride, call a creature over); **interact (F)** what the thing looked at does where it stands, with empty or full hands (make toast, open, sit, switch, ride, shake hands, wake someone; else its click act); **hold (Q)** the hands: pick up, take out of a container (what is in a thing comes out before the thing itself is lifted), put what is carried down where they look, or hand it to someone looked at. Every candidate is made with its kind (`does`: hands, place, tool, throw, mischief) and a slot only takes its own kind: `SLOT_DOES` in player-actions.ts is the whole table. Two things differ from the first sketch of the split, both because one button now carries one act: giving is the hands' ("Give cup to man" is on hold, so that use on a person is free for hitting, pouring, feeding and calling), and a phone's three acts are told apart by what is looked at (someone: call them, from any distance; a thing: photograph it; nothing: play music), where they used to spill over three buttons. Riding, the one live button is interact ("Get off horse").

*Tools only in the hand.* An action that uses a thing as a tool is offered only while it is held. Which things and which actions is read off the data (engine/tool.ts), not kept as a list of words: a thing WORKS IN PLACE when it cannot be carried, is alive or a figure of someone, is ridden, or has a control of its own (a lever, a button, a knob, a switch: the figure's part kinds); everything else that can be carried is a HAND TOOL. A verb uses a thing as a tool when the thing fills its `item` or `tool` role. So with empty hands a thing looked at gets "Pick up" and what it does where it stands (a lamp switches, a door opens, a toaster makes toast and fires it at someone, a dog is set on someone), and no longer: eating or drinking it off the table, reading it, swinging a sword that lies there, a phone on the table calling or photographing, a magnet on the table pulling, or a hand tool's mischief (blowing ash, spitting watermelon seeds, a candle's fire, a lamp shone in someone's eyes, a laptop's shocking screen: every mischief entry marked `from: 'either'` on a hand tool, and `from` is overridden by the rule). Held, each of those is on the use button (by itself, or on what is looked at) or the evil button.

*Aim.* `at`, the world point the crosshair is on, now steers what a button does, and is logged with the input so a replay aims the same (`release` and `open` carry it in the command log). Put down on a surface, the thing stands at the point (aim.ts `spotOnTop`: the point itself when it stands there, else the nearest spot in rings round it that is on the top and clear of what stands there, attached or not); looking at a thing that is no surface (a toaster) it is put down by it, on what it stands on, on the player's side; looking at nothing it goes to where the eyes meet the ground (`lookGround`, no further than reach), and comes to rest as a dropped thing does (clear of what stands there). A throw flies to the point (on the thing, or on anything up to 12 m off) instead of the thing's middle. A script a use button starts carries the point (`Script.aim`): the stream of a pour is drawn at it (what it wets is still the thing looked at), a puddle poured out is spawned at it, and a thing dropped into an open container lies on the side of its bottom looked at. Slots and the room inside a closed thing have their own places, and giving goes to the hand, so the point does not move those.
