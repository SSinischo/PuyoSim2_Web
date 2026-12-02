/** AI personalities: a built-in level plus the player's own settings for tactics and style (ports of
 * chainbot/ai/personality.py and chainbot/tetris/tpersonality.py). Saved in the browser (localStorage). */
import { PRESETS, PRESET_ORDER, Preset, SearchAI } from "./search";
import { defaultWeights } from "./searchCore";
import { OPENERS, OPENER_NAMES } from "./forms";
import { TPRESETS, TPRESET_ORDER, TPreset, TetrisSearchAI, WEIGHT_NAMES, weightVector } from "../tetris/search";
import { OP_NAMES, OP_ABOUT, openerSetMask } from "../tetris/searchCore";
import * as obook from "../tetris/openbook";
import { storage } from "../util/storage";

export interface Param {
  key: string;
  label: string;
  group: string;
  kind: "int" | "float" | "bool" | "choice";
  lo: number;
  hi: number;
  step: number;
  tip: string;
  suffix: string;
  options: [string, string][];
}

const P = (key: string, label: string, group: string, kind: Param["kind"], lo = 0, hi = 1, step = 1, tip = "", suffix = "",
  options: [string, string][] = []): Param => ({ key, label, group, kind, lo, hi, step, tip, suffix, options });

export interface Personality {
  id: string;
  name: string;
  base: string;
  about: string;
  values: Record<string, any>;
  builtin?: boolean;
}

/** The two personality families share one shape. */
export interface PersonalityKind {
  game: "puyo" | "tetris";
  spec: string; // player spec prefix
  watchSpec: string;
  storeKey: string;
  groups: string[];
  columns: string[][];
  params: Param[];
  builtins: Personality[];
  baseOrder: string[];
  baseLabel(key: string): string;
  tactics: string;
  defaultValue(base: string, key: string): any;
}

// ----------------------------------------------------------------------------- Puyo
const PUYO_PARAMS: Param[] = [
  P("width", "Search width", "Thinking", "int", 2, 160, 2, "How many boards it keeps at every step of its search. Wider is stronger and slower.", " boards"),
  P("depth", "Search depth", "Thinking", "int", 1, 12, 1, "How many placements ahead it searches, into random pairs beyond the three it can see.", " moves"),
  P("futures", "Sampled futures", "Thinking", "int", 0, 20, 1, "How many random continuations of the queue it averages. More: steadier judgement of what a chain will grow into, and of whether its trigger colour will come."),
  P("think_ms", "Thinking time limit", "Thinking", "int", 20, 5000, 10, "Upper bound on its thinking time per placement in a live game.", " ms"),
  P("lookahead", "Visible pairs used", "Thinking", "int", 1, 3, 1, "How many of the three visible pairs it takes into account."),
  P("noise", "Judgement noise", "Mistakes", "float", 0, 3000, 50, "Random error added to how it rates each move, in points. 0 = exact.", " pts"),
  P("blunder", "Blunder chance", "Mistakes", "float", 0, 0.5, 0.01, "Chance per placement of an outright careless move."),
  P("fire_score", "Fire at", "When to fire", "int", 0, 200000, 500, "Fire as soon as a chain worth this many points is ready. 0 = judge by whether the chain can still grow (the patient styles).", " pts"),
  P("grow_ratio", "Patience", "When to fire", "float", 1.0, 2.0, 0.01, "With 'Fire at' 0: keep building while the chain it expects to reach is this many times the one ready now. Higher waits longer for bigger chains."),
  P("crowd", "Crowded at", "When to fire", "int", 24, 72, 1, "Fire when this many blobs are on the field (72 = full).", " blobs"),
  P("verify", "Check their answer first", "When to fire", "bool", 0, 1, 1, "Before firing first, search what the opponent can build while the chain resolves, and fire only if that still leaves them buried or well behind."),
  P("kill", "Go for kills", "When to fire", "bool", 0, 1, 1, "Fire as soon as a chain would bury the opponent even after their best answer."),
  P("harass", "Harassment", "Attack", "float", 0, 1, 0.05, "How eagerly it sends quick small chains (pokes) that do not spend its main chain."),
  P("harass_min", "Smallest harassment", "Attack", "int", 1, 60, 1, "Smallest attack worth sending as harassment (6 = one row).", " garbage"),
  P("harass_max_chain", "Longest harassment chain", "Attack", "int", 2, 7, 1, "Longest chain it still treats as harassment rather than its main chain."),
  P("crush_moves", "Early crush window", "Attack", "int", 0, 80, 1, "Early crush (tsubushi): during its first N placements, fire a quick chain the opponent cannot answer yet. 0 = off.", " moves"),
  P("crush_garbage", "Early crush size", "Attack", "int", 1, 72, 1, "Smallest early-crush attack.", " garbage"),
  P("followup", "Follow-up attacks", "Attack", "bool", 0, 1, 1, "Follow-up (oiuchi): count the garbage already on its way to the opponent, fire again to finish them while they are buried, and keep a buried opponent down with small chains."),
  P("all_clear_value", "All-clear bonus", "All clear", "int", 0, 60000, 500, "Extra value it gives a line that clears the whole field, in points. An all clear adds 30 garbage (2,100 points) to the next chain.", " pts"),
  P("ac_caution", "Respect their all clear", "All clear", "float", 0, 1, 0.05, "When the opponent has an all-clear bonus waiting, stay ready to answer it. 0 = ignore, 1 = full weight."),
  P("counter", "Counter attacks", "Defence", "bool", 0, 1, 1, "Answer incoming garbage with a chain that offsets it (and sends the rest back)."),
  P("absorb_rows", "Absorb small attacks", "Defence", "int", 0, 5, 1, "Take incoming garbage up to this many rows instead of spending a chain on it, as long as the spawn column stays low.", " rows"),
  P("garbage_sim", "See garbage landing", "Defence", "bool", 0, 1, 1, "Let the incoming garbage fall on the boards it searches when it is due, so it sees when waiting gets its chain buried."),
  P("risk_aversion", "Risk aversion", "Defence", "float", -1, 1, 0.05, "0 = pure average across sampled futures. Positive blends in the worst third of futures (cautious). Negative blends in the best third (risk-seeking)."),
  P("tetris_defence", "Against Tetris: build vertically", "Defence", "bool", 0, 1, 1, "Against a Tetris player: build towers up the sides with the edges higher than the centre, keep the spawn column well clear and see the garbage landing."),
  P("opener", "Opener", "Building style", "choice", 0, 1, 1, "A named form it builds in the opening (boards from the Puyo Nexus wiki). 'Random' picks one of them every game.", "",
    [["", "None"], ["random", "Random from the repertoire"], ...OPENERS.map(([n, , a]) => [n, `${n} - ${a}`] as [string, string])]),
  P("opener_value", "Opener strength", "Building style", "float", 0, 600, 10, "How much each right cell of the opener is worth while the field is young (it fades out by 36 blobs)."),
  P("w2", "Chain length value", "Building style", "float", 0, 600, 10, "Points per link of its potential chain: higher favours longer chains over bigger single links."),
  P("w24", "Link efficiency", "Building style", "float", -300, 600, 10, "Positive: penalise links that pop more than four blobs. Negative: favour powered links (5-6 blobs, double colours)."),
  P("w13", "GTR preference", "Building style", "float", 0, 200, 5, "Reward for progress towards a GTR in a bottom corner."),
  P("w19", "Stairs / sandwich preference", "Building style", "float", 0, 100, 5, "Reward for stairs and sandwich patterns."),
  P("w4", "Flatness", "Building style", "float", 0, 80, 1, "Penalty per row of difference between neighbouring columns. Low lets it build tall; high keeps the field flat."),
  P("w8", "Deep wells", "Building style", "float", 0, 150, 5, "Penalty for a column more than two rows below both neighbours."),
  P("w7", "Tall columns", "Building style", "float", 0, 600, 10, "Penalty per row any column rises above 10."),
  P("w9", "Edges higher", "Building style", "float", -30, 60, 1, "Reward for the outer columns standing higher than the centre (the usual valley shape)."),
  P("w6", "Garbage on the field", "Building style", "float", 0, 200, 5, "Penalty per garbage blob on its field: higher makes it dig garbage out sooner."),
];

const weightIndex = (key: string): number | null => (/^w\d+$/.test(key) ? Number(key.slice(1)) : null);

function puyoDefault(base: string, key: string): any {
  const wi = weightIndex(key);
  if (wi !== null) return defaultWeights()[wi];
  const p = PRESETS[base] || PRESETS.strong;
  if (key === "opener") {
    const ops = p.openers || [];
    return !ops.length ? "" : ops.length > 1 ? "random" : ops[0];
  }
  return (p as any)[key];
}

const PUYO_BUILTINS: Personality[] = [
  { id: "builtin-allclear", name: "All-Clear Hunter", base: "strong", about: "Hunts for all clears, mostly in the opening (shapes its field so one trigger clears it), then cashes the 30-garbage bonus in.", values: { all_clear_value: 20000 } },
  { id: "builtin-crusher", name: "Crusher", base: "strong", about: "Aggressive: harasses with quick 2-3 chains, crushes early when a hit would disable the opponent before they can answer, and follows up while they are buried.", values: { crush_moves: 40, crush_garbage: 12, harass: 0.7, followup: true } },
  { id: "builtin-counter", name: "Counter Fighter", base: "strong", about: "Defensive: absorbs small attacks, keeps a chain ready for the opponent's all clear, sees garbage landing and finishes buried opponents.", values: { absorb_rows: 2, ac_caution: 1.0, garbage_sim: true, followup: true } },
  { id: "builtin-tower", name: "Tower Builder", base: "strong", about: "Builds tall and vertical instead of flat and compact.", values: { w4: 4, w8: 0, w7: 40, w9: 12 } },
  { id: "builtin-power", name: "Power Chainer", base: "strong", about: "Prefers powered links (5-6 blobs, double colours) to long thin chains.", values: { w24: -150, w2: 80 } },
  { id: "builtin-gtr", name: "GTR Purist", base: "strong", about: "Always builds towards a GTR in the bottom corner.", values: { w13: 90, w19: 10 } },
  { id: "builtin-tdefender", name: "Tetris Defender", base: "strong", about: "Made for Tetris opponents: builds vertically up the sides, keeps the spawn column clear and watches the rapid small attacks land, then answers with its chain.", values: { tetris_defence: true, garbage_sim: true } },
  { id: "builtin-misuken", name: "Misuken GTR", base: "strong", about: "Opens with the Misuken GTR (a GTR with two trigger points), from the Puyo Nexus forms.", values: { opener: "Misuken GTR" } },
  { id: "builtin-fron", name: "Fron Stacker", base: "strong", about: "Opens with Fron Style (a reversible transition, LLR in reverse).", values: { opener: "Fron" } },
  { id: "builtin-kamaitachi", name: "Kamaitachi", base: "strong", about: "Opens with Kamaitachi, a base that doubles as a Hellfire.", values: { opener: "Kamaitachi" } },
  { id: "builtin-flat", name: "Flat Stacker", base: "strong", about: "Flat Stacking in the bottom three rows, then builds up.", values: { opener: "Flat stacking" } },
  { id: "builtin-marathon", name: "Marathon Builder", base: "builder", about: "Very patient: grows the longest chain it can before firing.", values: { width: 64, depth: 9, futures: 8, crowd: 70, grow_ratio: 1.02, think_ms: 600, w2: 220 } },
].map((p) => ({ ...p, builtin: true }));

export const PUYO_KIND: PersonalityKind = {
  game: "puyo", spec: "custom", watchSpec: "search:strong", storeKey: "personalities",
  groups: ["Thinking", "Mistakes", "When to fire", "Attack", "All clear", "Defence", "Building style"],
  columns: [["Thinking", "Mistakes", "When to fire"], ["Attack", "All clear", "Defence"], ["Building style"]],
  params: PUYO_PARAMS, builtins: PUYO_BUILTINS, baseOrder: PRESET_ORDER,
  baseLabel: (k) => (PRESETS[k] || PRESETS.strong).label,
  defaultValue: puyoDefault,
  tactics: `<p>Player guides (Puyo Nexus: <i>Basics of Observation, Harassment and Strategy</i>, <i>Garbage Management:
Digging and Counters</i>, <i>Special Maneuvers and Mechanics</i>; Puyo Camp: <i>An Introduction to Competitive Puyo</i>)
describe the tactics these settings switch on:</p><ul>
<li><b>Harassment</b> (pokes, Napalms): small 1-3 chains that slow the opponent or force an early release.</li>
<li><b>Early crush</b> (tsubushi): a surprise attack before the opponent has a chain to answer with.</li>
<li><b>Follow-up</b> (oiuchi): attack again while the opponent is still buried.</li>
<li><b>Absorbing</b>: build upwards and take a small attack rather than spending the main chain on it.</li>
<li><b>Counters</b>: offset incoming garbage; a slight overflow back is better than an exact cancel.</li>
<li><b>All clears</b>: clearing the field adds 30 garbage (5 rows) to the next chain.</li>
<li><b>Power chains</b>: links of more than four blobs send more garbage per link and resolve faster.</li></ul>`,
};

export function puyoPreset(p: Personality): Preset {
  const base = PRESETS[p.base] || PRESETS.strong;
  const kw: Record<string, any> = {};
  for (const [k, v] of Object.entries(p.values)) {
    const prm = PUYO_PARAMS.find((x) => x.key === k);
    if (!prm || weightIndex(k) !== null) continue;
    if (k === "opener") {
      kw.openers = v === "random" ? [...OPENER_NAMES] : OPENER_NAMES.includes(v) ? [v] : [];
      continue;
    }
    if (prm.kind === "choice") kw[k] = String(v);
    else if (prm.kind === "bool") kw[k] = !!v;
    else if (prm.kind === "int") kw[k] = Math.round(v);
    else kw[k] = Number(v);
  }
  return { ...base, ...kw, key: `custom:${p.id}`, label: p.name, about: p.about || base.about };
}

export function puyoWeights(p: Personality): Float64Array {
  const w = defaultWeights();
  for (const [k, v] of Object.entries(p.values)) {
    const wi = weightIndex(k);
    if (wi !== null) w[wi] = Number(v);
  }
  return w;
}

export function puyoAgent(p: Personality, seed?: number | null): SearchAI {
  const ag = new SearchAI(puyoPreset(p), seed, puyoWeights(p));
  ag.name = `Custom AI (${p.name})`;
  return ag;
}

// ----------------------------------------------------------------------------- Tetris
const TETRIS_PARAMS: Param[] = [
  P("width", "Search width", "Thinking", "int", 1, 400, 4, "How many boards it keeps at every step of its search. Wider is stronger and slower.", " boards"),
  P("depth", "Pieces searched", "Thinking", "int", 1, 6, 1, "How many of the known pieces (current and queue) it plans with."),
  P("futures", "Sampled futures", "Thinking", "int", 0, 12, 1, "Random continuations beyond the queue it averages (7-bag aware)."),
  P("extend", "Pieces per future", "Thinking", "int", 1, 4, 1, "Pieces each sampled future adds."),
  P("use_hold", "Use hold", "Thinking", "bool", 0, 1, 1, "Consider the hold piece (swap) for every placement."),
  P("think_ms", "Thinking time limit", "Thinking", "int", 20, 5000, 10, "Upper bound on thinking time per piece in a live game.", " ms"),
  P("delay", "Reaction time", "Speed and mistakes", "int", 0, 120, 1, "Frames it waits before moving each new piece: its pace. 24 frames is about a top human's 1.5 pieces per second; 0 is as fast as the inputs allow.", " frames"),
  P("noise", "Judgement noise", "Speed and mistakes", "float", 0, 600, 5, "Random error added to how it rates each placement. 0 = exact."),
  P("blunder", "Blunder chance", "Speed and mistakes", "float", 0, 0.5, 0.01, "Chance per piece of a random placement."),
  P("w:attack", "Value of every line sent", "Attack", "float", 0, 300, 5, "Extra value per line of attack, on top of the clears below."),
  P("w:tspin2", "T-spin double", "Attack", "float", 0, 1500, 10, "Reward for a T-spin double."),
  P("w:tspin3", "T-spin triple", "Attack", "float", 0, 2000, 10, "Reward for a T-spin triple."),
  P("w:tspin1", "T-spin single", "Attack", "float", 0, 800, 10, "Reward for a T-spin single."),
  P("w:clear4", "Tetris (4 lines)", "Attack", "float", -200, 1500, 10, "Reward for a four-line clear."),
  P("w:perfect_clear", "Perfect clear", "Attack", "float", 0, 10000, 100, "Reward for clearing the whole field."),
  P("w:b2b_clear", "Back-to-back clear", "Attack", "float", 0, 500, 5, "Reward for a Tetris or T-spin while back-to-back is active (+1 line)."),
  P("w:back_to_back", "Keep back-to-back", "Attack", "float", 0, 300, 5, "Value of having back-to-back active on the field."),
  P("w:combo_garbage", "Combo", "Attack", "float", 0, 800, 10, "Reward per line of combo bonus: high values make it chain clears (4-wide style)."),
  P("w:combo_keep", "Combo momentum", "Attack", "float", 0, 400, 10, "Value at the search horizon for staying mid-combo with fuel left to keep clearing."),
  P("w:wasted_t", "Wasted T", "Attack", "float", -500, 0, 5, "Penalty for placing a T without a T-spin that clears lines."),
  P("w:softdrop_base", "Cost of a tuck or spin", "Speed and mistakes", "float", -300, 0, 5, "Time cost of a placement a hard drop cannot reach."),
  P("w:softdrop", "Soft-drop cost per row", "Speed and mistakes", "float", -40, 0, 1, "Added per row the piece must be soft-dropped."),
  P("w:clear1", "Singles", "Attack", "float", -400, 200, 5, "Value of a plain single (negative: avoid wasting lines)."),
  P("opener", "Opener", "Stacking", "choice", 0, 1, 1, "Named openers it builds from the first bag on (boards from four.lol and the Hard Drop wiki): 'Any' builds whichever the pieces suit.", "",
    [["off", "None"], ["all", "Any (whichever the bag suits)"], ...OP_NAMES.map((n, i) => [n, `${n} - ${OP_ABOUT[i]}`] as [string, string])]),
  P("w:opener", "Opener strength", "Stacking", "float", 0, 1000, 10, "Value of each placement that keeps the field on one of the opener's boards."),
  P("w:tslot2", "T-spin double setups", "Stacking", "float", 0, 800, 10, "Value of a T-spin double slot on the field while a T is coming."),
  P("w:tslot3", "T-spin triple setups", "Stacking", "float", 0, 1200, 10, "Value of a T-spin triple twist on the field while a T is coming."),
  P("w:tst_shape", "T-spin triple structures", "Stacking", "float", 0, 600, 10, "Value per line of a T-spin triple structure still being built."),
  P("w:well_depth", "Tetris well depth", "Stacking", "float", 0, 200, 1, "Value per row of the well (a column kept open for an I piece)."),
  P("w:wide_well", "Wide-well rows", "Stacking", "float", 0, 1000, 10, "Value per row of a wide well (4-wide combo stacking); set the width below."),
  P("w:wide_target", "Wide-well target height", "Stacking", "int", 6, 20, 1, "How many rows tall it tries to stack the wide well before unleashing the combo."),
  P("w:wide_width", "Wide-well width", "Stacking", "int", 0, 6, 1, "Columns of the wide well (0 = off)."),
  P("w:wide_col", "Wide-well first column", "Stacking", "int", 0, 9, 1, "Leftmost column of the wide well."),
  P("w:wide_inside", "Wide-well clutter", "Stacking", "float", -1000, 0, 10, "Penalty per cell inside the wide well beyond the 3-cell residual a combo starts from."),
  P("w:bumpiness", "Flatness", "Stacking", "float", -100, 0, 1, "Penalty per row of difference between neighbouring columns."),
  P("w:cavity", "Holes", "Stacking", "float", -600, 0, 5, "Penalty per covered hole."),
  P("w:height", "Stack height", "Defence", "float", -200, 0, 1, "Penalty per row of stack height."),
  P("w:jeopardy", "Danger awareness", "Defence", "float", -200, 0, 1, "Penalty for stack height plus incoming garbage near the top."),
  P("w:garbage_cancel", "Cancel incoming garbage", "Defence", "float", 0, 400, 5, "Reward per incoming garbage line its clears cancel."),
];

const OPENER_DEFAULT = 150.0;

function tetrisDefault(base: string, key: string): any {
  const p = TPRESETS[base] || TPRESETS.strong;
  if (key === "opener") {
    const w = weightVector(p.weights, p.style);
    if (w[WEIGHT_NAMES.indexOf("opener")] <= 0) return "off";
    const m = Math.trunc(w[WEIGHT_NAMES.indexOf("opener_set")]);
    const ks = OP_NAMES.map((_, k) => k).filter((k) => Math.floor(m / 2 ** k) % 2 === 1);
    return m === 0 ? "all" : ks.length === 1 ? OP_NAMES[ks[0]] : "all";
  }
  if (key.startsWith("w:")) {
    const w = weightVector(p.weights, p.style);
    return w[WEIGHT_NAMES.indexOf(key.slice(2))];
  }
  return (p as any)[key];
}

const TETRIS_BUILTINS: Personality[] = [
  { id: "tbuiltin-spin", name: "Spin Doctor", base: "tspin", about: "Lives for T-spin triples: values TST setups above everything and keeps back-to-back.", values: { "w:tslot3": 1500, "w:tspin3": 2400, "w:tst_shape": 300, "w:b2b_clear": 350 } },
  { id: "tbuiltin-tetris", name: "Tetris Purist", base: "tetris", about: "Clean stack, one well on the side, nothing but Tetrises.", values: { "w:tspin2": 0, "w:tspin1": 0, "w:clear4": 900, "w:clear1": -300 } },
  { id: "tbuiltin-combo", name: "Combo King", base: "fourwide", about: "Keeps a 4-wide well in the middle and chains combos down it.", values: { "w:combo_garbage": 750, "w:combo_keep": 260, "w:wide_well": 900, "w:wide_target": 20 } },
  { id: "tbuiltin-pc", name: "Perfect-Clear Hunter", base: "pc", about: "Keeps the field very low and looks for perfect clears at every chance.", values: { "w:perfect_clear": 9000, futures: 4 } },
  { id: "tbuiltin-turtle", name: "Turtle", base: "defensive", about: "Low stack, cancels everything that comes in, attacks only with what clearing gives it.", values: { "w:garbage_cancel": 220, "w:jeopardy": -90 } },
  { id: "tbuiltin-speed", name: "Speed Demon", base: "hard", about: "Plays as fast as its inputs allow and sends on every chance; slips now and then.", values: { delay: 0, "w:attack": 90, blunder: 0.02 } },
  { id: "tbuiltin-casual", name: "Casual", base: "normal", about: "A relaxed pace with no T-spins and the occasional mistake.", values: { delay: 45, "w:tslot2": 0, "w:tslot3": 0, "w:tspin2": 100, noise: 60.0 } },
].map((p) => ({ ...p, builtin: true }));

export const TETRIS_KIND: PersonalityKind = {
  game: "tetris", spec: "tcustom", watchSpec: "tsearch:strong", storeKey: "tetris_personalities",
  groups: ["Thinking", "Speed and mistakes", "Attack", "Stacking", "Defence"],
  columns: [["Thinking", "Speed and mistakes"], ["Attack"], ["Stacking", "Defence"]],
  params: TETRIS_PARAMS, builtins: TETRIS_BUILTINS, baseOrder: TPRESET_ORDER,
  baseLabel: (k) => (TPRESETS[k] || TPRESETS.strong).label,
  defaultValue: tetrisDefault,
  tactics: `<p>Competitive guides (four.lol, Hard Drop wiki, the Tetris FAQ) and Cold Clear's evaluation describe what
these settings trade:</p><ul>
<li><b>T-spins and back-to-back</b>: a T-spin double sends 4 lines (3 gauge against Puyo), a triple 6, and keeping
back-to-back adds a line to every Tetris or T-spin.</li>
<li><b>Tetrises</b>: a clean stack with one open well column, cleared four lines at a time.</li>
<li><b>4-wide combos</b>: four empty columns in the middle and combos of single clears.</li>
<li><b>Perfect clears</b>: 10 lines against Tetris; the PC opener succeeds about 85% of the time with an I held.</li>
<li><b>Defence</b>: line clears cancel incoming garbage first.</li></ul>`,
};

export function tetrisPreset(p: Personality): TPreset {
  const base = TPRESETS[p.base] || TPRESETS.strong;
  const kw: Record<string, any> = {};
  for (const [k, v] of Object.entries(p.values)) {
    const prm = TETRIS_PARAMS.find((x) => x.key === k);
    if (!prm || k.startsWith("w:") || prm.kind === "choice") continue;
    kw[k] = prm.kind === "bool" ? !!v : prm.kind === "int" ? Math.round(v) : Number(v);
  }
  return { ...base, ...kw, key: `tcustom:${p.id}`, label: p.name, about: p.about || base.about };
}

export function tetrisWeights(p: Personality): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(p.values)) if (k.startsWith("w:")) out[k.slice(2)] = Number(v);
  if ("opener" in p.values) {
    const v = p.values.opener;
    if (v === "off") out.opener = 0;
    else {
      out.opener_set = v === "all" ? 0 : openerSetMask([v]);
      if (Number(out.opener ?? tetrisDefault(p.base, "w:opener")) <= 0) out.opener = OPENER_DEFAULT;
    }
  }
  return out;
}

export function tetrisAgent(p: Personality, seed?: number | null): TetrisSearchAI {
  const ag = new TetrisSearchAI(tetrisPreset(p), seed, tetrisWeights(p));
  ag.name = `Custom Tetris AI (${p.name})`;
  if ("opener" in p.values) {
    const v = p.values.opener;
    const f = ag.follow;
    if (v === "off") f.baseMode = "off";
    else if (v === "all") {
      f.baseMode = f.baseMode !== "off" ? f.baseMode : "suited";
      f.baseNames = null;
    } else {
      f.baseMode = "always";
      f.baseNames = [v];
    }
    f.setChoice(obook.AUTO);
  }
  return ag;
}

// ----------------------------------------------------------------------------- storage
export function loadAll(kind: PersonalityKind, userList?: Personality[]): Personality[] {
  const raw = userList ?? (storage.get(kind.storeKey, []) as any[]);
  const out = [...kind.builtins];
  for (const d of Array.isArray(raw) ? raw : []) {
    if (!d || !d.id || String(d.id).startsWith(kind.game === "tetris" ? "tbuiltin-" : "builtin-")) continue;
    const vals: Record<string, any> = {};
    for (const [k, v] of Object.entries(d.values || {})) if (kind.params.some((p) => p.key === k)) vals[k] = v;
    out.push({ id: String(d.id), name: String(d.name || "Unnamed"), base: String(d.base || "strong"), about: String(d.about || ""), values: vals });
  }
  return out;
}

export function saveUser(kind: PersonalityKind, list: Personality[]) {
  storage.set(kind.storeKey, list.filter((p) => !p.builtin).map(({ id, name, base, about, values }) => ({ id, name, base, about, values })));
}

export function findPersonality(kind: PersonalityKind, id: string, userList?: Personality[]): Personality | null {
  return loadAll(kind, userList).find((p) => p.id === id) || null;
}

export function newId(): string {
  const a = new Uint8Array(4);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function personalityValue(kind: PersonalityKind, p: Personality, key: string): any {
  return key in p.values ? p.values[key] : kind.defaultValue(p.base, key);
}
