/** The Tetris search AI: the opening book, a perfect clear or a building rule where one applies, otherwise a beam search
 * over the known pieces that goes on into sampled futures (port of chainbot/tetris/search.py and pcfind.py). The searches
 * run in the kernel (kernel.ts). */
import { countBits } from "./core";
import { Follow, BookPlan, CLASSIC } from "./openbook";
import { buildMove, heightsOf, TARGET as FW_TARGET } from "./fourwide";
import { tLegalMoves, heldPiece, describeClear } from "./engine";
import { TetrisKernel, TBeamSpec } from "./kernel";
import { fallbackTDecision, moveLabel, simulate, simulatePlanText } from "./decision";
import { describeOpeners, freshField, openerNames } from "./openers";
import { TPreset, WEIGHT_NAMES, weightVector } from "./presets";
import { W, TS_NONE, cdx, cdy } from "./rules";
import { thisMove } from "../ai/levels";
import type { Agent, Session } from "../ai/base";
import type { TObs, TMove, TDecision } from "../types";
import { makeTDecision } from "../types";
import { Rng } from "../util/rng";

const W_OPENER = WEIGHT_NAMES.indexOf("opener");
const W_OPENER_SET = WEIGHT_NAMES.indexOf("opener_set");

/** The engine's own name for a placement: the kernel names one by any of the ways to fill its cells. */
function engineNames(o: TObs): (m: TMove) => TMove {
  const key = (m: TMove) => {
    const p = heldPiece(o, m.hold);
    const cells = [0, 1, 2, 3].map((k) => (m.y + cdy(p, m.rot, k)) * W + m.x + cdx(p, m.rot, k));
    return `${m.hold}:${m.spin}:${cells.sort((a, b) => a - b)}`;
  };
  const names = new Map<string, TMove>();
  for (const m of tLegalMoves(o)) if (!names.has(key(m))) names.set(key(m), m);
  return (m) => names.get(key(m)) || m;
}

// ----------------------------------------------------------------------------- perfect clears
const PC_ROWS = 4; // highest field it tries to clear
const PC_PIECES = 5; // most pieces it plans
const PC_NODES = 6000; // move generations it may spend on one question

/** The known pieces' shortest way to empty the field, tried out exactly; [] if there is none (or none in the time). */
export function findPerfect(kernel: TetrisKernel, o: TObs, useHold: boolean): TMove[] {
  const top = Math.max(...heightsOf(o.board));
  if (top < 1 || top > PC_ROWS) return [];
  const filled = o.board.reduce((n, r) => n + countBits(r), 0);
  const known = 1 + o.queue.length + (useHold && o.rules.hold && o.hold >= 0 ? 1 : 0);
  const most = Math.min(known, o.pending > 0 ? 1 : PC_PIECES); // garbage would land on the way
  for (let h = top; h <= PC_ROWS; h++) {
    const k = (W * h - filled) / 4;
    if (!Number.isInteger(k) || k < 1 || k > most) continue;
    const line = kernel.perfect(o, useHold, h, k, PC_NODES);
    if (line) return line;
  }
  return [];
}

// ----------------------------------------------------------------------------- decisions
/** What a placement does, as the fields of its decision; clear: the same in words, "" for a plain placement. */
function outcome(ai: TetrisSearchAI, o: TObs, move: TMove) {
  const [board, lines, spin, attack, pc, , combo] = simulate(o, move);
  const clear = lines || spin
    ? describeClear({ lines, spin, b2b: !!(o.b2b && (lines === 4 || spin !== TS_NONE)), combo, pc }) + (attack ? `, sends ${attack}` : "") : "";
  const fields = { move, lines, spin, attack, pc, piece: heldPiece(o, move.hold), chain: Math.max(0, combo), garbage: attack, source: ai.name };
  return { board, clear, fields, incoming: o.pending + o.incoming };
}

/** The next piece of an opener: no search, the book's placement. */
function bookDecision(ai: TetrisSearchAI, o: TObs, plan: BookPlan, pieces: number[]): TDecision {
  const mv = plan.moves[0];
  const { clear, fields, incoming } = outcome(ai, o, mv);
  const note = [`opener: ${plan.describe()}`, clear, simulatePlanText(o, plan.moves, pieces)].filter(Boolean).join("; ");
  const extra = { fast: true, book: true, opener: plan.stage.title, opener_name: plan.opener,
    progress: [plan.placed, plan.total], target: plan.targetCells() };
  return makeTDecision({ ...fields, intent: fields.attack ? (incoming ? "counter" : "fire") : "build", plan: [...plan.moves], note,
    candidates: [[mv, 0, moveLabel(o, mv) + " (opener)"]], work: 1, extra });
}

/** The next piece of a perfect clear: its line, searched to the end. */
function perfectDecision(ai: TetrisSearchAI, o: TObs, line: TMove[]): TDecision {
  const mv = engineNames(o)(line[0]);
  const { fields, incoming } = outcome(ai, o, mv);
  return makeTDecision({ ...fields, intent: fields.attack ? (incoming ? "counter" : "fire") : "build", plan: [mv, ...line.slice(1)],
    note: "perfect clear" + (line.length > 1 ? ` in ${line.length} pieces` : "") + (fields.attack ? `, sends ${fields.attack}` : ""),
    candidates: [[mv, 0, moveLabel(o, mv) + " (perfect clear)"]], work: 1, extra: { fast: true, pattern: "perfect clear" } });
}

/** A placement the 4-wide building rule gives: no search. */
function fourwideDecision(ai: TetrisSearchAI, o: TObs, mv: TMove): TDecision {
  const what = "4-wide build";
  const { board, fields } = outcome(ai, o, mv);
  const hs = heightsOf(board);
  return makeTDecision({ ...fields, intent: "build", plan: [mv],
    note: `${what}: towers ${Math.max(...hs.slice(0, 3))} and ${Math.max(...hs.slice(7))} rows, building to ${FW_TARGET}`,
    candidates: [[mv, 0, moveLabel(o, mv) + ` (${what})`]], work: 1, extra: { fast: true, pattern: what } });
}

export class TSearchSession implements Session {
  p: TPreset;
  private rng: Rng;
  private w: Float64Array;
  private cheating: boolean;
  private futures: number;
  private pieces: number[]; // the ones it knows
  private bag: number[] | null; // what the bag still holds after them (null = the pieces are drawn at random)
  private spec: TBeamSpec;
  private stage = 0;
  private decision: TDecision | null = null;
  // the first moves of the beam, the sums of their values over the runs so far, and the best line under each
  private first: TMove[] = [];
  private acc: Float64Array = new Float64Array(0);
  private runs = 0;
  private lines = new Map<number, TMove[]>();
  private reached = 0;

  constructor(public ai: TetrisSearchAI, public o: TObs, deep = false) {
    this.rng = ai.rng;
    const p = (this.p = thisMove(ai.preset, this.rng));
    this.w = o.opp_kind === "puyo" ? ai.wPuyo : ai.w;
    const peek = p.cheat ? o.cheat_queue : null;
    this.cheating = !!peek?.length;
    this.futures = this.cheating ? 0 : Math.max(p.futures * (deep ? 2 : 1), deep ? 3 : 0);
    this.pieces = [o.piece, ...(this.cheating ? peek! : o.queue)];
    this.bag = o.bag_left ? [...o.bag_left] : null;
    let depth = p.depth > 0 ? p.depth : this.pieces.length;
    // in 7-bag, when only one piece remains in the current bag it is known for certain
    if (!this.cheating && this.bag?.length === 1 && p.depth >= this.pieces.length) {
      this.pieces.push(this.bag.pop()!);
      depth++;
    }
    this.spec = { o, pieces: this.pieces, depth, width: Math.max(1, p.width * (deep ? 2 : 1)), weights: this.w,
      useHold: p.use_hold, noise: p.noise, seed: 0 };
  }

  step(): boolean {
    if (this.stage > this.futures) return false;
    if (this.stage === 0) {
      this.decision = this.withoutSearch();
      if (this.decision !== null) this.futures = 0;
      else this.begin();
    } else if (this.first.length) {
      this.future();
      this.decision = null; // best() decides from everything searched so far
    }
    this.stage++;
    return this.stage <= this.futures;
  }

  best(): TDecision {
    if (this.stage === 0) this.step();
    return (this.decision ??= this.decide());
  }

  // ------------------------------------------------------------------ work
  private withoutSearch(): TDecision | null {
    const { ai, o, p } = this;
    if (ai.follow.building === "PCO") {
      // the opener's point is the perfect clear after its setup, which the book's boards do not always lead to
      const line = findPerfect(ai.kernel, o, p.use_hold);
      if (line.length) return perfectDecision(ai, o, line);
    }
    if (!this.cheating && ai.follow.on) {
      const plan = ai.follow.choose(o, p.use_hold);
      if (plan !== null) return bookDecision(ai, o, plan, this.pieces);
    }
    if (p.builder === "fourwide") {
      const got = buildMove(o, p.use_hold);
      if (got !== null) return fourwideDecision(ai, o, got[0]);
    }
    return null;
  }

  /** The beam over the known pieces. */
  private begin() {
    this.spec.seed = this.rng.seed30();
    const { moves, val, gap } = this.ai.kernel.run(this.spec, this);
    this.first = moves.map(engineNames(this.o));
    this.acc = val;
    if (this.futures === 0) gap.forEach((g, i) => { if (g >= 0) val[i] -= 1e9; }); // out of the running: never a "near" or "second" choice
    this.runs = 1;
    this.reached = this.ai.kernel.reached;
    this.keepLines(false);
  }

  /** The best line under each first move, over the known pieces only (sampled ones are guesses). */
  private keepLines(extended: boolean) {
    for (const [i, line] of this.ai.kernel.bestLines(extended))
      if (!this.lines.has(i)) this.lines.set(i, [this.first[i], ...line.slice(1, this.pieces.length)]);
  }

  /** Go on into one more sampled future (7-bag aware). */
  private future() {
    const k = this.ai.kernel;
    if (k.owner !== this) k.run(this.spec, this);
    const ext: number[] = [];
    let bag = this.bag && [...this.bag];
    while (ext.length < this.p.extend) {
      if (bag && !bag.length) bag = [0, 1, 2, 3, 4, 5, 6];
      ext.push(bag ? bag.splice(this.rng.integers(bag.length), 1)[0] : this.rng.integers(7));
    }
    k.extend(ext).forEach((v, i) => { this.acc[i] += v; });
    this.runs++;
    this.keepLines(true);
  }

  // ------------------------------------------------------------------ decision
  private decide(): TDecision {
    const { ai, o, p, first, runs } = this;
    if (!first.length) return fallbackTDecision(o, "no placement found");
    const vals = Array.from(this.acc, (v) => v / runs);
    const order = vals.map((_, i) => i).sort((a, b) => vals[b] - vals[a]);
    let j = order[0];
    let slip = false;
    if (p.variety > 0) {
      const near = order.filter((k) => vals[k] >= vals[order[0]] - (Math.abs(vals[order[0]]) * p.variety + 1e-9));
      if (near.length > 1) j = near[this.rng.integers(near.length)];
    }
    if (p.blunder > 0 && Math.max(...heightsOf(o.board)) < 10 && this.rng.random() < p.blunder) {
      // a slip is a plausible second choice, never a placement that loses
      const ok = order.slice(0, 6).filter((k) => vals[k] > -1e6);
      if (ok.length) {
        j = ok[this.rng.integers(ok.length)];
        slip = true;
      }
    }
    const mv = first[j];
    const plan = this.lines.get(j) || [mv];
    const { board, clear, fields, incoming } = outcome(ai, o, mv);
    const { lines, attack } = fields;
    const top = Math.max(...heightsOf(board));
    let intent = "build";
    if (attack && incoming) intent = "counter";
    else if (attack) intent = o.opp_kind === "tetris" && attack + o.opp_pending >= 20 - o.opp_height ? "kill" : "fire";
    else if (lines ? top >= 12 || incoming >= 4 : top >= 14) intent = "survive";
    const bits = [clear];
    if (attack && incoming) bits.push(`cancels ${Math.min(attack, incoming)} of ${incoming} incoming`);
    const slot = ai.kernel.tspinSlot(board);
    if (slot >= 2) bits.push(`leaves a T-spin ${slot === 2 ? "double" : "triple"} slot`);
    if (this.w[W_OPENER] > 0) {
      const op = describeOpeners(board, openerNames(this.w[W_OPENER_SET]), 3, freshField(o.board, o.move_no) && !lines);
      if (op) bits.push(`opener: ${op}`);
    }
    bits.push(simulatePlanText(o, plan, this.pieces));
    bits.push(`${this.cheating ? "peeking" : "looked"} ${this.reached} piece${this.reached !== 1 ? "s" : ""} ahead`
      + (runs > 1 ? `, ${runs - 1} sampled futures` : ""));
    return makeTDecision({ ...fields, intent, plan, value: vals[j], note: slip ? "slipped (a worse placement)" : bits.filter(Boolean).join("; "),
      candidates: order.slice(0, 5).map((k) => [first[k], vals[k], moveLabel(o, first[k])]), work: this.stage });
  }
}

export class TetrisSearchAI implements Agent {
  name: string;
  rng: Rng;
  w: Float64Array;
  wPuyo: Float64Array; // against a Puyo player
  follow: Follow;
  kernel = new TetrisKernel();

  constructor(public preset: TPreset, seed?: number | null) {
    const p = preset;
    this.name = p.label;
    this.rng = new Rng(seed);
    this.w = weightVector(p.weights, p.style, p.tuned);
    this.wPuyo = weightVector(p.weights, p.style, p.tuned, true);
    this.follow = new Follow(p.book, p.book_names.length ? p.book_names : CLASSIC, this.rng);
  }

  /** The opener the user picked for this AI (AUTO keeps its own). */
  set_opener(choice: string) {
    this.follow.setChoice(choice);
  }

  /** Take the place of another AI in a running game (another difficulty): it goes on with that one's opener. */
  succeed(old: Agent) {
    if (old instanceof TetrisSearchAI) this.follow = old.follow;
  }

  start(obs: TObs, deep = false): TSearchSession {
    return new TSearchSession(this, obs, deep);
  }
}
