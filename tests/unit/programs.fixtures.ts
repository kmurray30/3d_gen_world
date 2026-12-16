/**
 * The worked examples of design §10, written exactly as the design writes them, and v2 programs for three set
 * words (toaster, light switch, door) written by hand as test fixtures (1c's codemod converts the set later).
 */
import type { Program, Step2 } from '../../src/shared/program/schema';

/* ----- §10 example 1: the toaster ----- */
export const INSERT: Program = JSON.parse(`{"v":2,"class":"shared","verb":"insert","roles":{"self":{"anchors":["slot"]},"item":{}},"steps":[
 {"op":"if","cond":{"free":"self@slot"},"then":[
  {"op":"if","cond":{"fits":"item","into":"self@slot","unit":true},
   "then":[{"op":"attach","id":"item","to":"self","where":"self@slot","unit":true}],
   "else":[{"op":"if","cond":{"cmp":[{"v":1,"u":"h","of":"item"},"<=",{"v":3,"u":"h","of":"self"}]},
     "then":[{"op":"move","id":"item","to":{"anchor":"self@top"},"style":"hop"},{"op":"anim","id":"item","name":"bounce"},
             {"op":"move","id":"item","to":{"rel":"front","of":"self","dist":"touch"},"style":"hop"}]},
    {"op":"say","id":"self","text":"Won't fit!"}]}],
  "else":[{"op":"say","id":"self","text":"Full!"}]}]}`);
export const TOAST: Program = JSON.parse(`{"v":2,"class":"shared","verb":"toast","roles":{"self":{"anchors":["slot","slider"]}},"steps":[
 {"op":"operate","id":"self","part":"self@slider","to":1},{"op":"say","id":"self","text":"Tick tick tick...","dur":2.5},{"op":"wait","dur":3},
 {"op":"operate","id":"self","part":"self@slider","to":0},
 {"op":"par","do":[{"op":"anim","id":"self@slot","name":"hop"},{"op":"say","id":"self","text":"Ding!","dur":1.5}]}]}`);

/* ----- example 2: sit ----- */
export const SIT: Program = JSON.parse(`{"v":2,"class":"shared","verb":"sit","roles":{"self":{"anchors":["hip","foot"]},"target":{"anchors":["seat"]}},"steps":[
 {"op":"use","id":"self","at":"target@seat","as":"s","do":[
   {"op":"if","cond":{"cmp":[{"y":"s"},">",{"v":1.2,"u":"leg","of":"self"}]},
    "then":[{"op":"if","cond":{"has":"self","kind":"wing"},
      "then":[{"op":"move","id":"self","to":{"anchor":"s"},"style":"fly"}],
      "else":[{"op":"move","id":"self","to":{"anchor":"s"},"style":"hop"}]}]},
   {"op":"attach","id":"self","to":"target","where":"s"}],
  "else":[{"op":"say","id":"self","text":"No room."}]}]}`);

/* ----- example 3: eat and drink ----- */
export const EAT_QUAD: Program = JSON.parse(`{"v":2,"class":"shared","verb":"eat","roles":{"self":{"rig":["quad"],"anchors":["mouth"]},"item":{"flags":["edible"]}},"steps":[
 {"op":"use","id":"self","at":"item@base","as":"b","do":[
  {"op":"reach","id":"self","limb":"mouth","to":"b","lean":true,"hold":0.4},
  {"op":"if","cond":{"has":"item","flag":"holdable"},
   "then":[{"op":"attach","id":"item","to":"self","where":"self@mouth"},{"op":"remove","id":"item","how":"pop"}],
   "else":[{"op":"say","id":"self","text":"Munch!","dur":1},{"op":"set","id":"item","state":{"bitten":true}}]},
  {"op":"reach","id":"self","limb":"mouth","back":true}]}]}`);
export const EAT: Program = JSON.parse(`{"v":2,"class":"shared","verb":"eat","roles":{"self":{"anchors":["hand:l","hand:r","chest","mouth"]},"item":{"flags":["edible"]}},"steps":[
 {"op":"if","cond":{"has":"item","flag":"holdable"},
  "then":[{"op":"call","verb":"pick_up","roles":{"self":"self","item":"item"}},
   {"op":"reach","id":"self","limb":"handR","to":"self@mouth","bring":"item","hold":0.6},
   {"op":"say","id":"self","text":"Nom nom!","dur":1.2},{"op":"remove","id":"item","how":"pop"},
   {"op":"reach","id":"self","limb":"handR","back":true}],
  "else":[{"op":"use","id":"self","at":"item@top","as":"t","do":[
   {"op":"reach","id":"self","limb":"mouth","to":"t","lean":true,"hold":0.5},{"op":"say","id":"self","text":"Nom!","dur":1},
   {"op":"set","id":"item","state":{"bitten":true}}]}]}]}`);
export const DRINK: Program = JSON.parse(`{"v":2,"class":"shared","verb":"drink","roles":{"self":{"anchors":["hand:l","hand:r","chest","mouth"]},"item":{"flags":["drinkable","holdable"],"anchors":["mouth"]}},"steps":[
 {"op":"call","verb":"pick_up","roles":{"self":"self","item":"item"}},
 {"op":"reach","id":"self","limb":"handR","to":"self@mouth","bring":"item@mouth","hold":0.3},
 {"op":"pose","id":"self","part":"self@hand:r","rot":[-60,0,0],"dur":0.5},{"op":"say","id":"self","text":"Ahh!","dur":1},
 {"op":"pose","id":"self","part":"self@hand:r","rot":[0,0,0],"dur":0.4},{"op":"reach","id":"self","limb":"handR","back":true}]}`);

/* ----- example 4: open ----- */
export const OPEN: Program = JSON.parse(`{"v":2,"class":"shared","verb":"open","roles":{"self":{"anchors":["hand:r"]},"target":{"anchors":["grip"],"flags":["openable"]}},"steps":[
 {"op":"pick","as":"g","from":"target@grip","by":"primary","to":"self"},
 {"op":"use","id":"self","at":"g","do":[{"op":"reach","id":"self","limb":"handR","to":"g"},
  {"op":"par","do":[{"op":"operate","id":"target","part":"g","to":1,"dur":0.6,"screens":true},{"op":"reach","id":"self","limb":"handR","to":"g","follow":true,"dur":0.6}]},
  {"op":"reach","id":"self","limb":"handR","back":true}]}]}`);

/* ----- example 5: kick scooter ----- */
export const ROLL: Program = JSON.parse(`{"v":2,"class":"shared","verb":"roll","roles":{"self":{"anchors":["wheel"]}},"steps":[
 {"op":"roll","id":"self","by":{"v":1.5,"u":"d","of":"self"}},{"op":"say","id":"self","text":"Whirr!","dur":1},
 {"op":"roll","id":"self","by":{"v":-1.5,"u":"d","of":"self"}}]}`);

/* ----- example 6: float up ----- */
export const FLOAT_UP: Program = JSON.parse(`{"v":2,"class":"shared","verb":"float_up","roles":{"self":{"rig":["biped"]}},"steps":[
 {"op":"par","do":[{"op":"move","id":"self","by":[0,{"v":0.4,"u":"h","of":"self"},0],"style":"fly","dur":1.2},
  {"op":"if","cond":{"has":"self","kind":"wing"},"then":[{"op":"anim","id":"self","name":"flap","times":3}],"else":[{"op":"anim","id":"self","name":"arms_up"}]},
  {"op":"effect","name":"sparkle","id":"self","dur":1.6}]},
 {"op":"wait","dur":1.2},{"op":"move","id":"self","by":[0,{"v":-0.4,"u":"h","of":"self"},0],"style":"fly","dur":1.2}]}`);

/* ----- example 7: the pool table ----- */
export const POT: Program = JSON.parse(`{"v":2,"class":"thing","verb":"pot","roles":{"self":{"anchors":["pocket"]}},"steps":[
 {"op":"pick","as":"p","from":"self@pocket","by":"nearest","to":"self.cueball"},
 {"op":"par","do":[{"op":"pose","id":"self","part":"self.cueball","move":{"to":"p"},"roll":true,"dur":0.8},{"op":"say","id":"self","text":"Clack!","dur":1}]},
 {"op":"pose","id":"self","part":"self.cueball","move":{"to":"p","off":[0,{"v":-1,"u":"h","of":"self.cueball"},0]},"dur":0.2},
 {"op":"say","id":"self","text":"...plop!","dur":1},{"op":"wait","dur":1},
 {"op":"pose","id":"self","part":"self.cueball","move":[0,0,0],"rot":[0,0,0],"dur":0.01}]}`);

/* ----- example 8: contact gestures (their cores, as programs) ----- */
const gesture = (verb: string, steps: Step2[], roles: Program['roles'] = { self: { rig: ['biped'] } }): Program => ({ v: 2, class: 'shared', verb, roles, steps });
export const CLAP = gesture('clap', [JSON.parse(`{"op":"reach","id":"self","limb":"hands","to":"self@chest","off":[0,0,{"v":0.35,"u":"reach","of":"self"}],"times":3,"dur":0.25}`)]);
export const SALUTE = gesture('salute', [JSON.parse(`{"op":"reach","id":"self","limb":"handR","to":"self.brow","alt":["self.templeR"],"lean":true,"hold":1}`)]);
export const FACEPALM = gesture('facepalm', [JSON.parse(`{"op":"reach","id":"self","limb":"handR","to":"self.face","lean":true,"hold":1}`)]);
export const TIP_HAT = gesture(
  'tip_hat',
  [
    JSON.parse(`{"op":"reach","id":"self","limb":"handR","to":"self%hat.grip","lean":true}`),
    JSON.parse(`{"op":"par","do":[{"op":"pose","id":"self","part":"self%hat","move":[0,{"v":0.3,"u":"s","of":"self%hat"},0],"rot":[-18,0,0]},{"op":"reach","id":"self","limb":"handR","to":"self%hat.grip","follow":true}]}`),
  ],
  { self: { rig: ['biped'], kinds: ['hat'] } },
);
export const HANDSHAKE = gesture('handshake', [JSON.parse(`{"op":"reach","id":"self","limb":"handR","to":"other@hand:r","meet":true,"times":3,"dur":0.3}`)], { self: { rig: ['biped'] }, other: { anchors: ['hand:r'] } });

/* ----- example 9: throw and catch ----- */
export const THROW: Program = JSON.parse(`{"v":2,"class":"shared","verb":"throw","roles":{"self":{"anchors":["hand:l","hand:r","chest","head"]},"item":{"flags":["holdable"]},"target":{}},"steps":[
 {"op":"if","cond":{"not":{"held":"item","by":"self"}},"then":[{"op":"call","verb":"pick_up","roles":{"self":"self","item":"item"}}]},
 {"op":"reach","id":"self","limb":"handR","to":"self@head","off":[0,0,{"v":-0.4,"u":"reach","of":"self"}],"dur":0.3},
 {"op":"par","do":[
  {"op":"if","cond":{"all":[{"has":"target","anchor":"hand:l"},{"has":"target","anchor":"hand:r"},{"has":"target","anchor":"chest"}]},
   "then":[{"op":"call","verb":"catch","roles":{"self":"target","item":"item","from":"self"}}]},
  {"op":"reach","id":"self","limb":"handR","back":true,"dur":0.15},
  {"op":"move","id":"item","to":{"anchor":"target@chest","alt":["target@top"]},"style":"arc","speed":"run"}]}]}`);
export const CATCH: Program = JSON.parse(`{"v":2,"class":"shared","verb":"catch","roles":{"self":{"anchors":["hand:l","hand:r","chest"]},"item":{},"from":{}},"steps":[
 {"op":"set","id":"self","face":"from"},
 {"op":"use","id":"self","at":"self@hand:r","for":"item","do":[
  {"op":"reach","id":"self","limb":"hands","to":"self@chest","off":[0,0,{"v":0.3,"u":"reach","of":"self"}],"dur":0.3},
  {"op":"wait","until":{"held":"item","by":"self"},"dur":3},
  {"op":"if","cond":{"held":"item","by":"self"},"then":[{"op":"say","id":"self","text":"Got it!","dur":1}],"else":[{"op":"anim","id":"self","name":"shrug"}]},
  {"op":"reach","id":"self","limb":"hands","back":true}]}]}`);

/* ----- example 12: pick up ----- */
export const PICK_UP: Program = JSON.parse(`{"v":2,"class":"shared","verb":"pick_up","roles":{"self":{"anchors":["hand:l","hand:r","chest"]},"item":{"flags":["holdable"]}},"steps":[
 {"op":"use","id":"self","at":"item@grip","as":"g","do":[
  {"op":"if","cond":{"cmp":[{"v":1,"u":"w","of":"item"},">",{"v":1,"u":"w","of":"self@chest"}]},
   "then":[{"op":"reach","id":"self","limb":"hands","to":"g","lean":true},
    {"op":"attach","id":"item","to":"self","where":"self@chest"},{"op":"reach","id":"self","limb":"hands","to":"g"}],
   "else":[{"op":"reach","id":"self","limb":"handR","to":"g","lean":true},
    {"op":"attach","id":"item","to":"self","where":"self@hand:r"},{"op":"reach","id":"self","limb":"handR","back":true}]}]}]}`);

/* ----- example 14: a rain dance ----- */
export const RAIN_DANCE: Program = JSON.parse(`{"v":2,"class":"shared","verb":"rain_dance","roles":{"self":{"rig":["biped"],"anchors":["hand:l","hand:r","foot:l","foot:r"]}},"steps":[
 {"op":"par","do":[{"op":"anim","id":"self","name":"arms_up"},{"op":"say","id":"self","text":"Oh clouds, hear me!","dur":2}]},
 {"op":"move","id":"self","by":[{"v":0.5,"u":"leg","of":"self"},0,0],"style":"hop"},{"op":"anim","id":"self","name":"stomp"},
 {"op":"move","id":"self","by":[{"v":-1,"u":"leg","of":"self"},0,0],"style":"hop"},{"op":"anim","id":"self","name":"stomp"},
 {"op":"reach","id":"self","limb":"hands","to":"self@head","off":[0,{"v":0.4,"u":"reach","of":"self"},0],"times":2,"dur":0.4},
 {"op":"anim","id":"self","name":"spin"},{"op":"effect","name":"rain","at":{"rel":"near","of":"self"},"dur":6},
 {"op":"say","id":"self","text":"It worked!"}]}`);

/* ----- three set words' clicks, written by hand in v2 (thing programs) ----- */

/** The toaster: setup puts two slices in its slots; click 1 toasts them, click 2 burns them, click 3 fresh bread. */
export const TOASTER_V2 = {
  setup: JSON.parse(`[{"op":"spawn","ref":"a","word":"slice of bread","at":{"rel":"near","of":"self","dist":"close"}},
    {"op":"spawn","ref":"b","word":"slice of bread","at":{"rel":"near","of":"self","dist":"close"}},
    {"op":"attach","id":"a","to":"self","where":"self@slot"},{"op":"attach","id":"b","to":"self","where":"self@slot"}]`) as Step2[],
  click: [
    JSON.parse(`{"v":2,"class":"thing","verb":"click","roles":{"self":{"anchors":["slot","slider"]}},"steps":[
      {"op":"operate","id":"self","part":"self@slider","to":1},{"op":"say","id":"self","text":"Tick tick tick...","dur":2.5},{"op":"wait","dur":3},
      {"op":"set","id":"self@slot","word":"toast"},
      {"op":"operate","id":"self","part":"self@slider","to":0},
      {"op":"par","do":[{"op":"anim","id":"self@slot","name":"hop"},{"op":"say","id":"self","text":"Ding!","dur":1.5}]}]}`),
    JSON.parse(`{"v":2,"class":"thing","verb":"click","roles":{"self":{"anchors":["slot","slider"]}},"steps":[
      {"op":"operate","id":"self","part":"self@slider","to":1},{"op":"wait","dur":2.5},{"op":"effect","name":"smoke","id":"self","dur":2},
      {"op":"set","id":"self@slot","word":"burnt toast"},
      {"op":"operate","id":"self","part":"self@slider","to":0},{"op":"say","id":"self","text":"Ding... cough!","dur":1.5}]}`),
    JSON.parse(`{"v":2,"class":"thing","verb":"click","roles":{"self":{"anchors":["slot"]}},"steps":[
      {"op":"remove","id":"self@slot","how":"pop"},
      {"op":"spawn","ref":"a","word":"slice of bread","at":{"rel":"near","of":"self","dist":"close"}},
      {"op":"spawn","ref":"b","word":"slice of bread","at":{"rel":"near","of":"self","dist":"close"}},
      {"op":"attach","id":"a","to":"self","where":"self@slot"},{"op":"attach","id":"b","to":"self","where":"self@slot"},
      {"op":"say","id":"self","text":"Fresh bread!","dur":1.5}]}`),
  ] as Program[],
};

/** The light switch: its rocker and its pilot light, by anchor (the hinge and the light), never by part name. */
export const LIGHT_SWITCH_V2 = {
  click: [
    JSON.parse(`{"v":2,"class":"thing","verb":"click","roles":{"self":{"anchors":["hinge","light"]}},"steps":[
      {"op":"par","do":[{"op":"operate","id":"self","part":"self@hinge","to":"toggle","dur":0.15},{"op":"operate","id":"self","part":"self@light","to":"toggle"}]},
      {"op":"say","id":"self","text":"Click!","dur":0.8}]}`),
  ] as Program[],
};

/** The door: it swings open by its grip, waits and swings shut. */
export const DOOR_V2 = {
  click: [
    JSON.parse(`{"v":2,"class":"thing","verb":"click","roles":{"self":{"anchors":["hinge","grip"]}},"steps":[
      {"op":"pick","as":"g","from":"self@grip","by":"primary","to":"self"},
      {"op":"operate","id":"self","part":"g","to":1,"dur":0.6},{"op":"say","id":"self","text":"Creak...","dur":1.2},{"op":"wait","dur":1.5},
      {"op":"operate","id":"self","part":"g","to":0,"dur":0.6}]}`),
  ] as Program[],
};

/** Every §10 program, by name. */
export const EXAMPLES: Record<string, Program> = { INSERT, TOAST, SIT, EAT_QUAD, EAT, DRINK, OPEN, ROLL, FLOAT_UP, POT, CLAP, SALUTE, FACEPALM, TIP_HAT, HANDSHAKE, THROW, CATCH, PICK_UP, RAIN_DANCE };
