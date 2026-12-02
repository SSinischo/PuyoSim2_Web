/** The falling-block search AI: a beam search over the known pieces with Cold-Clear-style evaluation, presets
 * for strength and styles, and decisions in the Puyo AIs' shape (port of chainbot/tetris/search.py). */
import * as tc from "./core";
import * as sc from "./searchCore";
import * as obook from "./openbook";
import { buildMove, heightsOf, TARGET as FW_TARGET } from "./fourwide";
import { tLegalMoves, heldPiece, describeClear, pieceName } from "./engine";
import { W, H, T, TS_NONE } from "./rules";
import type { Agent, Session } from "../ai/base";
import type { TObs, TMove, TDecision } from "../types";
import { makeTDecision, tmove, tmoveEq, tmoveKey } from "../types";
import { Rng } from "../util/rng";

export const WEIGHT_NAMES = [
  "height", "top_half", "top_quarter", "bumpiness", "bumpiness_sq", "row_transitions", "cavity", "cavity_sq",
  "overhang", "overhang_sq", "covered", "covered_sq", "well_depth", "max_well_depth", "back_to_back",
  "tslot1", "tslot2", "tslot3", "jeopardy", "clear1", "clear2", "clear3", "clear4", "tspin1", "tspin2",
  "tspin3", "mini1", "mini2", "perfect_clear", "b2b_clear", "combo_garbage", "wasted_t", "attack",
  "wide_well", "wide_col", "wide_width", "death", "garbage_cancel",
  ...Array.from({ length: W }, (_, x) => `well_col${x}`),
  "softdrop", "softdrop_base", "wide_inside", "tst_shape", "wasted_t_strict", "wide_target", "opener", "opener_set",
  "combo_keep",
];

export const DEFAULT_WEIGHTS: Record<string, number> = {
  height: -57, top_half: -102, top_quarter: -511, bumpiness: -19, bumpiness_sq: -7, row_transitions: -5,
  cavity: -173, cavity_sq: -3, overhang: -36, overhang_sq: -1, covered: -17, covered_sq: -1, well_depth: 55,
  max_well_depth: 17, back_to_back: 52, tslot1: 148, tslot2: 228, tslot3: 407, jeopardy: -16,
  clear1: -143, clear2: -100, clear3: -49, clear4: 390, tspin1: 70, tspin2: 410, tspin3: 602, mini1: -143,
  mini2: -35, perfect_clear: 999, b2b_clear: 157, combo_garbage: 150, wasted_t: -152, attack: 0,
  wide_well: 0, wide_col: 3, wide_width: 0, death: -1e7, garbage_cancel: 40,
  well_col0: 20, well_col1: 23, well_col2: 20, well_col3: 50, well_col4: 59, well_col5: 21, well_col6: 59,
  well_col7: 10, well_col8: -10, well_col9: 24,
  softdrop: -3, softdrop_base: -30, wasted_t_strict: 1, wide_inside: 0, tst_shape: 0, wide_target: 0,
  opener: 0, opener_set: 0, combo_keep: 40,
};

export const STYLES: Record<string, Record<string, number>> = {
  standard: {},
  tspin: { tslot1: 180, tslot2: 380, tslot3: 1200, tspin1: 200, tspin2: 700, tspin3: 1900, clear4: 500,
    back_to_back: 180, b2b_clear: 320, wasted_t: -260, tst_shape: 250 },
  tetris: { tslot1: 0, tslot2: 0, tslot3: 0, tspin1: 60, tspin2: 150, tspin3: 200, clear4: 650, well_depth: 90,
    wasted_t: -40, clear1: -200, clear2: -170, clear3: -120, well_col0: 90, well_col1: 10, well_col2: 0, well_col3: 0,
    well_col4: 0, well_col5: 0, well_col6: 0, well_col7: 0, well_col8: 10, well_col9: 90 },
  fourwide: { wide_well: 850, wide_target: 19, wide_col: 3, wide_width: 4, wide_inside: -360, combo_garbage: 650,
    combo_keep: 240, garbage_cancel: 180, clear1: 0, clear2: 40, clear3: 0, clear4: 120, tspin1: 20, tspin2: 120,
    tspin3: 180, perfect_clear: 600, well_depth: 0, tslot1: 0, tslot2: 0, tslot3: 0, bumpiness: -6, bumpiness_sq: -2,
    height: -4, top_half: -20, top_quarter: -250, wasted_t: 0, back_to_back: 0, b2b_clear: 0, row_transitions: -3,
    softdrop: -1, softdrop_base: -10 },
  pc: { perfect_clear: 6000, height: -90, top_half: -400, cavity: -320, overhang: -120, clear1: -40, clear2: -20,
    clear3: -20, clear4: 200, well_depth: 10, tslot2: 60, tslot3: 80 },
  aggressive: { attack: 70, b2b_clear: 150, clear1: -180, combo_garbage: 220, combo_keep: 60 },
  defensive: { jeopardy: -45, height: -70, top_half: -260, garbage_cancel: 120, clear1: -40, clear2: -20, clear3: 0 },
};

export function weightVector(overrides: Record<string, number> | null = null, style = "standard"): Float64Array {
  const d: Record<string, number> = { ...DEFAULT_WEIGHTS, ...(STYLES[style] || {}), ...(overrides || {}) };
  return Float64Array.from(WEIGHT_NAMES.map((n) => d[n] ?? 0));
}

export const OPENERS_ON = 250.0;
export const OPENER_VALUE = 1000.0;

export interface TPreset {
  key: string;
  label: string;
  about: string;
  width: number;
  depth: number;
  futures: number;
  extend: number;
  think_ms: number;
  noise: number;
  blunder: number;
  use_hold: boolean;
  delay: number;
  style: string;
  weights: Record<string, number>;
  variety: number;
  cheat: boolean;
  book: string;
  book_names: string[];
  fast_delay: number;
  builder: string;
}

export function makeTPreset(o: Partial<TPreset> & { key: string; label: string }): TPreset {
  return {
    about: "", width: 16, depth: 3, futures: 0, extend: 2, think_ms: 120, noise: 0, blunder: 0, use_hold: true,
    delay: 0, style: "standard", weights: {}, variety: 0.005, cheat: false, book: "off", book_names: [],
    fast_delay: -1, builder: "", ...o,
  };
}

const pcoIdx = sc.OP_NAMES.indexOf("PCO");
export const TPRESETS: Record<string, TPreset> = Object.fromEntries([
  makeTPreset({ key: "beginner", label: "Beginner", about: "Looks at the current piece only, never holds, makes mistakes.",
    width: 3, depth: 1, think_ms: 30, noise: 250, blunder: 0.15, use_hold: false, delay: 70 }),
  makeTPreset({ key: "easy", label: "Easy", about: "Two pieces ahead, slips now and then.", width: 6, depth: 2,
    think_ms: 50, noise: 110, blunder: 0.04, delay: 45 }),
  makeTPreset({ key: "normal", label: "Normal", about: "Three pieces ahead with hold; misjudges sometimes.", width: 16,
    depth: 3, think_ms: 80, noise: 35, blunder: 0.01, delay: 32 }),
  makeTPreset({ key: "hard", label: "Hard", about: "Five pieces ahead, clean stacking and T-spins, at a top human's pace (~1.5 pieces/s).",
    width: 56, depth: 5, think_ms: 150, delay: 24, weights: { opener: OPENERS_ON }, book: "suited" }),
  makeTPreset({ key: "strong", label: "Strong", about: "Searches the whole queue with hold: T-spins, back-to-back, perfect clears, and the named openers.",
    width: 128, depth: 6, think_ms: 300, delay: 16, weights: { opener: OPENERS_ON }, book: "suited" }),
  makeTPreset({ key: "tspin", label: "T-spin specialist", about: "Strong search that builds T-spin doubles and triples and keeps back-to-back.",
    width: 128, depth: 6, think_ms: 300, delay: 16, style: "tspin", weights: { opener: OPENERS_ON }, book: "suited" }),
  makeTPreset({ key: "tetris", label: "Tetris stacker", about: "Strong search that stacks clean with a well on the side for Tetrises.",
    width: 128, depth: 6, think_ms: 300, delay: 16, style: "tetris" }),
  makeTPreset({ key: "fourwide", label: "4-wide combo", about: "Strong search that keeps a 4-wide well in the centre and combos down it: builds the two towers by the stacking rules at once, and searches when the combo starts or garbage comes.",
    width: 128, depth: 6, think_ms: 300, delay: 16, style: "fourwide", builder: "fourwide" }),
  makeTPreset({ key: "pc", label: "Perfect-clear hunter", about: "Strong search that keeps the stack low and goes for perfect clears (10 lines against Tetris), opening with the PC opener.",
    width: 128, depth: 6, think_ms: 350, delay: 16, style: "pc",
    weights: { opener: OPENERS_ON, opener_set: pcoIdx >= 0 ? 2 ** pcoIdx : 0 }, book: "suited", book_names: ["PCO"] }),
  makeTPreset({ key: "aggressive", label: "Aggressive", about: "Strong search that values every line sent.", width: 128,
    depth: 6, think_ms: 300, delay: 16, style: "aggressive" }),
  makeTPreset({ key: "defensive", label: "Defensive", about: "Strong search that keeps low and cancels incoming garbage.",
    width: 128, depth: 6, think_ms: 300, delay: 16, style: "defensive" }),
  makeTPreset({ key: "openers", label: "Opener master", about: "Opens every game with a named opener, like a player: picks the one its first bag suits (TKI, DT Cannon, PCO, MKO, Albatross, C-Spin... from the Hard Drop wiki), places each piece where the opener puts it, holds what cannot go in yet, switches to another opener when the pieces come badly, and follows the continuations; then a Strong search.",
    width: 128, depth: 6, think_ms: 300, delay: 16, weights: { opener: OPENER_VALUE }, book: "always" }),
  makeTPreset({ key: "replay", label: "Replay player", about: "A stand-in for the top player measured on the PPT2 replay, made a little stronger than measured: their peak pace (about 2 pieces/s) with Normal's judgement.",
    width: 16, depth: 3, think_ms: 80, noise: 35, blunder: 0.01, delay: 8 }),
  makeTPreset({ key: "max", label: "Maximum", about: "Widest search plus sampled pieces beyond the queue (7-bag aware); slow.",
    width: 160, depth: 6, futures: 4, extend: 2, think_ms: 900, delay: 10 }),
  makeTPreset({ key: "cheater", label: "Cheater", about: "Peeks 14 pieces (two full bags) ahead in the real queue with zero reaction delay and no guesswork.",
    width: 128, depth: 14, futures: 0, think_ms: 900, delay: 0, variety: 0, cheat: true }),
].map((p) => [p.key, p]));
export const TPRESET_ORDER = ["beginner", "easy", "normal", "hard", "strong", "tspin", "tetris", "fourwide", "pc", "aggressive",
  "defensive", "openers", "max", "cheater", "replay"];

export function moveLabel(o: TObs, mv: TMove): string {
  const p = heldPiece(o, mv.hold);
  const rot = ["spawn", "right", "flipped", "left"][mv.rot];
  return `${mv.hold ? "hold, " : ""}${pieceName(p)} ${rot} at column ${mv.x + 1}`;
}

export function clearText(d: TDecision): string {
  if (!d.lines && d.spin === TS_NONE) return "";
  return describeClear({ lines: d.lines, spin: d.spin, b2b: false, combo: d.chain, pc: d.pc });
}

/** [board after, lines, spin, attack, pc, b2b after, combo after] for one placement. */
export function simulate(o: TObs, mv: TMove, params?: Int32Array): [tc.TBoard, number, number, number, boolean, number, number] {
  params = params || tc.attackParams(o.rules);
  const b = o.board.slice();
  const p = heldPiece(o, mv.hold);
  const lines = tc.lock(b, p, mv.rot, mv.x, mv.y).length;
  const pc = lines > 0 && tc.isEmpty(b);
  const out = new Int32Array(6);
  tc.attack(lines, mv.spin, o.b2b, o.combo, pc, params, out);
  return [b, lines, mv.spin, out[0], pc, lines ? out[2] : o.b2b, out[3]];
}

/** A safe legal placement without search: the lowest one, flat if possible. */
export function fallbackTDecision(o: TObs, note = "fallback"): TDecision {
  const legal = tLegalMoves(o);
  if (!legal.length) return makeTDecision({ move: tmove(false, 4, 19, 0), intent: "fallback", note: "no legal move" });
  const key = (m: TMove) => [m.y + 3 * (m.rot % 2), Math.abs(m.x - 4)];
  let best = legal[0];
  for (const m of legal) {
    const a = key(m), b = key(best);
    if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) best = m;
  }
  return makeTDecision({ move: best, intent: "fallback", note, piece: heldPiece(o, best.hold) });
}

/** Where the next garbage hole probably is: the hole of the top garbage row on the field, if any. */
export function holeGuess(board: tc.TBoard): number {
  for (let y = H - 1; y >= 0; y--) {
    const row = board[y];
    if (row && tc.countBits(row) === W - 1) for (let x = 0; x < W; x++) if (!((row >> x) & 1)) return x;
  }
  return 0;
}

/** One beam search from an observation: [first moves, values, best line, depth reached]. */
export function runBeam(o: TObs, pieces: number[], depth: number, width: number, w: Float64Array, params?: Int32Array,
  useHold = true, noise = 0, seed = 0): [TMove[], number[], TMove[], number] {
  params = params || tc.attackParams(o.rules);
  const holdOk = useHold && o.rules.hold;
  const incoming = o.solo ? 0 : o.pending;
  const oppEff = !o.solo && o.opp_kind === "tetris" ? (o.opp_height || 0) + (o.opp_pending || 0) : 0;
  const pvtOn = !o.solo && o.opp_kind === "puyo" && o.rules.pvt_gauge !== false ? 1 : 0;
  const gauge0 = pvtOn ? o.gauge || 0 : 0;
  const unreadyInc = pvtOn ? (o.incoming || 0) + (o.opp_threat || 0) : 0;
  const mf = Math.max(1, o.move_frames || 24);
  const etaPlies = pvtOn && unreadyInc > 0 ? Math.max(1, Math.floor((o.opp_eta || 0) / mf)) : 0;
  const r = sc.tBeamSearch({
    board: o.board, pieces, hold0: o.hold, canHold: o.can_hold, b2b0: o.b2b, combo0: o.combo, incoming, params, w,
    width, depth, useHold: holdOk, minis: o.rules.tspin_minis, noise, seed, fresh0: sc.freshField(o.board, o.move_no),
    oppEff, pvtOn, gauge0, unreadyInc, etaPlies, oppPuyoH: pvtOn ? o.opp_height || 0 : 0,
    oppPuyoPend: pvtOn ? o.opp_pending || 0 : 0, attMult: pvtOn ? o.attack_mult || 1 : 1,
  });
  const moves = r.first.map(([h, x, y, rot, s]) => tmove(!!h, x, y, rot, s));
  const plan = r.plan.filter((p) => p[0] >= 0).map(([h, x, y, rot, s]) => tmove(!!h, x, y, rot, s));
  return [moves, r.values.slice(), plan, r.reached];
}

/** What the planned line does after this move ('then T-spin double, Tetris'). */
export function simulatePlanText(o: TObs, plan: TMove[], pieces?: number[]): string {
  const words: string[] = [];
  const b = o.board.slice();
  let b2b = o.b2b, combo = o.combo, hold = o.hold;
  const ps = pieces || [o.piece, ...o.queue];
  let qi = 0;
  const params = tc.attackParams(o.rules);
  const out = new Int32Array(6);
  for (let k = 0; k < plan.length; k++) {
    const mv = plan[k];
    if (qi >= ps.length) break;
    const cur = ps[qi];
    let p: number;
    if (mv.hold) {
      if (hold < 0) {
        if (qi + 1 >= ps.length) break;
        p = ps[qi + 1];
        hold = cur;
        qi += 2;
      } else {
        p = hold;
        hold = cur;
        qi++;
      }
    } else {
      p = cur;
      qi++;
    }
    const lines = tc.lock(b, p, mv.rot, mv.x, mv.y).length;
    const pc = lines > 0 && tc.isEmpty(b);
    tc.attack(lines, mv.spin, b2b, combo, pc, params, out);
    if (k > 0 && (lines || mv.spin)) words.push(describeClear({ lines, spin: mv.spin, b2b: false, combo: out[3], pc }));
    b2b = lines ? out[2] : b2b;
    combo = out[3];
  }
  return words.length ? "then " + words.join(", ") : "";
}

export class TSearchSession implements Session {
  p: TPreset;
  rng: Rng;
  params: Int32Array;
  stage = 0;
  decision: TDecision | null = null;
  nRuns = 0;
  acc: number[] = [];
  first: TMove[] | null = null;
  width: number;
  cheating: boolean;
  futures: number;
  pieces: number[];
  knownExtra: number[];
  depth: number;
  plan: TMove[] = [];
  plans = new Map<string, TMove[]>();
  reached = 0;

  constructor(public ai: TetrisSearchAI, public o: TObs, public deep = false) {
    this.p = ai.preset;
    this.rng = ai.rng;
    this.params = tc.attackParams(o.rules);
    this.width = Math.max(1, this.p.width * (deep ? 2 : 1));
    const cheatQ = this.p.cheat ? o.cheat_queue : null;
    this.cheating = !!(cheatQ && cheatQ.length);
    this.futures = this.cheating ? 0 : Math.max(this.p.futures, deep ? 3 : 0);
    const queue = this.cheating ? cheatQ! : o.queue;
    this.pieces = [o.piece, ...queue];
    this.knownExtra = !this.cheating && o.bag_left && o.bag_left.length === 1 && this.p.depth >= this.pieces.length
      ? [o.bag_left[0]] : [];
    this.pieces = [...this.pieces, ...this.knownExtra];
    this.depth = this.p.depth > 0 ? Math.min(this.p.depth + this.knownExtra.length, this.pieces.length) : this.pieces.length;
  }

  private run(pieces: number[], depth: number, seed: number) {
    return runBeam(this.o, pieces, depth, this.width, this.ai.w, this.params, this.p.use_hold, this.p.noise, seed);
  }

  private sampleExtension(): number[] {
    const o = this.o;
    const ext: number[] = [];
    let bag: number[] | null = o.bag_left ? (this.knownExtra.length ? [] : [...o.bag_left]) : null;
    while (ext.length < this.p.extend) {
      if (bag === null) {
        ext.push(this.rng.integers(7));
        continue;
      }
      if (!bag.length) bag = [0, 1, 2, 3, 4, 5, 6];
      const k = this.rng.integers(bag.length);
      ext.push(bag.splice(k, 1)[0]);
    }
    return ext;
  }

  step(): boolean {
    const o = this.o;
    if (this.stage === 0 && !this.cheating && this.ai.follow.on) {
      const plan = this.ai.follow.choose(o, this.p.use_hold);
      if (plan !== null) {
        this.decision = bookDecision(this.ai, o, plan, this.params, this.pieces);
        this.stage = 1;
        this.futures = 0;
        return false;
      }
    }
    if (this.stage === 0 && this.p.builder === "fourwide") {
      const got = buildMove(o, this.p.use_hold);
      if (got !== null) {
        this.decision = patternDecision(this.ai, o, got[0], "4-wide build", this.params);
        this.stage = 1;
        this.futures = 0;
        return false;
      }
    }
    if (this.stage === 0) {
      const [moves, vals, plan, reached] = this.run(this.pieces, this.depth, this.rng.seed30());
      this.first = moves;
      this.acc = vals;
      this.nRuns = 1;
      this.plan = plan;
      this.plans = new Map();
      if (plan.length) this.plans.set(tmoveKey(plan[0]), plan.slice(0, this.pieces.length));
      this.reached = reached;
    } else {
      const ext = this.sampleExtension();
      const pcs = [...this.pieces, ...ext];
      const [moves, vals, plan] = this.run(pcs, Math.min(pcs.length, this.depth + ext.length), this.rng.seed30());
      if (this.first && moves.length === this.first.length && moves.every((m, i) => tmoveEq(m, this.first![i]))) {
        this.acc = this.acc.map((v, i) => v + vals[i]);
        this.nRuns++;
        if (plan.length && !this.plans.has(tmoveKey(plan[0]))) this.plans.set(tmoveKey(plan[0]), plan.slice(0, this.pieces.length));
      }
    }
    this.stage++;
    this.decide();
    return this.stage <= this.futures;
  }

  best(): TDecision | null {
    if (this.decision === null) this.step();
    return this.decision;
  }

  private decide() {
    const o = this.o, p = this.p;
    if (!this.first || !this.first.length) {
      this.decision = fallbackTDecision(o, "no placement found");
      return;
    }
    const vals = this.acc.map((v) => v / Math.max(1, this.nRuns));
    const order = vals.map((_, i) => i).sort((a, b) => vals[b] - vals[a]);
    let j = order[0];
    let note = "";
    if (p.variety > 0 && order.length > 1) {
      const best = vals[j];
      const tol = Math.abs(best) * p.variety + 1e-9;
      const near = order.filter((k) => vals[k] >= best - tol);
      if (near.length > 1) j = near[this.ai.rng.integers(near.length)];
    }
    const hs0 = heightsOf(o.board);
    if (p.blunder > 0 && Math.max(...hs0) < 10 && this.ai.rng.random() < p.blunder) {
      const ok = order.slice(0, 6).filter((k) => vals[k] > -1e6);
      if (ok.length) {
        j = ok[this.ai.rng.integers(ok.length)];
        note = "slipped (a worse placement)";
      }
    }
    const mv = this.first[j];
    const [b, lines, spin, att, pc, , combo] = simulate(o, mv, this.params);
    let intent = "build";
    const inc = o.pending + o.incoming;
    const hs = new Int32Array(W);
    tc.heights(b, hs);
    const maxh = Math.max(...hs);
    if (lines && att > 0 && inc > 0) intent = "counter";
    else if (lines && att > 0) {
      const oppRoom = o.opp_kind === "tetris" ? 20 - (o.opp_height || 0) : 99;
      intent = o.opp_kind === "tetris" && att + o.opp_pending >= oppRoom ? "kill" : "fire";
    } else if (lines) intent = maxh >= 12 || inc >= 4 ? "survive" : "build";
    else if (maxh >= 14) intent = "survive";
    let plan: TMove[];
    if (this.plan.length && tmoveEq(this.plan[0], mv)) plan = this.plan.slice(0, this.pieces.length);
    else plan = this.plans.get(tmoveKey(mv)) || [mv];
    if (!note) {
      const bits: string[] = [];
      const c = lines || spin ? describeClear({ lines, spin, b2b: !!(o.b2b && (lines === 4 || spin !== TS_NONE)), combo, pc }) : "";
      if (c) bits.push(c + (att ? `, sends ${att}` : ""));
      if (lines && att && inc) bits.push(`cancels ${Math.min(att, inc)} of ${inc} incoming`);
      const [tsd, tsto, tst] = sc.tslots(b, hs);
      const ts = tst === 3 || tsto === 3 ? 3 : tsd;
      if (ts >= 2) bits.push(`leaves a T-spin ${ts === 2 ? "double" : "triple"} slot`);
      const ow = this.ai.w;
      if (ow[sc.W_OPENER] > 0) {
        const oset = Math.trunc(ow[sc.W_OPENER_SET]);
        const names = sc.OP_NAMES.filter((_, k) => oset === 0 || Math.floor(oset / 2 ** k) % 2 === 1);
        const op = sc.describeOpeners(b, names, 3, sc.freshField(o.board, o.move_no) && !lines);
        if (op) bits.push(`opener: ${op}`);
      }
      if (plan.length > 1) {
        const f = simulatePlanText(o, plan, this.pieces);
        if (f) bits.push(f);
      }
      const verb = this.cheating ? "peeking" : "looked";
      bits.push(`${verb} ${this.reached} piece${this.reached !== 1 ? "s" : ""} ahead` +
        (this.nRuns > 1 ? `, ${this.nRuns - 1} sampled futures` : ""));
      note = bits.join("; ");
    }
    const cands: [TMove, number, string][] = order.slice(0, 5).map((k) => [this.first![k], vals[k], moveLabel(o, this.first![k])]);
    this.decision = makeTDecision({ move: mv, intent, lines, spin, attack: att, pc, plan, value: vals[j], note,
      candidates: cands, work: this.stage, source: this.ai.name, piece: heldPiece(o, mv.hold), chain: Math.max(0, combo),
      garbage: att });
  }
}

export function bookDecision(ai: TetrisSearchAI, o: TObs, plan: obook.BookPlan, params?: Int32Array, pieces?: number[]): TDecision {
  const mv = plan.moves[0];
  const [, lines, spin, att, pc, , combo] = simulate(o, mv, params);
  const inc = o.pending + o.incoming;
  const intent = lines && att && inc ? "counter" : lines && att ? "fire" : "build";
  const bits = [`opener: ${plan.describe()}`];
  const c = lines || spin ? describeClear({ lines, spin, b2b: !!(o.b2b && (lines === 4 || spin !== TS_NONE)), combo, pc }) : "";
  if (c) bits.push(c + (att ? `, sends ${att}` : ""));
  if (plan.moves.length > 1) {
    const f = simulatePlanText(o, plan.moves, pieces);
    if (f) bits.push(f);
  }
  const extra = { fast: true, book: true, opener: plan.stage.title, opener_name: plan.opener,
    progress: [plan.placed, plan.total], target: plan.targetCells() };
  return makeTDecision({ move: mv, intent, lines, spin, attack: att, pc, plan: [...plan.moves], value: 0,
    note: bits.join("; "), candidates: [[mv, 0, moveLabel(o, mv) + " (opener)"]], work: 1, source: ai.name, extra,
    piece: heldPiece(o, mv.hold), chain: Math.max(0, combo), garbage: att });
}

export function patternDecision(ai: TetrisSearchAI, o: TObs, mv: TMove, what: string, params?: Int32Array): TDecision {
  const [b, lines, spin, att, pc, , combo] = simulate(o, mv, params);
  const hs = heightsOf(b);
  const note = `${what}: towers ${Math.max(...hs.slice(0, 3))} and ${Math.max(...hs.slice(7))} rows, building to ${FW_TARGET}`;
  return makeTDecision({ move: mv, intent: "build", lines, spin, attack: att, pc, plan: [mv], value: 0, note,
    candidates: [[mv, 0, moveLabel(o, mv) + ` (${what})`]], work: 1, source: ai.name, extra: { fast: true, pattern: what },
    piece: heldPiece(o, mv.hold), chain: Math.max(0, combo), garbage: att });
}

export class TetrisSearchAI implements Agent {
  kind = "tsearch";
  game = "tetris" as const;
  name: string;
  think_ms: number;
  delay_frames: number;
  fast_delay_frames: number;
  rng: Rng;
  w: Float64Array;
  follow: obook.Follow;

  constructor(public preset: TPreset, seed?: number | null, weights?: Record<string, number> | null) {
    this.name = `Tetris AI (${preset.label})`;
    this.think_ms = preset.think_ms;
    this.delay_frames = Math.trunc(preset.delay);
    this.rng = new Rng(seed);
    this.w = weightVector({ ...preset.weights, ...(weights || {}) }, preset.style);
    this.fast_delay_frames = preset.fast_delay >= 0 ? Math.trunc(preset.fast_delay) : Math.max(2, Math.floor(preset.delay / 3));
    this.follow = new obook.Follow(preset.book, preset.book_names.length ? preset.book_names : obook.CLASSIC, this.rng);
  }

  set_opener(choice: string) {
    this.follow.setChoice(choice);
  }

  start(obs: TObs, deep = false): TSearchSession {
    return new TSearchSession(this, obs, deep);
  }
}

export function tetrisAI(key: string, seed?: number | null): TetrisSearchAI {
  return new TetrisSearchAI(TPRESETS[key] || TPRESETS.normal, seed);
}
