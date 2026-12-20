/** The Puyo search AI: exact simulation of the visible pairs, beam search over sampled futures and a decision
 * layer that chooses between building, firing, countering, killing and surviving (port of chainbot/ai/search.py). */
import { getHeights, countBlobs, groupSizeAt } from "../puyo/core";
import { W, H, MOVE_X, MOVE_ROT, defaultTiming, linkFrames as tLinkFrames, moveFrames as tMoveFrames, defaultRules, Board } from "../puyo/rules";
import * as sc from "./searchCore";
import { detectForms, OPENER_NAMES } from "./forms";
import { Agent, Session, fallbackDecision } from "./base";
import type { Decision, PuyoObs } from "../types";
import { makeDecision } from "../types";
import { Rng } from "../util/rng";

const ALL_CLEAR_POINTS = 2100;
const LINK_FRAMES = tLinkFrames(defaultTiming());
const MOVE_FRAMES = tMoveFrames(defaultTiming());
const FIRST_STRIKE_MARGIN = 30;
const CROWD_SLACK = 8;
const RESPONSE_DEPTH = 12;
const WAIT_GAIN = 1.0;
const TETRIS_PIECE_FRAMES = 32;
const TETRIS_ATTACK_PER_PIECE = 0.55;
const NUISANCE_PER_LINE = 4;
const VS_TETRIS_WEIGHTS: Record<number, number> = { 4: 4.0, 5: 3000.0, 6: 60.0, 7: 40.0, 8: 0.0, 9: 30.0 };
const VS_TETRIS_PRESET: Partial<Preset> = { garbage_sim: true, absorb_rows: 2, fire_score: 4500, crowd: 50, grow_ratio: 1.2, followup: true };
const MAX_DROP = defaultRules().max_garbage_drop;

function pace(o: PuyoObs): [number, number] {
  return [Math.trunc(o.link_frames || LINK_FRAMES), Math.trunc(o.move_frames || MOVE_FRAMES)];
}

function resolveTurns(o: PuyoObs, chain: number, wait = 0): number {
  const [link, move] = pace(o);
  return Math.trunc(wait + 1 + Math.floor((Math.trunc(chain) * link) / move));
}

export interface Preset {
  key: string;
  label: string;
  about: string;
  lookahead: number;
  width: number;
  depth: number;
  futures: number;
  think_ms: number;
  fire_score: number;
  grow_ratio: number;
  harass: number;
  noise: number;
  blunder: number;
  variety: number;
  counter: boolean;
  kill: boolean;
  crowd: number;
  verify: boolean;
  resp_width: number;
  resp_samples: number;
  garbage_sim: boolean;
  all_clear_value: number;
  absorb_rows: number;
  followup: boolean;
  crush_moves: number;
  crush_garbage: number;
  ac_caution: number;
  harass_min: number;
  harass_max_chain: number;
  openers: string[];
  opener_value: number;
  tetris_defence: boolean;
  risk_aversion: number;
  nn_bot: string;
  nn_weight: number;
  cheat: boolean;
  /** Never fire by choice: build (without popping) as long as some building move survives; fire only when every
   * building move tops out. For single-player practice, where nothing else matters. */
  build_only: boolean;
  /** With build_only: fire the main chain (2+ links) once it is worth more than this fraction of what any building
   * move is expected to keep (averaged over sampled futures, a future that tops out keeping nothing). 0 = off. */
  keep_fire: number;
  /** With build_only: fire the current main chain (2+ links, most of the board's potential) as soon as a placement pops
   * it, now or with the pairs in view, instead of extending it. */
  fire_asap: boolean;
  /** Keep sampling futures until the session is dropped (thinking continuously), instead of stopping at a count. */
  endless: boolean;
}

export function makePreset(o: Partial<Preset> & { key: string; label: string }): Preset {
  return {
    about: "", lookahead: 3, width: 16, depth: 5, futures: 2, think_ms: 120, fire_score: 0, grow_ratio: 1.15, harass: 0,
    noise: 0, blunder: 0, variety: 0, counter: true, kill: true, crowd: 56, verify: false, resp_width: 20,
    resp_samples: 3, garbage_sim: false, all_clear_value: 0, absorb_rows: 0, followup: false, crush_moves: 0,
    crush_garbage: 12, ac_caution: 0, harass_min: 6, harass_max_chain: 3, openers: [], opener_value: 150,
    tetris_defence: false, risk_aversion: 0, nn_bot: "", nn_weight: 0, cheat: false, build_only: false, keep_fire: 0, fire_asap: false, endless: false, ...o,
  };
}

export const PRESETS: Record<string, Preset> = Object.fromEntries([
  makePreset({ key: "beginner", label: "Beginner", about: "Looks one pair ahead, pops whatever it can, makes mistakes.",
    lookahead: 1, width: 4, depth: 1, futures: 0, think_ms: 30, fire_score: 40, noise: 500, blunder: 0.12, counter: false,
    kill: false, crowd: 44 }),
  makePreset({ key: "easy", label: "Easy", about: "Two pairs ahead, fires small chains early.", lookahead: 2, width: 8,
    depth: 2, futures: 0, think_ms: 50, fire_score: 900, noise: 150, blunder: 0.04, kill: false, crowd: 50 }),
  makePreset({ key: "normal", label: "Normal", about: "Sees all three pairs and waits for its moment, but searches shallowly and slips.",
    lookahead: 3, width: 6, depth: 3, futures: 0, think_ms: 80, noise: 600, blunder: 0.08, crowd: 46, verify: true,
    resp_width: 8, resp_samples: 2, garbage_sim: true, tetris_defence: true }),
  makePreset({ key: "hard", label: "Hard", about: "Strong's judgement with a small, quick search.", lookahead: 3, width: 16,
    depth: 6, futures: 3, think_ms: 120, grow_ratio: 1.1, crowd: 60, verify: true, noise: 120, resp_width: 10,
    resp_samples: 2, garbage_sim: true, tetris_defence: true }),
  makePreset({ key: "strong", label: "Strong", about: "Deep search over many futures; builds big and fires on judgement.",
    lookahead: 3, width: 64, depth: 9, futures: 12, think_ms: 500, grow_ratio: 1.08, crowd: 64, verify: true,
    garbage_sim: true, tetris_defence: true }),
  makePreset({ key: "aggressive", label: "Aggressive", about: "Strong search that harasses with quick small chains.",
    lookahead: 3, width: 48, depth: 8, futures: 10, think_ms: 400, fire_score: 9000, harass: 0.8, grow_ratio: 1.25,
    crowd: 52, verify: true, garbage_sim: true, tetris_defence: true }),
  makePreset({ key: "builder", label: "Chain builder", about: "Patient: maximises the main chain and fires only when it must.",
    lookahead: 3, width: 72, depth: 10, futures: 12, think_ms: 600, grow_ratio: 1.04, crowd: 68, verify: true,
    garbage_sim: true, tetris_defence: true }),
  makePreset({ key: "max", label: "Maximum", about: "Widest and deepest search; slow.", lookahead: 3, width: 112,
    depth: 10, futures: 10, think_ms: 900, grow_ratio: 1.08, crowd: 64, verify: true, garbage_sim: true,
    tetris_defence: true }),
  makePreset({ key: "openers", label: "Opener master", about: "Strong's search that opens with a different named form every game: GTR family, Yayoi, Meri, Fron, LLR, Kamaitachi, Kanto and more.",
    lookahead: 3, width: 48, depth: 8, futures: 8, think_ms: 300, grow_ratio: 1.08, crowd: 64, verify: true,
    garbage_sim: true, tetris_defence: true, openers: [...OPENER_NAMES] }),
  makePreset({ key: "cheater", label: "Cheater", about: "Peeks 12 pairs ahead in the real queue (and the opponent's queue) for exact chain planning with no guesswork.",
    lookahead: 12, width: 128, depth: 12, futures: 0, think_ms: 900, grow_ratio: 1.04, crowd: 64, verify: true,
    resp_width: 32, resp_samples: 1, garbage_sim: true, tetris_defence: true, cheat: true }),
].map((p) => [p.key, p]));

/** Single-player presets used by the mobile sim (not listed among the opponents). */
export const SIM_PRESETS: Record<string, Preset> = {
  solo: makePreset({
    ...PRESETS.max, key: "solo", label: "Maximum, solo builder",
    about: "Maximum's search that keeps building as long as the chain can grow and thinks until you move; fires once "
      + "building would cost the chain more than it adds.",
    build_only: true, keep_fire: 0.9, endless: true,
  }),
  solo_asap: makePreset({
    ...PRESETS.max, key: "solo_asap", label: "Maximum, solo, fires at once",
    about: "Maximum's search that thinks until you move and fires its current chain as soon as it can.",
    build_only: true, keep_fire: 0.9, fire_asap: true, endless: true,
  }),
};

/** build_only + keep_fire: a chain of this many links is protected, and a move must keep this share of its score. */
const KEEP_MIN_CHAIN = 4;
const KEEP_RATIO = 0.85;

/** How many futures an endless session samples at most (memory bound, about half an hour of thinking). */
const ENDLESS_FUTURES = 20000;
export const PRESET_ORDER = ["beginner", "easy", "normal", "hard", "strong", "aggressive", "builder", "openers", "max", "cheater"];

export interface Trigger {
  score: number;
  chain: number;
  need: number;
  x: number;
  color: number;
  cells: [number, number][];
  outs: number;
  pair_types: number;
}

/** The group that would start the biggest chain, or null. */
export function findTrigger(board: Board, colors = 4, maxExtra = 3): Trigger | null {
  const s = new sc.Scratch();
  const b = board.slice();
  getHeights(b, s.hs);
  const pot = new Int32Array(sc.N_POT);
  sc.potential(b, s.hs, colors, maxExtra, s, pot);
  const [score, chain, need, x, col] = [pot[0], pot[1], pot[2], pot[3], pot[4]];
  if (score <= 0) return null;
  const h = s.hs[x];
  for (let k = 0; k < need; k++) b[x * H + h + k] = col;
  const n = groupSizeAt(b, x, h, s.grp);
  const cells: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const cx = s.grp[i] >> 4, cy = s.grp[i] & 15;
    if (!(cx === x && cy >= h)) cells.push([cx, cy]);
  }
  const ps = new Int32Array(36);
  const pcn = new Int32Array(36);
  sc.pairFires(board, colors, ps, pcn);
  let outs = 0;
  for (let a = 1; a <= colors; a++) for (let c = a; c <= colors; c++) if (ps[a * 6 + c] >= 0.7 * score) outs += a === c ? 1 : 2;
  return { score, chain, need, x, color: col, cells, outs, pair_types: colors * colors };
}

type Opt = [number, number, number, number]; // move, score, chain, depth

function pairsArray(pairs: [number, number][]): Int8Array {
  const a = new Int8Array(pairs.length * 2);
  pairs.forEach(([x, y], i) => {
    a[2 * i] = x;
    a[2 * i + 1] = y;
  });
  return a;
}

const argmaxBy = <T,>(xs: T[], key: (t: T) => number | number[]): T => {
  let best = xs[0];
  let bk = key(best);
  for (let i = 1; i < xs.length; i++) {
    const k = key(xs[i]);
    if (cmpKey(k, bk) > 0) {
      best = xs[i];
      bk = k;
    }
  }
  return best;
};
const argminBy = <T,>(xs: T[], key: (t: T) => number | number[]): T => {
  let best = xs[0];
  let bk = key(best);
  for (let i = 1; i < xs.length; i++) {
    const k = key(xs[i]);
    if (cmpKey(k, bk) < 0) {
      best = xs[i];
      bk = k;
    }
  }
  return best;
};
function cmpKey(a: number | number[], b: number | number[]): number {
  if (typeof a === "number") return a - (b as number);
  const bb = b as number[];
  for (let i = 0; i < a.length; i++) if (a[i] !== bb[i]) return a[i] - bb[i];
  return 0;
}

const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

export class SearchSession implements Session {
  p: Preset;
  o: PuyoObs;
  rng: Rng;
  wts: Float64Array;
  maxFutures: number;
  stage = 0;
  strata: number[] | null = null;
  resp = new Map<number, number>();
  front: sc.Frontier | null = null;
  frontOk = false;
  futBm = new sc.BeamOut();
  nFut = 0;
  futSum = new Float64Array(22);
  futPot = new Float64Array(22);
  futChain = new Float64Array(22);
  futAdj = new Float64Array(22);
  futFire = new Float64Array(22);
  futVals: Float64Array[] = [];
  futFires: Float64Array[] = [];
  futDead = new Float64Array(22);
  futDeadAll = new Float64Array(22); // futures in which the move tops out
  futKeep = new Float64Array(22); // chain value the move still holds at the end of each future (0 when it tops out)

  futCnt = new Float64Array(22);
  deadline = 0;
  noise: Float64Array;
  blunder: boolean;
  bestD: Decision | null = null;
  board: Board;
  la = 1;
  pairs: Int8Array = new Int8Array(0);
  root!: sc.RootResult;
  hs = new Int32Array(W);
  curPot: [number, number, number] = [0, 0, 0];
  count = 0;
  gdrop: Int32Array | null = null;
  vis = new sc.BeamOut();
  visUrgent: sc.BeamOut | null = null;
  xFire = new Float64Array(22);
  xBest = new Float64Array(22);
  xChain = new Int32Array(22);
  xOuts = new Float64Array(22);
  xOk = false;
  oppNeed = 999;
  oppCounter = 0;
  oppPot: [number, number] = [0, 0];
  scratch = new sc.Scratch();

  constructor(public ai: SearchAI, obs: PuyoObs, deep = false) {
    this.p = ai.preset;
    this.o = obs;
    this.rng = ai.rng;
    this.wts = ai.weights;
    if (this.p.tetris_defence && obs.opp_kind === "tetris") {
      this.p = { ...this.p, ...VS_TETRIS_PRESET };
      const base = sc.defaultWeights();
      this.wts = this.wts.slice();
      for (const [i, v] of Object.entries(VS_TETRIS_WEIGHTS)) if (this.wts[+i] === base[+i]) this.wts[+i] = v;
    }
    this.maxFutures = this.p.depth > this.p.lookahead ? this.p.futures * (deep ? 4 : 1) : 0;
    if (deep && this.p.futures === 0) this.maxFutures = 0;
    if (this.p.endless && this.maxFutures > 0) this.maxFutures = ENDLESS_FUTURES;
    this.noise = new Float64Array(22);
    if (this.p.noise > 0) for (let i = 0; i < 22; i++) this.noise[i] = this.rng.normal(0, this.p.noise);
    this.blunder = this.p.blunder > 0 && this.rng.random() < this.p.blunder;
    this.board = obs.board.slice();
  }

  step(): boolean {
    if (this.stage === 0) {
      this.rootStage();
      this.stage = 1;
      this.bestD = this.decide();
      return this.nFut < this.maxFutures;
    }
    if (this.nFut >= this.maxFutures) return false;
    this.future();
    this.bestD = this.decide();
    return this.nFut < this.maxFutures;
  }

  best(): Decision | null {
    if (this.bestD === null) this.step();
    const d = this.bestD;
    const op = this.ai.opener;
    if (d !== null && op && countBlobs(this.board) < Math.trunc(this.wts[28]) && !d.note.includes("opener"))
      d.note = `opener: ${op}` + (d.note ? `; ${d.note}` : "");
    return d;
  }

  private fdepth(): number {
    let depth = Math.min(this.p.depth, sc.MAX_DEPTH);
    if (this.deadline) depth = Math.max(Math.min(depth, this.deadline), Math.min(3, depth));
    return depth;
  }

  private rootStage() {
    const o = this.o, p = this.p;
    const colors = o.colors;
    const s = this.scratch;
    const cheatPairs = p.cheat ? o.cheat_pairs : null;
    const src = cheatPairs && cheatPairs.length ? cheatPairs : o.pairs;
    const maxLa = cheatPairs && cheatPairs.length ? Math.min(src.length, sc.MAX_DEPTH) : Math.min(src.length, 3);
    this.la = Math.max(1, Math.min(p.lookahead, maxLa));
    this.pairs = pairsArray(src.slice(0, this.la));
    const ca = this.pairs[0], cc = this.pairs[1];
    this.root = sc.rootMoves(this.board, ca, cc, this.wts, colors, s);
    getHeights(this.board, this.hs);
    const wb = this.board.slice();
    const pot = new Int32Array(sc.N_POT);
    sc.evaluate(wb, this.hs.slice(), this.wts, colors, s, pot);
    this.curPot = [pot[0], pot[1], pot[2]];
    this.count = countBlobs(this.board);
    const defMove = Math.max(1, Math.round(pace(o)[1] * 1.25));
    this.gdrop = null;
    if (p.garbage_sim && !o.solo && !o.score_battle && o.incoming_final > 0)
      this.gdrop = sc.garbageSchedule(o.pending_ready, o.incoming_final, o.opp_eta, defMove, MAX_DROP);
    if (!o.solo && !o.score_battle && o.incoming_final > 0 && p.counter)
      this.deadline = o.pending_ready > 0 ? 1 : 1 + Math.floor(o.opp_eta / defMove);
    const visW = Math.max(p.width, this.la > 1 ? 24 : 1);
    const fdepth = this.fdepth();
    const fvis = Math.min(this.la, fdepth);
    let gOk = true;
    if (this.gdrop !== null) for (let d = 0; d < fvis; d++) if (this.gdrop[d] % W !== 0) gOk = false;
    this.frontOk = this.maxFutures > 0 && fvis > 0 && fdepth > fvis && gOk;
    const gd = this.gdrop || sc.NO_GARBAGE;
    if (this.frontOk && fvis === this.la && p.width === visW) {
      this.front = new sc.Frontier(p.width, this.vis);
      sc.beamPrefix(this.board, this.pairs, this.la, this.wts, colors, this.front, gd);
    } else {
      sc.beamSearch(this.board, this.pairs, this.la, visW, this.wts, colors, this.vis, gd);
    }
    this.visUrgent = null;
    if (this.deadline > 1 && this.deadline < this.la) {
      this.visUrgent = new sc.BeamOut();
      sc.beamSearch(this.board, this.pairs.slice(0, 2 * this.deadline), this.deadline, Math.max(p.width, 24), this.wts,
        colors, this.visUrgent, gd);
    }
    this.unseen();
    this.oppNeed = 999;
    this.oppCounter = 0;
    this.oppPot = [0, 0];
    if (!o.solo && !o.score_battle && (p.kill || p.harass > 0) && o.opp_kind === "tetris") {
      this.oppNeed = Math.max(6, Math.trunc(o.opp_room || 0));
      this.oppCounter = Math.trunc(4 * TETRIS_ATTACK_PER_PIECE * NUISANCE_PER_LINE);
    } else if (!o.solo && !o.score_battle && (p.kill || p.harass > 0)) {
      const ob = o.opp_board;
      const ohs = new Int32Array(W);
      getHeights(ob, ohs);
      this.oppNeed = 6 * Math.max(0, 12 - ohs[2]);
      const wb2 = ob.slice();
      sc.evaluate(wb2, ohs, this.wts, colors, s, pot);
      this.oppPot = [pot[0], pot[1]];
      const bm = new sc.BeamOut();
      sc.beamSearch(ob, pairsArray(o.opp_pairs.slice(0, 2)), 2, 8, this.wts, colors, bm);
      this.oppCounter = Math.floor(bm.maxFire() / Math.max(1, o.target_points));
    }
  }

  /** Points of the biggest chain the opponent can be expected to fire within `turns` moves. */
  oppResponse(turns: number): number {
    turns = Math.trunc(Math.max(1, Math.min(turns, RESPONSE_DEPTH)));
    const hit = this.resp.get(turns);
    if (hit !== undefined) return hit;
    const o = this.o;
    if (o.opp_kind === "tetris") {
      const pieces = (turns * pace(o)[1]) / TETRIS_PIECE_FRAMES;
      const best = Math.trunc(pieces * TETRIS_ATTACK_PER_PIECE * NUISANCE_PER_LINE) * Math.max(1, o.target_points);
      this.resp.set(turns, best);
      return best;
    }
    const ob = o.opp_board;
    const oppCheat = this.p.cheat ? o.opp_cheat_pairs : null;
    const known = oppCheat && oppCheat.length ? oppCheat.slice(0, RESPONSE_DEPTH) : o.opp_pairs.slice(0, 3);
    const samples = turns <= known.length ? 1 : Math.max(1, this.p.resp_samples);
    const width = Math.max(4, this.p.resp_width);
    const bm = new sc.BeamOut();
    const oppWts = this.wts.slice();
    oppWts[24] = 0;
    let best = 0;
    for (let k = 0; k < samples; k++) {
      const seq = new Int8Array(turns * 2);
      for (let i = 0; i < turns * 2; i++) seq[i] = this.rng.integers(1, o.colors + 1);
      for (let i = 0; i < Math.min(turns, known.length); i++) {
        seq[2 * i] = known[i][0];
        seq[2 * i + 1] = known[i][1];
      }
      sc.beamSearch(ob, seq, turns, width, oppWts, o.colors, bm);
      best = Math.max(best, bm.maxFire());
    }
    if (o.opp_all_clear && best > 0) best += ALL_CLEAR_POINTS;
    this.resp.set(turns, best);
    return best;
  }

  /** What the first pair nobody can see yet could do, exactly, for each first move. */
  private unseen() {
    this.xOk = false;
    if (this.la < 3 || (this.wts[14] <= 0 && this.wts[15] <= 0)) return;
    const n = this.o.colors;
    const ps = new Int32Array(36);
    const pcn = new Int32Array(36);
    const wb = new Int8Array(W * H);
    const types: [number, number, number][] = [];
    for (let a = 1; a <= n; a++) for (let c = a; c <= n; c++) types.push([a, c, (a === c ? 1 : 2) / (n * n)]);
    for (let m = 0; m < 22; m++) {
      if (!this.root.legal[m] || this.vis.val[m] < -1e17) continue;
      sc.replayPath(this.board, this.pairs, this.vis.path.subarray(m * sc.MAX_DEPTH, (m + 1) * sc.MAX_DEPTH), wb);
      sc.pairFires(wb, n, ps, pcn);
      let best = 0, bestI = 0, ex = 0;
      types.forEach(([a, c, w], i) => {
        const s = ps[a * 6 + c];
        ex += s * w;
        if (s > best) {
          best = s;
          bestI = i;
        }
      });
      this.xFire[m] = ex;
      this.xBest[m] = best;
      this.xChain[m] = pcn[types[bestI][0] * 6 + types[bestI][1]];
      let outs = 0;
      if (best > 0) for (const [a, c, w] of types) if (ps[a * 6 + c] >= Math.max(1, 0.7 * best)) outs += w;
      this.xOuts[m] = outs;
    }
    this.xOk = true;
  }

  private sampleFuture(idx: number, depth: number, vis: number): [Int8Array, Int8Array | null] {
    const o = this.o;
    const seq = new Int8Array(depth * 2);
    seq.set(this.pairs.subarray(0, vis * 2));
    if (depth > vis) {
      for (let i = vis * 2; i < depth * 2; i++) seq[i] = this.rng.integers(1, o.colors + 1);
      if (this.strata === null) this.strata = this.rng.permutation(o.colors * o.colors);
      const k = this.strata[idx % this.strata.length];
      seq[vis * 2] = Math.floor(k / o.colors) + 1;
      seq[vis * 2 + 1] = (k % o.colors) + 1;
    }
    const gperm = this.gdrop === null ? null : Int8Array.from(this.rng.permutation(W));
    return [seq, gperm];
  }

  private recordFuture(bm: sc.BeamOut) {
    const val = bm.val.slice();
    const later = new Float64Array(22);
    for (let m = 0; m < 22; m++) later[m] = bm.fdepth[m] >= 1 ? bm.fire[m] : 0;
    if (this.wts[18] > 0) for (let m = 0; m < 22; m++) if (later[m] > 0) val[m] = Math.max(val[m], this.wts[18] * later[m]);
    for (let m = 0; m < 22; m++) {
      const ok = val[m] > -1e17;
      if (ok) {
        this.futSum[m] += val[m];
        this.futPot[m] += bm.pot[m * 3];
        this.futChain[m] += bm.pot[m * 3 + 1];
        this.futAdj[m] += Math.max(bm.pot[m * 3 + 2], later[m]);
        this.futCnt[m]++;
        if (this.gdrop !== null && val[m] <= sc.DEAD_VAL + 1) this.futDead[m]++;
        if (val[m] <= sc.DEAD_VAL + 1) this.futDeadAll[m]++;
        else this.futKeep[m] += Math.max(bm.pot[m * 3], later[m]);
      }
      this.futFire[m] += later[m];
    }
    this.futVals.push(val);
    this.futFires.push(later);
    this.nFut++;
  }

  private future() {
    const p = this.p, o = this.o;
    const depth = this.fdepth();
    const vis = Math.min(this.la, depth);
    const [seq, gperm] = this.sampleFuture(this.nFut, depth, vis);
    const bm = this.futBm;
    const gd = this.gdrop || sc.NO_GARBAGE;
    const gp = gperm || sc.GPERM;
    if (this.frontOk && depth > vis) {
      if (this.front === null || this.front.depth !== vis) {
        this.front = new sc.Frontier(p.width);
        sc.beamPrefix(this.board, seq.slice(0, vis * 2), vis, this.wts, o.colors, this.front, gd);
      }
      sc.beamResume(this.front, seq, vis, depth, p.width, this.wts, o.colors, bm, gd, gp);
    } else {
      sc.beamSearch(this.board, seq, depth, p.width, this.wts, o.colors, bm, gd, gp);
    }
    this.recordFuture(bm);
  }

  private cands(bval: Float64Array, build: number[]): [number, number, string][] {
    return [...build].sort((a, b) => bval[b] - bval[a]).slice(0, 5)
      .map((m) => [m, bval[m], `col ${MOVE_X[m] + 1} rot ${MOVE_ROT[m]}`] as [number, number, string]);
  }

  private tail(vals: number[], risk: number): number {
    const sorted = [...vals].sort((a, b) => a - b);
    const k = Math.max(1, Math.floor(sorted.length / 3));
    return risk > 0 ? mean(sorted.slice(0, k)) : mean(sorted.slice(sorted.length - k));
  }

  private decide(): Decision {
    const o = this.o, p = this.p;
    const tp = Math.max(1, o.target_points);
    const R = this.root;
    const legal: number[] = [];
    for (let m = 0; m < 22; m++) if (R.legal[m]) legal.push(m);
    if (!legal.length) return fallbackDecision(o, "no legal move");
    let safe = legal.filter((m) => !(R.flags[m] & 1));
    if (!safe.length) safe = legal;
    const work = 1 + this.nFut;
    const source = this.ai.name;
    if (this.blunder) {
      const m = p.noise > 0 ? safe[((Math.trunc(this.noise[0] * 7919) % safe.length) + safe.length) % safe.length] : safe[0];
      return makeDecision({ move: m, intent: "build", note: "careless move", plan: [m], work, source });
    }
    const bonus = o.all_clear ? ALL_CLEAR_POINTS : 0;
    const rs = R.score, rc = R.chain;
    const vis = this.vis;
    const vu = this.visUrgent;
    const now: Opt[] = safe.filter((m) => rc[m] >= 1).map((m) => [m, rs[m] + bonus, rc[m], 0]);
    const later: Opt[] = safe.filter((m) => vis.fire[m] > 0 && vis.fdepth[m] >= 1)
      .map((m) => [m, vis.fire[m] + (rc[m] === 0 ? bonus : 0), vis.fchain[m], vis.fdepth[m]]);
    const urgentLater: Opt[] = vu === null ? [] : safe.filter((m) => vu.fire[m] > 0 && vu.fdepth[m] >= 1)
      .map((m) => [m, vu.fire[m] + (rc[m] === 0 ? bonus : 0), vu.fchain[m], vu.fdepth[m]]);
    const bestNow = now.length ? argmaxBy(now, (t) => t[1]) : null;
    const bestLater = later.length ? argmaxBy(later, (t) => t[1]) : null;

    // building values
    const risk = Math.max(-1, Math.min(1, p.risk_aversion));
    let bval: Float64Array, bpot: Float64Array, bchain: Float64Array, badj: Float64Array;
    if (this.nFut > 0) {
      bval = new Float64Array(22);
      bpot = new Float64Array(22);
      bchain = new Float64Array(22);
      badj = new Float64Array(22);
      for (let m = 0; m < 22; m++) {
        const cnt = Math.max(1, this.futCnt[m]);
        bval[m] = this.futCnt[m] > 0 ? this.futSum[m] / cnt : -1e18;
        bpot[m] = this.futPot[m] / cnt;
        bchain[m] = this.futChain[m] / cnt;
        badj[m] = this.futAdj[m] / cnt;
      }
      if (risk !== 0 && this.nFut >= 2) {
        const a = Math.abs(risk);
        for (let m = 0; m < 22; m++) {
          if (this.futCnt[m] >= 2) {
            const valid = this.futVals.map((v) => v[m]).filter((v) => v > -1e17);
            bval[m] = (1 - a) * bval[m] + a * this.tail(valid, risk);
          }
        }
      }
    } else {
      bval = vis.val.slice();
      if (this.la > 3 && this.wts[18] > 0) {
        for (let m = 0; m < 22; m++) {
          const lf = vis.fdepth[m] >= 1 ? vis.fire[m] : 0;
          if (lf > 0) bval[m] = Math.max(bval[m], this.wts[18] * lf);
        }
      }
      bpot = new Float64Array(22);
      bchain = new Float64Array(22);
      badj = new Float64Array(22);
      for (let m = 0; m < 22; m++) {
        bpot[m] = vis.pot[m * 3];
        bchain[m] = vis.pot[m * 3 + 1];
        badj[m] = Math.max(vis.pot[m * 3 + 2], vis.fdepth[m] >= 1 ? vis.fire[m] : 0);
      }
    }
    for (let m = 0; m < 22; m++) bval[m] += this.noise[m];
    if (this.xOk && this.wts[14] > 0) for (let m = 0; m < 22; m++) bval[m] += this.wts[14] * this.xFire[m];
    let build = safe.filter((m) => rc[m] < 2 && bval[m] > -1e17);
    if (bonus > 0) {
      const clean = build.filter((m) => rc[m] === 0);
      if (clean.length) build = clean;
    }
    let bestBuild: number | null = build.length ? argmaxBy(build, (m) => bval[m]) : null;
    if (p.build_only) {
      // keep building, among the moves that survive most sampled futures
      const deadFrac = (m: number) => this.nFut > 0 ? this.futDeadAll[m] / Math.max(1, this.futCnt[m])
        : vis.val[m] <= sc.DEAD_VAL + 1 ? 1 : 0;
      let pool = build.filter((m) => deadFrac(m) < 0.5);
      // don't break a real chain: only moves that keep most of it (or set up a fire with the pairs in view). Sampled
      // futures know their pairs, so they rebuild a broken chain too easily to be trusted with this.
      if ((p.keep_fire > 0 || p.fire_asap) && this.curPot[1] >= KEEP_MIN_CHAIN && pool.length) {
        const hold = (m: number) => Math.max(R.pot[m * 3], vis.fdepth[m] >= 1 ? vis.fire[m] : 0);
        const held = pool.filter((m) => hold(m) >= KEEP_RATIO * this.curPot[0]);
        if (held.length) pool = held;
        else {
          // every move damages it: limit the damage (and fire below if what pops now is worth more than what is left)
          let most = 0;
          for (const m of pool) most = Math.max(most, hold(m));
          pool = pool.filter((m) => hold(m) >= KEEP_RATIO * most);
        }
      }
      // then prefer moves that pop nothing
      const quiet = pool.filter((m) => rc[m] === 0);
      build = quiet.length ? quiet : pool;
      bestBuild = build.length ? argmaxBy(build, (m) => bval[m]) : null;
    }
    // what each building move is expected to still hold later: the chain it keeps, or 0 where it tops out
    const keep = new Float64Array(22);
    for (let m = 0; m < 22; m++) {
      if (this.nFut > 0) keep[m] = this.futKeep[m] / Math.max(1, this.futCnt[m]);
      else keep[m] = vis.val[m] <= sc.DEAD_VAL + 1 ? 0 : Math.max(bpot[m], vis.fdepth[m] >= 1 ? vis.fire[m] : 0);
    }

    const fire = (opt: Opt, intent: string, note: string): Decision => {
      const [m, s, c, d] = opt;
      let plan: number[];
      if (d > 0) {
        const useU = vu !== null && d < this.deadline && vis.fdepth[m] !== d;
        plan = (useU ? vu! : vis).pathOf(m, true);
        if (!plan.length) plan = [m];
      } else plan = [m];
      return makeDecision({ move: m, intent, chain: c, score: s, garbage: Math.floor(s / tp), plan, value: s,
        note: note + (d > 0 ? ` (fires in ${d + 1} moves)` : ""), work, source, candidates: this.cands(bval, build) });
    };

    const versus = !o.solo && !o.score_battle;
    const inc = versus ? o.incoming_final : 0;
    const fever = !!o.fever;
    let waiting = false;

    // -- stay fire-ready when the opponent is loaded
    let threat = versus ? this.oppPot[0] : 0;
    if (inc > 0 && versus) threat = Math.max(threat, inc * tp);
    if (versus && o.opp_all_clear && p.ac_caution > 0) threat = Math.max(threat, this.oppPot[0] + p.ac_caution * ALL_CLEAR_POINTS);
    if (threat >= 1500 && build.length) {
      const logCap = this.wts[17];
      for (const m of build) {
        let ready = R.pot[m * 3] * (R.pot[m * 3 + 2] <= 1 ? 1.0 : 0.7);
        if (this.xOk && this.wts[15] > 0) {
          const real = Math.max(vis.fdepth[m] >= 1 ? vis.fire[m] : 0, this.xFire[m]);
          ready = Math.max(real, 0.5 * ready);
        }
        let rval = Math.min(ready, 1.25 * threat);
        if (logCap > 0 && rval > logCap) rval = logCap * (1 + Math.log(rval / logCap));
        bval[m] += 0.6 * rval;
      }
      bestBuild = argmaxBy(build, (m) => bval[m]);
    }

    // -- score battle: win outright if a chain reaches the margin
    if (o.score_battle && !o.solo && bestNow !== null) {
      const margin = o.score_margin || 0;
      if (margin && o.score + bestNow[1] - o.opp_score >= margin) return fire(bestNow, "kill", "this chain wins the score battle");
    }

    // -- incoming garbage: counter or survive
    const cInc = o.opp_kind === "tetris" ? Math.trunc(o.pending_ready) : inc;
    if (versus && cInc > 0 && p.counter) {
      const rows = Math.min(5, Math.ceil(cInc / 6));
      const lethal = this.hs[2] + rows >= 12 || cInc >= 30;
      const heavy = cInc >= 12;
      const turns = Math.max(1, this.deadline);
      const absorb = !lethal && rows <= p.absorb_rows && this.hs[2] + rows <= 9;
      if ((lethal || heavy || cInc >= 6) && !absorb) {
        const opts: Opt[] = [...now, ...later.filter((t) => t[3] < turns), ...urgentLater.filter((t) => t[3] < turns)];
        const full = opts.filter((t) => Math.floor(t[1] / tp) >= cInc);
        if (full.length) {
          const small = argminBy(full, (t) => [t[1], t[3]]);
          const big = argmaxBy(full, (t) => [t[1], -t[3]]);
          const keeps = small[3] === 0 && R.pot[small[0] * 3] >= 0.6 * Math.max(1, this.curPot[0]);
          if (keeps && small[1] < 0.5 * big[1] && !lethal)
            return fire(small, "counter", `small chain cancels ${cInc} incoming and keeps the main chain`);
          return fire(big, "counter", `offsets ${cInc} incoming, sends ${Math.max(0, Math.floor(big[1] / tp) - cInc)} back`);
        }
        if (turns > this.la) {
          waiting = true;
          if (this.nFut > 0 && build.length && (lethal || heavy) && this.wts[23] > 0) {
            const expLater = new Float64Array(22);
            for (let m = 0; m < 22; m++) expLater[m] = this.futFire[m] / this.nFut;
            if (risk !== 0 && this.nFut >= 2) {
              const a = Math.abs(risk);
              for (let m = 0; m < 22; m++) expLater[m] = (1 - a) * expLater[m] + a * this.tail(this.futFires.map((f) => f[m]), risk);
            }
            let bestWait = -Infinity;
            for (const m of build) bestWait = Math.max(bestWait, expLater[m]);
            const big = opts.length ? argmaxBy(opts, (t) => [t[1], -t[3]]) : null;
            if (big !== null && Math.floor(big[1] / tp) > 0 && turns <= p.depth && big[1] >= WAIT_GAIN * bestWait)
              return fire(big, lethal ? "survive" : "counter",
                `cannot cancel all ${cInc} incoming; waiting is expected to bring only ${Math.trunc(bestWait).toLocaleString("en-US")} pts before it lands`);
            for (const m of build) bval[m] = expLater[m] + 0.02 * bval[m];
            bestBuild = argmaxBy(build, (m) => bval[m]);
          }
        } else if (opts.length && (lethal || heavy)) {
          const big = argmaxBy(opts, (t) => [t[1], -t[3]]);
          if (Math.floor(big[1] / tp) > 0 && (lethal || Math.floor(big[1] / tp) * 2 >= cInc))
            return fire(big, lethal ? "survive" : "counter", `cannot cancel all ${cInc} incoming; reduces it by ${Math.floor(big[1] / tp)}`);
          if (fever && o.pending_ready > 0 && now.length && this.hs[2] + rows >= 12) {
            const stall = argmaxBy(now, (t) => [R.pot[t[0] * 3], -t[1]]);
            return fire(stall, "survive", `${cInc} incoming would bury us; popping holds it back for another move (Fever rules)`);
          }
        }
        if (lethal && !opts.length && !waiting) {
          const danger = (m: number): number[] => {
            const hs = new Int32Array(W);
            getHeights(R.boards.subarray(m * W * H, (m + 1) * W * H), hs);
            return [hs[2], -R.evalv[m]];
          };
          const m = argminBy(safe, danger);
          return makeDecision({ move: m, intent: "survive", plan: [m], work, source,
            note: `${cInc} incoming and no chain available; keeping the spawn column low` });
        }
      }
    }

    // -- kill (with follow-up: the garbage already on its way to them counts too)
    const pend = versus && p.followup ? Math.trunc(o.opp_pending) : 0;
    if (versus && p.kill && now.length) {
      for (const opt of [...now].sort((a, b) => b[1] - a[1])) {
        const net = Math.floor(opt[1] / tp) - inc;
        if (net <= 0) break;
        const tail = pend ? ` on top of the ${pend} already coming` : "";
        if (this.wts[21] > 0) {
          const turns = resolveTurns(o, opt[2]);
          const resp = Math.floor(this.oppResponse(turns) / tp);
          if (net + pend - resp >= this.oppNeed)
            return fire(opt, "kill", `${net} garbage${tail}; in the ${turns} moves it takes to resolve, their best answer is about ${resp}`);
          break;
        }
        if (net + pend - this.oppCounter >= this.oppNeed)
          return fire(opt, "kill", `${net} garbage${tail} buries the opponent (they can cancel about ${this.oppCounter})`);
        const answer = Math.max(this.oppCounter, Math.floor(this.oppPot[0] / tp));
        if (net >= 18 && net + pend - answer >= this.oppNeed)
          return fire(opt, "kill", `${net} garbage${tail}; even their best chain (${answer}) leaves them buried`);
        break;
      }
    }

    // -- all clear
    if (!p.build_only && p.all_clear_value > 0 && now.length && !(inc > 0 && this.hs[2] + Math.min(5, Math.ceil(inc / 6)) >= 12)) {
      const acs = now.filter((t) => R.flags[t[0]] & 2 && t[2] >= 2);
      if (acs.length) return fire(argmaxBy(acs, (t) => t[1]), "fire", "clears the whole field (all clear)");
    }

    // -- early crush
    if (versus && p.crush_moves > 0 && o.move_no < p.crush_moves && now.length) {
      let their = Math.max(this.oppCounter, Math.floor(this.oppPot[0] / tp));
      for (const opt of [...now].sort((a, b) => b[1] - a[1])) {
        const g = Math.floor(opt[1] / tp) - inc;
        if (opt[2] >= 2 && g >= p.crush_garbage && g - their >= 0.5 * this.oppNeed)
          their = Math.max(their, Math.floor(this.oppResponse(resolveTurns(o, opt[2])) / tp));
        if (opt[2] >= 2 && g >= p.crush_garbage && g - their >= 0.5 * this.oppNeed)
          return fire(opt, "harass", `early crush: ${opt[2]}-chain sends ${g} before they can answer (their best about ${their})`);
        break;
      }
    }

    // -- firing first
    const verify = versus && p.verify && this.wts[21] > 0 && this.oppNeed < 999;
    const mayFire = (opt: Opt) => {
      if (!verify) return true;
      const turns = resolveTurns(o, opt[2]);
      const resp = Math.floor(Math.trunc(this.wts[22] * this.oppResponse(turns)) / tp);
      return Math.floor(opt[1] / tp) - inc - resp >= Math.min(this.oppNeed, FIRST_STRIKE_MARGIN);
    };

    // -- crowded board
    const hard = this.hs[2] >= 10 || bestBuild === null;
    const crowded = hard || this.count >= p.crowd;
    if (!p.build_only && crowded && !(waiting && bestBuild !== null && this.hs[2] < 11)) {
      let cand: Opt | null = null;
      if (bestNow !== null && (bestLater === null || bestNow[1] >= 0.7 * bestLater[1] || this.hs[2] >= 10)) cand = bestNow;
      else if (bestLater !== null) cand = bestLater;
      if (cand !== null && (cand[2] >= 2 || bestBuild === null || this.hs[2] >= 10)) {
        if (hard || this.count >= p.crowd + CROWD_SLACK || mayFire(cand)) return fire(cand, "fire", "board is crowded");
      }
    }

    // -- big enough, or cannot realistically grow
    if (p.build_only) {
      if (p.fire_asap) {
        // fire the chain the board holds now, as soon as it pops (with this pair, else along the pairs in view)
        const full = Math.max(1, KEEP_RATIO * this.curPot[0]);
        if (bestNow !== null && bestNow[2] >= 2 && bestNow[1] >= full && (bestLater === null || bestNow[1] >= KEEP_RATIO * bestLater[1]))
          return fire(bestNow, "fire", "fires the chain as soon as it can");
        if (bestLater !== null && bestLater[2] >= 2 && bestLater[1] >= full) return fire(bestLater, "fire", "fires the chain as soon as it can");
      }
      // build as high as it can, but fire before building costs the chain more than it adds
      if (p.keep_fire > 0 && bestNow !== null && bestNow[2] >= 2 && bestBuild !== null) {
        let expKeep = 0;
        for (const m of build) expKeep = Math.max(expKeep, keep[m]);
        if (bestNow[1] >= p.keep_fire * expKeep)
          return fire(bestNow, "fire", `building would lose the chain (keeps ${Math.trunc(expKeep).toLocaleString("en-US")} pts at best)`);
      }
    } else if (waiting) {
      // keep extending
    } else if (bestNow !== null && bestNow[2] >= 2) {
      if (p.fire_score && bestNow[1] >= p.fire_score && mayFire(bestNow)) return fire(bestNow, "fire", "chain is big enough for this style");
      const grow = this.wts[11] > 0 ? badj : bpot;
      let expPot = 0;
      for (const m of build) expPot = Math.max(expPot, grow[m]);
      const needCount = this.nFut > 0 || this.la > 3 ? 30 : 42;
      if (!p.fire_score && this.count >= needCount && bestNow[1] >= 1000 && bestNow[1] * p.grow_ratio >= expPot && mayFire(bestNow))
        return fire(bestNow, "fire", `chain cannot grow much more (expected ${Math.trunc(expPot).toLocaleString("en-US")} pts)`);
    } else if (p.fire_score && bestNow !== null && bestNow[1] >= p.fire_score) {
      return fire(bestNow, "fire", "pops what it can");
    }

    // -- harassment
    const pressing = pend >= 12 && this.oppNeed - pend <= 30;
    if (versus && (p.harass > 0 || pressing) && now.length) {
      for (const opt of [...now].sort((a, b) => b[1] - a[1])) {
        const [m, s, c] = opt;
        const g = Math.floor(s / tp);
        if (c < 2 || c > p.harass_max_chain || g < p.harass_min) continue;
        const keeps = R.pot[m * 3] >= 0.85 * Math.max(1, this.curPot[0]) && this.curPot[0] > 0;
        const roll = p.noise > 0 ? this.noise[1] : this.rng.random();
        if (keeps && g > this.oppCounter && (pressing || roll < p.harass)) {
          const why = pressing ? `follow-up: ${c}-chain adds ${g} to the ${pend} already falling on them`
            : `quick ${c}-chain sends ${g} without spending the main chain`;
          return fire(opt, "harass", why);
        }
        break;
      }
    }

    // -- build
    if (bestBuild === null) {
      if (p.build_only) {
        // forced: the bigger of popping now and the fire set up with the pairs in view
        const cand = bestNow !== null && (bestLater === null || bestNow[1] >= bestLater[1]) ? bestNow : bestLater;
        if (cand !== null) return fire(cand, "fire", "every building move tops out");
      } else if (bestNow !== null) return fire(bestNow, "fire", "no safe building move");
      const m = argmaxBy(safe, (mm) => R.evalv[mm]);
      return makeDecision({ move: m, intent: "survive", plan: [m], work, source, note: "no good move" });
    }
    let m = bestBuild;
    if (p.variety > 0 && build.length > 1) {
      const top = bval[m];
      const near = build.filter((mm) => bval[mm] >= top - Math.abs(top) * p.variety);
      if (near.length > 1) m = near[this.rng.integers(near.length)];
    }
    let plan = vis.pathOf(m);
    if (!plan.length) plan = [m];
    const ch = Math.round(bchain[m]);
    const need = R.pot[m * 3 + 2];
    let note = `potential now ${R.pot[m * 3 + 1]}-chain (${R.pot[m * 3].toLocaleString("en-US")} pts`;
    note += R.pot[m * 3] > 0 ? `, ${need} blob${need !== 1 ? "s" : ""} away)` : ")";
    if (this.nFut > 0) note += `; expects a ${ch}-chain over ${this.nFut} sampled futures`;
    else if (this.la > 3) note += `; peeking ${this.la} pairs ahead`;
    if (this.xOk && this.xChain[m] >= 2) {
      const total = o.colors * o.colors;
      note += `; after the visible pairs ${Math.round(this.xOuts[m] * total)} of ${total} unseen pairs fire the ${this.xChain[m]}-chain`;
    }
    const shapes = detectForms(R.boards.subarray(m * W * H, (m + 1) * W * H));
    if (shapes.length) note += "; shape: " + shapes.join(", ");
    if (waiting) note += `; ${inc} incoming, extending the chain while theirs resolves`;
    else if (inc > 0) note += `; ${inc} incoming accepted`;
    return makeDecision({ move: m, intent: "build", chain: ch, score: Math.trunc(bpot[m]), garbage: Math.floor(Math.trunc(bpot[m]) / tp),
      plan, value: bval[m], note, work, source, candidates: this.cands(bval, build) });
  }
}

export class SearchAI implements Agent {
  kind = "search";
  game = "puyo" as const;
  name: string;
  think_ms: number;
  rng: Rng;
  weights: Float64Array;
  opener: string | null = null;

  constructor(public preset: Preset, seed?: number | null, weights?: ArrayLike<number> | null) {
    this.name = `Search AI (${preset.label})`;
    this.think_ms = preset.think_ms;
    this.rng = new Rng(seed);
    this.weights = weights ? Float64Array.from(weights) : sc.defaultWeights();
    if (preset.all_clear_value > 0) this.weights[25] = preset.all_clear_value;
    const names = (preset.openers || []).filter((n) => OPENER_NAMES.includes(n));
    if (names.length && preset.opener_value > 0) {
      this.opener = names[this.rng.integers(names.length)];
      this.weights[26] = preset.opener_value;
      this.weights[27] = OPENER_NAMES.indexOf(this.opener);
    }
  }

  start(obs: PuyoObs, deep = false): SearchSession {
    return new SearchSession(this, obs, deep);
  }
}

export function searchAI(key: string, seed?: number | null): SearchAI {
  return new SearchAI(PRESETS[key] || PRESETS.normal, seed);
}
