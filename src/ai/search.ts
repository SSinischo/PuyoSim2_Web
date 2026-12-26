/** The Puyo search AI: exact simulation of the visible pairs, beam search over sampled futures and a decision layer that
 * chooses between building, firing, countering, killing and surviving (port of chainbot/ai/search.py; the options for
 * single-player practice are the web version's own). The searches run in the kernel (kernel.ts). */
import { getHeights, countBlobs, gravity, place, resolve } from "../puyo/core";
import { W, H, MOVE_X, MOVE_ROT, defaultTiming, linkFrames as tLinkFrames, moveFrames as tMoveFrames, defaultRules, Board } from "../puyo/rules";
import { PuyoKernel, BeamOut, RootResult, MAX_DEPTH } from "./kernel";
import { Preset, RULES, VS_PUYO, VS_TETRIS, VS_TETRIS_PRESET, VS_TETRIS_TUNED, W_ALL_CLEAR, W_FAT_LINKS, W_FIRST_UNSEEN,
  W_FUTURE_FIRE, W_LOG_ABOVE, W_OPENER, W_OPENER_END, W_OPENER_ID, presetWeights } from "./presets";
import { roundEven, thisMove } from "./levels";
import { detectForms, OPENER_NAMES } from "./forms";
import { Agent, Session, fallbackDecision } from "./base";
import type { Decision, PuyoObs } from "../types";
import { makeDecision } from "../types";
import { Rng } from "../util/rng";

const ALL_CLEAR_POINTS = 2100;
/** Value of a line that the incoming garbage buries: far below any real field, but finite, so that averaging over sampled
 * futures says how often a move dies. (The kernel's own constant.) */
const DEAD_VAL = -60000;
// The match's pace decides how many pairs the opponent places while a chain resolves or before garbage lands; these
// defaults serve observations without it
const LINK_FRAMES = tLinkFrames(defaultTiming());
const MOVE_FRAMES = tMoveFrames(defaultTiming());
const MAX_DROP = defaultRules().max_garbage_drop;

/** [frames per chain link, frames per placement] of the match an observation comes from. */
function pace(o: PuyoObs): [number, number] {
  return [Math.trunc(o.link_frames || LINK_FRAMES), Math.trunc(o.move_frames || MOVE_FRAMES)];
}

/** Placements the opponent makes before a chain fired now has resolved and its garbage could fall: the one it is fired
 * on, plus those during its links. */
function resolveTurns(o: PuyoObs, chain: number): number {
  const [link, move] = pace(o);
  return 1 + Math.floor((chain * link) / move);
}

/** A field as it stands once its running chain is over. An observation shows the opponent's in the middle of it, with
 * groups about to pop and blobs in the air, while the garbage it makes is already in incoming_final. */
function afterChain(board: Board): Board {
  const b = board.slice();
  const fall = new Int8Array(W * H);
  gravity(b, fall);
  resolve(b, new Int8Array(W * H), fall, new Int32Array(4), 0);
  return b;
}

/** Garbage falling after each of the next placements: what is ready falls after the next one (at most maxDrop per
 * placement); the rest becomes ready when the opponent's chain ends, etaFrames from now, and falls after the placement
 * that follows. */
export function garbageSchedule(ready: number, incoming: number, etaFrames: number, moveFrames: number, maxDrop: number): Int32Array {
  const g = new Int32Array(MAX_DEPTH);
  ready = Math.max(0, Math.trunc(ready));
  let rest = Math.max(0, Math.trunc(incoming) - ready);
  const land = rest > 0 ? Math.floor(Math.trunc(etaFrames) / Math.max(1, Math.trunc(moveFrames))) : 0;
  for (let d = 0; d < MAX_DEPTH; d++) {
    if (d >= land && rest > 0) {
      ready += rest;
      rest = 0;
    }
    g[d] = Math.min(ready, maxDrop);
    ready -= g[d];
  }
  return g;
}

/** A chain that can be fired: move, points, links, placements to wait. */
type Opt = [m: number, score: number, chain: number, depth: number];

const flat = (pairs: [number, number][]) => Int8Array.from(pairs.flat());
const points = (v: number) => Math.trunc(v).toLocaleString("en-US");

/** The first element with the largest key (keys are compared entry by entry). */
function maxBy<T>(xs: T[], key: (t: T) => number[]): T {
  let best = xs[0];
  let bk = key(best);
  for (const x of xs) {
    const k = key(x);
    const i = k.findIndex((v, j) => v !== bk[j]);
    if (i >= 0 && k[i] > bk[i]) [best, bk] = [x, k];
  }
  return best;
}

/** build_only + keep_fire: a chain of this many links is protected, and a move must keep this share of its score. */
const KEEP_MIN_CHAIN = 4;
const KEEP_RATIO = 0.85;
/** How many futures an endless session samples at most (about 20 minutes of thinking, for a page left open). */
const ENDLESS_FUTURES = 200000;

export class SearchSession implements Session {
  p: Preset;
  private rng: Rng;
  private wts: Float64Array;
  private board: Board;
  private vsTetris: boolean;
  private maxFutures: number;
  private noise = new Float64Array(22);
  private blunder: boolean;
  private poke: number; // one roll per placement: harass or not
  private looked = false;
  private bestD: Decision | null = null;
  // what the visible pairs say
  private la = 1; // pairs this AI knows for certain
  private depth = 1; // placements a sampled future is searched to
  private deadline = 0; // moves left before the garbage on its way lands (0 = none)
  private pairs!: Int8Array;
  private root!: RootResult;
  private hs = new Int32Array(W);
  private curPot!: Int32Array;
  private count = 0;
  private gdrop: Int32Array | null = null;
  private stored = 0; // garbage a Tetris player has not sent yet
  private vis!: BeamOut;
  private visUrgent: BeamOut | null = null;
  private frontOk = false;
  private oppNeed = 999;
  private oppCounter = 0;
  private oppPot = 0;
  private oppAfter: Board | null = null;
  private resp = new Map<number, number>();
  // the first pair nobody can see yet, per first move: expected points of the best chain it fires, links of the biggest
  // one and the share of pairs that fire (most of) it
  private xOk = false;
  private xFire = new Float64Array(22);
  private xChain = new Int32Array(22);
  private xOuts = new Float64Array(22);
  // sums over the sampled futures, per first move
  private nFut = 0;
  private strata: number[] | null = null;
  private futSum = new Float64Array(22);
  private futPot = new Float64Array(22);
  private futChain = new Float64Array(22);
  private futAdj = new Float64Array(22);
  private futFire = new Float64Array(22);
  private futCnt = new Float64Array(22);
  private futVals: Float64Array[] = []; // every future's, for risk_aversion
  private futFires: Float64Array[] = [];
  private futDead = new Float64Array(22); // build_only: futures in which the move tops out
  private futKeep = new Float64Array(22); // ... and the chain it still holds at the end of the others

  constructor(public ai: SearchAI, public o: PuyoObs, deep = false) {
    this.rng = ai.rng;
    this.p = thisMove(ai.preset, this.rng);
    this.wts = ai.weights;
    this.board = o.board.slice();
    this.vsTetris = o.opp_kind === "tetris";
    if (this.p.tetris_defence && this.vsTetris) {
      this.p = { ...this.p, ...VS_TETRIS_PRESET };
      this.judgeBy(VS_TETRIS_TUNED, VS_TETRIS);
    } else if (!(this.vsTetris || o.solo || o.score_battle)) this.judgeBy(VS_PUYO);
    this.maxFutures = this.p.depth > this.p.lookahead ? this.p.futures * (deep ? 4 : 1) : 0;
    if (this.p.endless && this.maxFutures > 0) this.maxFutures = ENDLESS_FUTURES;
    if (this.p.noise > 0) for (let i = 0; i < 22; i++) this.noise[i] = this.rng.normal(0, this.p.noise);
    this.blunder = this.p.blunder > 0 && this.rng.random() < this.p.blunder;
    this.poke = this.p.harass > 0 ? this.rng.random() : 1;
  }

  /** The evaluation weights for this opponent, except where a personality has its own. */
  private judgeBy(tuned: Record<string, number>, everyLevel: Record<string, number> = {}) {
    const start = presetWeights(this.p);
    const want = presetWeights(this.p, tuned);
    for (const [i, v] of Object.entries(everyLevel)) want[+i] = v;
    this.wts = this.wts.map((v, i) => (v === start[i] ? want[i] : v));
  }

  step(): boolean {
    if (!this.looked) {
      this.look();
      this.looked = true;
      this.bestD = null;
    } else if (this.nFut < this.maxFutures) {
      this.future();
      this.bestD = null; // best() decides from everything searched so far
    }
    return this.nFut < this.maxFutures;
  }

  best(): Decision {
    if (!this.looked) this.step();
    if (this.bestD === null) {
      const d = (this.bestD = this.decide());
      const op = this.ai.opener;
      if (op && countBlobs(this.board) < Math.trunc(this.wts[W_OPENER_END]) && !d.note.includes("opener"))
        d.note = `opener: ${op}` + (d.note ? `; ${d.note}` : "");
    }
    return this.bestD;
  }

  // ------------------------------------------------------------------ work
  private look() {
    const { o, p, wts } = this;
    const k = this.ai.kernel;
    const colors = o.colors;
    const cheat = p.cheat && o.cheat_pairs?.length ? o.cheat_pairs : null;
    const src = cheat || o.pairs;
    this.la = Math.max(1, Math.min(p.lookahead, src.length, cheat ? MAX_DEPTH : 3));
    this.pairs = flat(src.slice(0, this.la));
    this.root = k.root(this.board, this.pairs[0], this.pairs[1], wts, colors);
    getHeights(this.board, this.hs);
    this.curPot = k.evaluate(this.board, wts, colors)[1];
    this.count = countBlobs(this.board);
    const versus = !o.solo && !o.score_battle;
    // The incoming garbage, placement by placement, if the searched boards should receive it. A move is taken to be 1.25x
    // its nominal length (actual turns average ~60 frames vs 48), so as never to overestimate how many are left
    const defMove = Math.max(1, roundEven(pace(o)[1] * 1.25));
    if (p.garbage_sim && versus && o.incoming_final > 0) {
      if (this.vsTetris) {
        this.stored = Math.trunc(o.incoming_final - o.pending);
        this.gdrop = garbageSchedule(o.pending, o.incoming_final, 1, 1, MAX_DROP);
      } else this.gdrop = garbageSchedule(o.pending_ready, o.incoming_final, o.opp_eta, defMove, MAX_DROP);
    }
    if (versus && o.incoming_final > 0 && p.counter)
      this.deadline = o.pending_ready > 0 ? 1 : 1 + Math.floor(o.opp_eta / defMove);
    // The sampled futures end when that garbage lands if it lands after the visible pairs, because they then tell what can
    // be fired in time (decide). Garbage landing sooner just falls on the searched boards
    this.depth = Math.min(p.depth, MAX_DEPTH);
    if (this.deadline > this.la) this.depth = Math.min(this.depth, this.deadline);
    // The visible pairs, exactly. The sampled futures go on from there, unless garbage lands at random, in place or time,
    // on the way
    const visW = Math.max(p.width, this.la > 1 ? 24 : 1);
    const fvis = Math.min(this.la, this.depth);
    this.frontOk = this.maxFutures > 0 && fvis > 0 && this.depth > fvis && this.stored <= 0
      && (this.gdrop === null || this.gdrop.subarray(0, fvis).every((n) => n % W === 0));
    const goOn = this.frontOk && fvis === this.la && p.width === visW;
    this.vis = k.search(this.board, this.pairs, this.la, visW, wts, colors, this.gdrop, null, goOn ? this : null);
    // if garbage lands before the last visible pair, also find counters that fire in time (a bigger chain at the last
    // pair would otherwise hide one that fires sooner)
    if (this.deadline > 1 && this.deadline < this.la)
      this.visUrgent = k.search(this.board, this.pairs, this.deadline, Math.max(p.width, 24), wts, colors, this.gdrop);
    this.unseen();
    if (!versus || !(p.kill || p.harass > 0)) return;
    if (this.vsTetris) {
      // no Puyo field to read: the nuisance that tops them out comes from the room left in their field; what they can
      // answer quickly is what a few pieces of line clears cancel
      this.oppNeed = Math.max(6, Math.trunc(o.opp_room || 0));
      this.oppCounter = Math.trunc(4 * RULES.TETRIS_ATTACK_PER_PIECE * RULES.NUISANCE_PER_LINE);
    } else {
      const ob = this.oppField();
      const ohs = new Int32Array(W);
      getHeights(ob, ohs);
      this.oppNeed = 6 * Math.max(0, 12 - ohs[2]);
      this.oppPot = k.evaluate(ob, wts, colors)[1][0];
      const bm = k.search(ob, flat(o.opp_pairs.slice(0, 2)), 2, 8, wts, colors);
      this.oppCounter = Math.floor(bm.maxFire() / Math.max(1, o.target_points));
    }
  }

  private oppField(): Board {
    return (this.oppAfter ??= afterChain(this.o.opp_board));
  }

  /** Points of the biggest chain the opponent can be expected to fire within `turns` moves. A chain takes time to resolve,
   * and they keep building until its garbage lands: their field is searched with the pairs they can see followed by
   * sampled ones; the largest result counts, because underestimating the answer loses the game. */
  private oppResponse(turns: number): number {
    turns = Math.trunc(Math.max(1, Math.min(turns, RULES.RESPONSE_DEPTH)));
    const hit = this.resp.get(turns);
    if (hit !== undefined) return hit;
    const { o, p } = this;
    let best = 0;
    if (this.vsTetris) {
      // a falling-block player keeps clearing while the chain resolves; its attack cancels ours
      const pieces = (turns * pace(o)[1]) / RULES.TETRIS_PIECE_FRAMES;
      best = Math.trunc(pieces * RULES.TETRIS_ANSWER_PER_PIECE * RULES.NUISANCE_PER_LINE) * Math.max(1, o.target_points);
    } else {
      const known = p.cheat && o.opp_cheat_pairs?.length ? o.opp_cheat_pairs.slice(0, RULES.RESPONSE_DEPTH) : o.opp_pairs.slice(0, 3);
      const samples = turns <= known.length ? 1 : Math.max(1, p.resp_samples);
      const oppWts = this.wts.slice();
      oppWts[W_FAT_LINKS] = 0;
      for (let k = 0; k < samples; k++) {
        const seq = new Int8Array(turns * 2);
        for (let i = 0; i < seq.length; i++) seq[i] = this.rng.integers(1, o.colors + 1);
        seq.set(flat(known.slice(0, turns)));
        best = Math.max(best, this.ai.kernel.search(this.oppField(), seq, turns, Math.max(4, p.resp_width), oppWts, o.colors).maxFire());
      }
      if (o.opp_all_clear && best > 0) best += ALL_CLEAR_POINTS;
    }
    this.resp.set(turns, best);
    return best;
  }

  /** What the first pair nobody can see yet could do, exactly, for each first move: its best line through the visible
   * pairs is replayed, and on the field it leaves every pair is tried in every placement. A chain only one specific pair
   * can start scores low here. */
  private unseen() {
    if (this.la < 3) return;
    const n = this.o.colors;
    const hs = new Int32Array(W), info = new Int32Array(4);
    const mark = new Int8Array(W * H), fall = new Int8Array(W * H);
    for (let m = 0; m < 22; m++) {
      if (!this.root.legal[m] || this.vis.val[m] < -1e17) continue;
      const b = this.board.slice();
      this.vis.pathOf(m).forEach((mv, d) => {
        getHeights(b, hs);
        place(b, hs, MOVE_X[mv], MOVE_ROT[mv], this.pairs[2 * d], this.pairs[2 * d + 1]);
        resolve(b, mark, fall, info, 0);
      });
      const [score, chain] = this.ai.kernel.pairFires(b, n);
      let best = 0;
      this.xChain[m] = chain[7]; // (the pair 1-1, if none fires)
      for (let i = 0; i < 36; i++) {
        this.xFire[m] += (score[i] * (i % 7 ? 2 : 1)) / (n * n); // two different colours come up twice as often
        if (score[i] > best) {
          best = score[i];
          this.xChain[m] = chain[i];
        }
      }
      if (best > 0) for (let i = 0; i < 36; i++) if (score[i] >= Math.max(1, 0.7 * best)) this.xOuts[m] += (i % 7 ? 2 : 1) / (n * n);
    }
    this.xOk = true;
  }

  /** Search one more sampled future. */
  private future() {
    const { o, p, wts, depth } = this;
    const k = this.ai.kernel;
    const vis = Math.min(this.la, depth);
    const seq = new Int8Array(depth * 2);
    seq.set(this.pairs.subarray(0, vis * 2));
    if (depth > vis) {
      for (let i = vis * 2; i < depth * 2; i++) seq[i] = this.rng.integers(1, o.colors + 1);
      // the first unseen pair is stratified: successive futures walk through every pair type
      this.strata ??= this.rng.permutation(o.colors * o.colors);
      const t = this.strata[this.nFut % this.strata.length];
      seq[vis * 2] = Math.floor(t / o.colors) + 1;
      seq[vis * 2 + 1] = (t % o.colors) + 1;
    }
    let gdrop = this.gdrop;
    if (this.stored > 0) {
      // An attack a Tetris player has sent falls after our next placement; one still stored on their side goes out when
      // their combo ends: the chances that it falls after the 2nd, 3rd or 4th placement
      const [second, third] = RULES.STORED_FALLS;
      const r = this.rng.random();
      gdrop = garbageSchedule(o.pending, o.incoming_final, r < second ? 1 : r < second + third ? 2 : 3, 1, MAX_DROP);
    }
    const gperm = gdrop === null ? null : this.rng.permutation(W);
    let bm: BeamOut;
    if (this.frontOk) {
      if (k.owner !== this) k.search(this.board, this.pairs, vis, p.width, wts, o.colors, this.gdrop, null, this);
      bm = k.resume(seq, vis, depth, p.width, wts, o.colors, gdrop, gperm);
    } else bm = k.search(this.board, seq, depth, p.width, wts, o.colors, gdrop, gperm);

    // A future is worth what its best line leaves standing, or the chain it manages to fire on the way if that is more:
    // chains whose trigger colour does not turn up fire in fewer futures
    const val = bm.val;
    const later = Float64Array.from(bm.fire, (f, m) => (bm.fdepth[m] >= 1 ? f : 0));
    for (let m = 0; m < 22; m++) {
      if (wts[W_FUTURE_FIRE] > 0 && later[m] > 0) val[m] = Math.max(val[m], wts[W_FUTURE_FIRE] * later[m]);
      this.futFire[m] += later[m];
      if (!(val[m] > -1e17)) continue;
      this.futSum[m] += val[m];
      this.futPot[m] += bm.pot[m * 3];
      this.futChain[m] += bm.pot[m * 3 + 1];
      this.futAdj[m] += Math.max(bm.pot[m * 3 + 2], later[m]);
      this.futCnt[m]++;
      if (val[m] <= DEAD_VAL + 1) this.futDead[m]++;
      else this.futKeep[m] += Math.max(bm.pot[m * 3], later[m]);
    }
    if (p.risk_aversion !== 0) {
      this.futVals.push(val);
      this.futFires.push(later);
    }
    this.nFut++;
  }

  // ------------------------------------------------------------------ decision
  /** (1 - |risk|) of a mean over the futures plus |risk| of the mean of its worst (risk > 0) or best third. */
  private blendTail(mean: number, vals: number[], risk: number): number {
    const k = Math.max(1, Math.floor(vals.length / 3));
    const sorted = [...vals].sort((a, b) => (risk > 0 ? a - b : b - a));
    const tail = sorted.slice(0, k).reduce((s, v) => s + v, 0) / k;
    return (1 - Math.abs(risk)) * mean + Math.abs(risk) * tail;
  }

  private decide(): Decision {
    const { o, p, vis, nFut } = this;
    const R = this.root;
    const tp = Math.max(1, o.target_points);
    const work = 1 + nFut, source = this.ai.name;
    const legal = Array.from({ length: 22 }, (_, m) => m).filter((m) => R.legal[m]);
    if (!legal.length) return fallbackDecision(o, "no legal move");
    let safe = legal.filter((m) => !(R.flags[m] & 1));
    if (!safe.length) safe = legal;
    if (this.blunder) {
      const r = Math.trunc(this.noise[0] * 7919) % safe.length;
      const m = safe[p.noise > 0 ? (r + safe.length) % safe.length : 0];
      return makeDecision({ move: m, note: "careless move", plan: [m], work, source });
    }

    const bonus = o.all_clear ? ALL_CLEAR_POINTS : 0;
    const rc = R.chain;
    const vu = this.visUrgent;
    const fires = (b: BeamOut): Opt[] => safe.filter((m) => b.fire[m] > 0 && b.fdepth[m] >= 1)
      .map((m) => [m, b.fire[m] + (rc[m] === 0 ? bonus : 0), b.fchain[m], b.fdepth[m]]);
    const now: Opt[] = safe.filter((m) => rc[m] >= 1).map((m) => [m, R.score[m] + bonus, rc[m], 0]);
    const later = fires(vis);
    const bestNow = now.length ? maxBy(now, (t) => [t[1]]) : null;
    const bestLater = later.length ? maxBy(later, (t) => [t[1]]) : null;
    /** What a line fires with the visible pairs after this one. */
    const visFire = (m: number) => (vis.fdepth[m] >= 1 ? vis.fire[m] : 0);

    // building values
    const risk = Math.max(-1, Math.min(1, p.risk_aversion));
    const bval = new Float64Array(22), bpot = new Float64Array(22), bchain = new Float64Array(22), badj = new Float64Array(22);
    for (let m = 0; m < 22; m++) {
      if (nFut > 0) {
        const cnt = Math.max(1, this.futCnt[m]);
        bval[m] = this.futCnt[m] > 0 ? this.futSum[m] / cnt : -1e18;
        if (risk !== 0 && this.futCnt[m] >= 2) bval[m] = this.blendTail(bval[m], this.futVals.map((v) => v[m]).filter((v) => v > -1e17), risk);
        bpot[m] = this.futPot[m] / cnt;
        bchain[m] = this.futChain[m] / cnt;
        badj[m] = this.futAdj[m] / cnt;
      } else {
        bval[m] = vis.val[m];
        if (this.la > 3 && this.wts[W_FUTURE_FIRE] > 0 && visFire(m) > 0) bval[m] = Math.max(bval[m], this.wts[W_FUTURE_FIRE] * visFire(m));
        bpot[m] = vis.pot[m * 3];
        bchain[m] = vis.pot[m * 3 + 1];
        badj[m] = Math.max(vis.pot[m * 3 + 2], visFire(m));
      }
      bval[m] += this.noise[m];
      // a chain that many of the unseen pairs can fire is worth more than one waiting for a single pair type
      if (this.xOk) bval[m] += this.wts[W_FIRST_UNSEEN] * this.xFire[m];
    }
    let build = safe.filter((m) => rc[m] < 2 && bval[m] > -1e17);
    // do not accidentally spend an all-clear bonus on a 1-chain building move
    if (bonus > 0 && build.some((m) => rc[m] === 0)) build = build.filter((m) => rc[m] === 0);
    if (p.build_only) build = this.soloMoves(build);
    const pick = () => (build.length ? maxBy(build, (m) => [bval[m]]) : null);
    let bestBuild = pick();
    // what building on promises: the chain the sampled futures still hold or manage to fire, discounted where its trigger
    // depends on pairs that may not come
    const expPot = Math.max(0, ...build.map((m) => badj[m]));

    const cands = () => [...build].sort((a, b) => bval[b] - bval[a]).slice(0, 5)
      .map((m) => [m, bval[m], `col ${MOVE_X[m] + 1} rot ${MOVE_ROT[m]}`] as [number, number, string]);
    const fire = ([m, s, c, d]: Opt, intent: string, note: string): Decision => {
      const line = d > 0 ? (vu !== null && d < this.deadline && vis.fdepth[m] !== d ? vu : vis).pathOf(m, true) : [];
      return makeDecision({ move: m, intent, chain: c, score: s, garbage: Math.floor(s / tp), plan: line.length ? line : [m], value: s,
        note: note + (d > 0 ? ` (fires in ${d + 1} moves)` : ""), work, source, candidates: cands() });
    };

    const versus = !o.solo && !o.score_battle;
    // garbage our chain has to cancel first. What a Tetris player has stored cannot be cancelled before it is sent
    const inc = !versus ? 0 : this.vsTetris ? Math.trunc(o.pending) : o.incoming_final;
    let waiting = false;

    // -- stay fire-ready when the opponent is loaded: value what could be triggered right now
    let threat = versus ? Math.max(this.oppPot, inc * tp) : 0;
    // their next chain, however small, carries the all-clear bonus (30 garbage)
    if (versus && o.opp_all_clear && p.ac_caution > 0) threat = Math.max(threat, this.oppPot + p.ac_caution * ALL_CLEAR_POINTS);
    if (threat >= 1500 && build.length) {
      const cap = this.wts[W_LOG_ABOVE];
      for (const m of build) {
        let ready = R.pot[m * 3] * (R.pot[m * 3 + 2] <= 1 ? 1 : 0.7);
        // what the coming pairs can really fire: the visible ones for certain, the first unseen one on average
        if (this.xOk) ready = Math.max(visFire(m), this.xFire[m], 0.5 * ready);
        const v = Math.min(ready, 1.25 * threat);
        // on the same log scale as bval, so that it does not swamp chain growth
        bval[m] += RULES.READY * (cap > 0 && v > cap ? cap * (1 + Math.log(v / cap)) : v);
      }
      bestBuild = pick();
    }

    // -- score battle: win outright if a chain reaches the margin
    if (o.score_battle && !o.solo && bestNow !== null && o.score_margin && o.score + bestNow[1] - o.opp_score >= o.score_margin)
      return fire(bestNow, "kill", "this chain wins the score battle");

    // -- incoming garbage: counter or survive
    if (inc > 0 && p.counter) {
      const rows = Math.min(5, Math.ceil(inc / 6));
      const lethal = this.hs[2] + rows >= 12 || inc >= 30;
      const heavy = inc >= 12;
      const turns = Math.max(1, this.deadline);
      // absorbing: a small attack on a low field is cheaper to take than to answer with chain
      const absorb = !lethal && rows <= p.absorb_rows && this.hs[2] + rows <= 9;
      if ((lethal || heavy || inc >= 6) && !absorb) {
        const opts = [...now, ...[...later, ...(vu ? fires(vu) : [])].filter((t) => t[3] < turns)];
        const big = opts.length ? maxBy(opts, (t) => [t[1], -t[3]]) : null;
        const full = opts.filter((t) => Math.floor(t[1] / tp) >= inc);
        if (big !== null && full.length) {
          const small = maxBy(full, (t) => [-t[1], -t[3]]);
          const keeps = small[3] === 0 && R.pot[small[0] * 3] >= 0.6 * Math.max(1, this.curPot[0]);
          if (keeps && small[1] < 0.5 * big[1] && !lethal)
            return fire(small, "counter", `small chain cancels ${inc} incoming and keeps the main chain`);
          return fire(big, "counter", `offsets ${inc} incoming, sends ${Math.max(0, Math.floor(big[1] / tp) - inc)} back`);
        }
        if (turns > this.la) {
          waiting = true; // their chain is still running: keep extending ours first
          if (nFut > 0 && build.length && (lethal || heavy)) {
            // Each sampled future says what could be fired before the garbage lands. Wait only while that is expected to
            // beat what can be fired right now: a trigger that depends on pairs that may not come is not worth the risk
            const expLater = this.futFire.map((v, m) =>
              (risk !== 0 && nFut >= 2 ? this.blendTail(v / nFut, this.futFires.map((f) => f[m]), risk) : v / nFut));
            const bestWait = Math.max(...build.map((m) => expLater[m]));
            if (big !== null && Math.floor(big[1] / tp) > 0 && turns <= p.depth && big[1] >= RULES.WAIT_GAIN * bestWait)
              return fire(big, lethal ? "survive" : "counter",
                `cannot cancel all ${inc} incoming; waiting is expected to bring only ${points(bestWait)} pts before it lands`);
            for (const m of build) bval[m] = expLater[m] + 0.02 * bval[m];
            bestBuild = pick();
          }
        } else if (big !== null && (lethal || heavy)) {
          // Tsu rules: what the chain does not cancel falls right after it, so it has to take off enough to matter
          const cut = Math.floor(big[1] / tp);
          if (cut > 0 && (lethal || cut * 2 >= inc))
            return fire(big, lethal ? "survive" : "counter", `cannot cancel all ${inc} incoming; reduces it by ${cut}`);
          if (o.fever && o.pending_ready > 0 && now.length && this.hs[2] + rows >= 12) {
            // Fever rules: a placement that pops holds the garbage back for another move; pop whatever spends least of the
            // chain being built
            const stall = maxBy(now, (t) => [R.pot[t[0] * 3], -t[1]]);
            return fire(stall, "survive", `${inc} incoming would bury us; popping holds it back for another move (Fever rules)`);
          }
        }
        if (lethal && !opts.length && !waiting) {
          // nothing pops: keep the spawn column as low as possible
          const m = maxBy(safe, (mm) => {
            const hs = new Int32Array(W);
            getHeights(R.boards.subarray(mm * W * H, (mm + 1) * W * H), hs);
            return [-hs[2], R.evalv[mm]];
          });
          return makeDecision({ move: m, intent: "survive", plan: [m], work, source,
            note: `${inc} incoming and no chain available; keeping the spawn column low` });
        }
      }
    }

    // -- judging for itself: fire the best chain when it is grown enough for what the opponent can answer
    // (what waits for a Tetris player is off the room in their field, oppNeed, already)
    const pend = versus && p.followup && !this.vsTetris ? Math.trunc(o.opp_pending) : 0;
    const onTop = pend ? ` on top of the ${pend} already coming` : "";
    const tight = this.hs[2] >= 10; // the spawn cell is a pair away from being filled
    const verify = versus && p.verify && this.oppNeed < 999;
    const promise = Math.max(expPot, bestLater ? bestLater[1] : 0);
    const judge = verify && !p.fire_score && bestBuild !== null && !this.vsTetris;
    const bury = (net: number, turns: number, answer: number) =>
      `${net} garbage${onTop}; in the ${turns} moves it takes to resolve, their best answer is about ${answer}`;
    if (judge && bestNow !== null && (!waiting || this.hs[2] >= 11)) {
      const [, score, chain] = bestNow;
      const net = score - inc * tp, turns = resolveTurns(o, chain);
      const answer = this.oppResponse(turns);
      if (p.kill && net >= tp && Math.floor(net / tp) + pend - Math.floor(answer / tp) >= this.oppNeed
        && (tight || score >= RULES.KILL_GROWN * expPot || net >= RULES.KILL_AHEAD * answer))
        return fire(bestNow, "kill", bury(Math.floor(net / tp), turns, Math.floor(answer / tp)));
      if (chain >= 2 && score >= 1000 && this.count >= 30 && score * p.grow_ratio >= promise && net >= RULES.FIRE_AHEAD * answer)
        return fire(bestNow, "fire", `chain cannot grow much more (expected ${points(expPot)} pts)`);
      if ((tight || (this.count >= p.crowd && chain >= 2)) && score >= RULES.FULL_GROWN * promise)
        return fire(bestNow, "fire", "board is crowded");
    }

    // -- kill (with follow-up: the garbage already on its way to them counts too)
    if (versus && p.kill && bestNow !== null && Math.floor(bestNow[1] / tp) > inc && !judge) {
      // the opponent keeps building while this chain resolves: it only kills if it still buries them after the best chain
      // they can put together in that time
      const net = Math.floor(bestNow[1] / tp) - inc, turns = resolveTurns(o, bestNow[2]);
      const resp = Math.floor(this.oppResponse(turns) / tp);
      // a Tetris player digs and cancels meanwhile: a chain that is not grown yet needs garbage to spare
      const spare = this.vsTetris && bestNow[1] < RULES.TETRIS_GROWN * promise ? RULES.TETRIS_SPARE : 0;
      if (net + pend - resp >= this.oppNeed + spare) return fire(bestNow, "kill", bury(net, turns, resp));
    }

    // -- all clear: a chain that empties the field (single pops are building moves and the search already values them)
    if (!p.build_only && p.all_clear_value > 0 && !(inc > 0 && this.hs[2] + Math.min(5, Math.ceil(inc / 6)) >= 12)) {
      const acs = now.filter((t) => R.flags[t[0]] & 2 && t[2] >= 2);
      if (acs.length) return fire(maxBy(acs, (t) => [t[1]]), "fire", "clears the whole field (all clear)");
    }

    // -- early crush: hit before the opponent has a chain to answer with
    if (versus && p.crush_moves > 0 && o.move_no < p.crush_moves && bestNow !== null) {
      const g = Math.floor(bestNow[1] / tp) - inc;
      // guides: a rush only pays if it disables them - it has to take at least half the room left in their spawn column
      // after the best answer they can build while it resolves
      const disables = (their: number) => bestNow[2] >= 2 && g >= p.crush_garbage && g - their >= 0.5 * this.oppNeed;
      let their = Math.max(this.oppCounter, Math.floor(this.oppPot / tp));
      if (disables(their)) their = Math.max(their, Math.floor(this.oppResponse(resolveTurns(o, bestNow[2])) / tp));
      if (disables(their))
        return fire(bestNow, "harass", `early crush: ${bestNow[2]}-chain sends ${g} before they can answer (their best about ${their})`);
    }

    // -- firing first: the opponent answers with whatever they can build while the chain resolves, so a patient style only
    // fires unprovoked when that answer still leaves them well behind
    const mayFire = (opt: Opt) => !verify || Math.floor(opt[1] / tp) - inc - Math.floor(this.oppResponse(resolveTurns(o, opt[2])) / tp)
      >= Math.min(this.oppNeed, RULES.FIRST_STRIKE_MARGIN);

    // -- crowded board
    const hard = tight || bestBuild === null;
    if (!p.build_only && (hard || this.count >= p.crowd) && !judge && !(waiting && bestBuild !== null && this.hs[2] < 11)) {
      const cand = bestNow !== null && (bestLater === null || bestNow[1] >= 0.7 * bestLater[1] || tight) ? bestNow : bestLater;
      if (cand !== null && (cand[2] >= 2 || hard) && (hard || this.count >= p.crowd + RULES.CROWD_SLACK || mayFire(cand)))
        return fire(cand, "fire", "board is crowded");
    }

    // -- big enough, or cannot realistically grow
    if (p.build_only) {
      const d = this.soloFire(bestNow, bestLater, build, fire);
      if (d !== null) return d;
    } else if (bestNow !== null && !waiting && !judge) {
      if (bestNow[2] >= 2) {
        if (p.fire_score && bestNow[1] >= p.fire_score && mayFire(bestNow)) return fire(bestNow, "fire", "chain is big enough for this style");
        if (!p.fire_score && this.count >= (nFut > 0 || this.la > 3 ? 30 : 42) && bestNow[1] >= 1000
          && bestNow[1] * p.grow_ratio >= expPot && mayFire(bestNow))
          return fire(bestNow, "fire", `chain cannot grow much more (expected ${points(expPot)} pts)`);
      } else if (p.fire_score && bestNow[1] >= p.fire_score) return fire(bestNow, "fire", "pops what it can");
    }

    // -- harassment; with follow-up, an opponent already buried under incoming garbage is kept down
    const pressing = pend >= 12 && this.oppNeed - pend <= 30;
    if (versus && (pressing || this.poke < p.harass)) {
      // the more eager, the more of its own chain it gives up for an attack (85% of the chain has to survive at 0, 35% at
      // 1) and the less it cares about the counter the opponent has ready
      const eager = pressing ? 0 : p.harass;
      for (const opt of [...now].sort((a, b) => b[1] - a[1])) {
        const [m, s, c] = opt;
        const g = Math.floor(s / tp);
        if (c >= 2 && c <= p.harass_max_chain && g >= p.harass_min && g > (1 - eager) * this.oppCounter
          && R.pot[m * 3] >= (0.85 - 0.5 * eager) * Math.max(1, this.curPot[0]))
          return fire(opt, "harass", pressing ? `follow-up: ${c}-chain adds ${g} to the ${pend} already falling on them`
            : `quick ${c}-chain sends ${g} without spending the main chain`);
      }
    }

    // -- build
    if (bestBuild === null) {
      // (single player: forced, so the bigger of popping now and the fire set up with the pairs in view)
      const cand = !p.build_only || (bestNow !== null && (bestLater === null || bestNow[1] >= bestLater[1])) ? bestNow : bestLater;
      if (cand !== null) return fire(cand, "fire", p.build_only ? "every building move tops out" : "no safe building move");
      const m = maxBy(safe, (mm) => [R.evalv[mm]]);
      return makeDecision({ move: m, intent: "survive", plan: [m], work, source, note: "no good move" });
    }
    let m = bestBuild;
    if (p.variety > 0 && build.length > 1) {
      const near = build.filter((mm) => bval[mm] >= bval[m] - Math.abs(bval[m]) * p.variety);
      if (near.length > 1) m = near[this.rng.integers(near.length)];
    }
    const plan = vis.pathOf(m);
    const chain = roundEven(bchain[m]);
    const [pot, links, need] = R.pot.subarray(m * 3, m * 3 + 3);
    let note = `potential now ${links}-chain (${points(pot)} pts` + (pot > 0 ? `, ${need} blob${need !== 1 ? "s" : ""} away)` : ")");
    if (nFut > 0) note += `; expects a ${chain}-chain over ${nFut} sampled futures`;
    else if (this.la > 3) note += `; peeking ${this.la} pairs ahead`;
    if (this.xOk && this.xChain[m] >= 2) {
      const total = o.colors * o.colors;
      note += `; after the visible pairs ${roundEven(this.xOuts[m] * total)} of ${total} unseen pairs fire the ${this.xChain[m]}-chain`;
    }
    const shapes = detectForms(R.boards.subarray(m * W * H, (m + 1) * W * H));
    if (shapes.length) note += "; shape: " + shapes.join(", ");
    if (waiting) note += `; ${inc} incoming, extending the chain while theirs resolves`;
    else if (inc > 0) note += `; ${inc} incoming accepted`;
    const score = Math.trunc(bpot[m]);
    return makeDecision({ move: m, chain, score, garbage: Math.floor(score / tp), plan: plan.length ? plan : [m], value: bval[m], note,
      work, source, candidates: cands() });
  }

  // ------------------------------------------------------------------ single-player practice (build_only)
  /** The building moves to choose from: those that survive most sampled futures and do not break a real chain. */
  private soloMoves(build: number[]): number[] {
    const { p, vis, nFut } = this;
    const pot = (m: number) => Math.max(this.root.pot[m * 3], vis.fdepth[m] >= 1 ? vis.fire[m] : 0);
    const dies = (m: number) => (nFut > 0 ? this.futDead[m] / Math.max(1, this.futCnt[m]) : vis.val[m] <= DEAD_VAL + 1 ? 1 : 0);
    let pool = build.filter((m) => dies(m) < 0.5);
    // Only moves that keep most of the chain (or set up a fire with the pairs in view). Sampled futures know their pairs,
    // so they rebuild a broken chain too easily to be trusted with this
    if ((p.keep_fire > 0 || p.fire_asap) && this.curPot[1] >= KEEP_MIN_CHAIN && pool.length) {
      const held = pool.filter((m) => pot(m) >= KEEP_RATIO * this.curPot[0]);
      // every move damages it: limit the damage (soloFire fires if what pops now is worth more than what is left)
      const most = Math.max(...pool.map(pot));
      pool = held.length ? held : pool.filter((m) => pot(m) >= KEEP_RATIO * most);
    }
    // then prefer moves that pop nothing
    const quiet = pool.filter((m) => this.root.chain[m] === 0);
    return quiet.length ? quiet : pool;
  }

  /** Fire by choice, if the options ask for it: at once (fire_asap), or before building costs the chain more than it adds
   * (keep_fire). */
  private soloFire(bestNow: Opt | null, bestLater: Opt | null, build: number[], fire: (o: Opt, intent: string, note: string) => Decision): Decision | null {
    const { p, vis, nFut } = this;
    if (p.fire_asap) {
      // the chain the board holds now, as soon as it pops (with this pair, else along the pairs in view)
      const full = Math.max(1, KEEP_RATIO * this.curPot[0]);
      const why = "fires the chain as soon as it can";
      if (bestNow !== null && bestNow[2] >= 2 && bestNow[1] >= full && (bestLater === null || bestNow[1] >= KEEP_RATIO * bestLater[1]))
        return fire(bestNow, "fire", why);
      if (bestLater !== null && bestLater[2] >= 2 && bestLater[1] >= full) return fire(bestLater, "fire", why);
    }
    if (p.keep_fire > 0 && bestNow !== null && bestNow[2] >= 2 && build.length) {
      // what each building move is expected to still hold later: the chain it keeps, or 0 where it tops out
      const keep = build.map((m) => (nFut > 0 ? this.futKeep[m] / Math.max(1, this.futCnt[m])
        : vis.val[m] <= DEAD_VAL + 1 ? 0 : Math.max(vis.pot[m * 3], vis.fdepth[m] >= 1 ? vis.fire[m] : 0)));
      const most = Math.max(...keep);
      if (bestNow[1] >= p.keep_fire * most) return fire(bestNow, "fire", `building would lose the chain (keeps ${points(most)} pts at best)`);
    }
    return null;
  }
}

export class SearchAI implements Agent {
  name: string;
  rng: Rng;
  weights: Float64Array;
  kernel = new PuyoKernel();
  /** The opening this game: one of the preset's openers, at random (a personality may pin one). */
  opener: string | null = null;

  constructor(public preset: Preset, seed?: number | null, weights?: ArrayLike<number> | null) {
    this.name = preset.label;
    this.rng = new Rng(seed);
    this.weights = weights ? Float64Array.from(weights) : presetWeights(preset);
    if (preset.all_clear_value > 0) this.weights[W_ALL_CLEAR] = preset.all_clear_value;
    const names = preset.openers.filter((n) => OPENER_NAMES.includes(n));
    if (names.length && preset.opener_value > 0) {
      this.opener = names[this.rng.integers(names.length)];
      this.weights[W_OPENER] = preset.opener_value;
      this.weights[W_OPENER_ID] = OPENER_NAMES.indexOf(this.opener);
    }
  }

  /** Take the place of another AI in a running game (another difficulty): it goes on with that one's opener. */
  succeed(old: Agent) {
    if (!(old instanceof SearchAI) || this.opener === null || old.opener === null) return;
    this.opener = old.opener;
    for (const i of [W_OPENER, W_OPENER_ID]) this.weights[i] = old.weights[i];
  }

  start(obs: PuyoObs, deep = false): SearchSession {
    return new SearchSession(this, obs, deep);
  }
}
