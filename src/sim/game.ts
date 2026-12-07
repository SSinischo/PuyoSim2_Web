/** The mobile sim's game model, without any drawing: one solo match driven by the shared rules engine
 * (puyo/engine.ts), three modes (Live: real time; Paused: the pair waits for you; Edit: set any cell and simulate),
 * chain speed and link-by-link stepping, undo/redo, the chain report and autosave. */
import { Match, Player, PH_FALL, PH_SPAWN, PH_DROP } from "../puyo/engine";
import { Inputs } from "../puyo/phases";
import * as core from "../puyo/core";
import { W, H, defaultRules, defaultTiming, makeSequence, dropFrames, moveIndex, MOVE_X, MOVE_ROT, Rules, Timing, Board } from "../puyo/rules";
import { deepClone } from "../util/clone";
import { randomSeed } from "../util/rng";
import { analyzeChain, ChainResult, willPop, Position, boardFrom } from "./chain";
import type { SimSettings, Mode } from "./settings";

export const SEQ_PAIRS = 1024;
const INSTANT_CAP = 20000;

/** Touch/keyboard state -> per-frame inputs, with delayed auto-repeat for held left/right. */
export class TouchInput {
  held = new Set<string>();
  queue: string[] = [];
  dasDir: string | null = null;
  dasT = 0;
  constructor(public delay = 8, public repeat = 2) {}
  press(a: string) {
    if (a === "left" || a === "right" || a === "down") this.held.add(a);
    if (a !== "down") this.queue.push(a);
  }
  release(a: string) {
    this.held.delete(a);
  }
  reset() {
    this.held.clear();
    this.queue = [];
    this.dasDir = null;
  }
  apply(inp: Inputs) {
    inp.clear();
    for (const a of this.queue) if (a in inp && a !== "hold") (inp as any)[a] = true;
    this.queue = [];
    const l = this.held.has("left"), r = this.held.has("right");
    const d = l && !r ? "left" : r && !l ? "right" : null;
    if (d !== this.dasDir) {
      this.dasDir = d;
      this.dasT = 0;
    } else if (d !== null) {
      this.dasT++;
      if (this.dasT >= this.delay && (this.dasT - this.delay) % Math.max(1, this.repeat) === 0) (inp as any)[d] = true;
    }
    inp.down = this.held.has("down");
  }
}

export interface Report extends ChainResult {
  done: boolean;
  pendingBefore: number; // garbage waiting on the player when the chain started
  offset: number; // of it, how much the chain cancelled
}

export type EditState = "editing" | "running" | "done";
export type Popup = { text: string; frame: number; chain?: number; col: number | null; row: number | null; color: number | null };

interface Snap {
  m: Match;
  report: Report | null;
}
interface EditSnap {
  board: Board;
  seq: Int8Array;
}

/** Saved between visits. */
export interface SavedGame {
  v: 1;
  seed: number;
  colors: number;
  seq: number[];
  board: string;
  pair_idx: number;
  score: number;
  moves: number;
  max_chain: number;
  sent: number;
  all_clears: number;
  all_clear: boolean;
  leftover: number;
  pending: number;
  edit: string | null;
}

function popOrigin(board: Board, mark: Int8Array): [number | null, number | null, number | null] {
  const counts = new Map<number, [number, number, number]>();
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      const c = board[x * H + y];
      if (mark[x * H + y] === 1 && c >= 1 && c <= 5) {
        const e = counts.get(c) || [0, 0, 0];
        counts.set(c, [e[0] + 1, e[1] + x, e[2] + y]);
      }
    }
  }
  let best: number | null = null;
  for (const [c, e] of counts) if (best === null || e[0] > counts.get(best)![0]) best = c;
  if (best === null) return [null, null, null];
  const [n, sx, sy] = counts.get(best)!;
  return [sx / n, sy / n, best];
}

export class SimGame {
  m!: Match;
  input: TouchInput;
  undoStack: Snap[] = [];
  redoStack: Snap[] = [];
  report: Report | null = null;
  popup: Popup | null = null;
  halted = false; // stopped between two links (step through chains)
  private resumeFrame = -1;
  private acc = 0;
  private chainAcc = 0;
  private turnStart = { leftover: 0, ac: false, pending: 0 };
  // edit mode
  editBoard: Board = core.newBoard();
  editState: EditState = "editing";
  editUndo: EditSnap[] = [];
  editRedo: EditSnap[] = [];
  em: Match | null = null; // scratch match that runs the simulated chain
  editReport: Report | null = null;
  editPopup: Popup | null = null;
  editStep = false;
  preRun: Board | null = null;
  brush = 1; // 1..5 colours, 6 garbage, 0 eraser
  private stroke: { erase: boolean; changed: boolean } | null = null;
  /** Called when a turn starts (autosave). */
  onTurn: (() => void) | null = null;

  constructor(public s: SimSettings) {
    this.input = new TouchInput(s.das_delay, s.das_repeat);
    this.newGame();
  }

  get p(): Player {
    return this.m.players[0] as Player;
  }
  get ep(): Player | null {
    return this.em ? (this.em.players[0] as Player) : null;
  }

  rules(): Rules {
    return {
      ...defaultRules(), colors: this.s.colors, target_points: this.s.target_points, margin_time: 0,
      fever_garbage: this.s.fever, hard_drop: true, first_pairs_3_colors: this.s.first3,
    };
  }

  timing(): Timing {
    return { ...defaultTiming(), fall_interval: this.s.fall_interval };
  }

  /** Apply options that do not need a new game. */
  syncRules() {
    const r = this.rules();
    Object.assign(this.m.rules, { target_points: r.target_points, fever_garbage: r.fever_garbage, hard_drop: true, margin_time: 0 });
    this.m.timing.fall_interval = this.s.fall_interval;
    this.input.delay = this.s.das_delay;
    this.input.repeat = this.s.das_repeat;
    this.p.gravity = this.s.mode === "live";
  }

  newGame(seed?: number) {
    const sd = seed ?? this.s.seed ?? randomSeed();
    this.m = new Match({ rules: this.rules(), timing: this.timing(), seed: sd, kinds: ["puyo"] });
    this.m.seq = makeSequence(sd, this.s.colors, SEQ_PAIRS, this.s.first3);
    this.undoStack = [];
    this.redoStack = [];
    this.report = null;
    this.popup = null;
    this.halted = false;
    this.input.reset();
    this.syncRules();
    this.p.spawn();
    this.events(this.m, false);
    if (this.s.mode === "edit") this.enterEdit();
  }

  restart() {
    this.newGame(this.m.seed);
  }

  // ------------------------------------------------------------------ modes
  setMode(mode: Mode) {
    const was = this.s.mode;
    if (was === mode) return;
    if (was === "edit") this.applyEdit();
    this.s.mode = mode;
    if (mode === "edit") this.enterEdit();
    this.input.reset();
    this.p.gravity = mode === "live";
  }

  /** Run the main match without drawing until the player has a pair to place. */
  private finishMain() {
    const m = this.m;
    for (let i = 0; i < INSTANT_CAP && !m.over && this.p.phase !== PH_FALL; i++) {
      if (this.p.phase === PH_FALL) break;
      this.p.inp.clear();
      m.tick();
      this.events(m, false);
    }
    this.halted = false;
  }

  enterEdit() {
    this.finishMain();
    this.editBoard = this.p.board.slice();
    this.editState = "editing";
    this.em = null;
    this.editReport = null;
    this.editPopup = null;
    this.editUndo = [];
    this.editRedo = [];
    this.halted = false;
  }

  /** Board shown in Edit mode right now. */
  editShown(): Board {
    return this.editState !== "editing" && this.ep ? this.ep.board : this.editBoard;
  }

  /** Leave Edit mode: play on from the board shown (the simulated result if a simulation ran). */
  applyEdit() {
    if (this.editState === "running") this.finishRun();
    const board = this.editShown().slice();
    const m = this.m, p = this.p;
    p.board.set(board);
    p.mark.fill(0);
    const mx = core.gravity(p.board, p.fall);
    p.piece = null;
    p.planned = null;
    p.chain = 0;
    p.chain_score = 0;
    p.chain_sent = 0;
    p.alive = true;
    m.over = false;
    m.winner = null;
    p.setPhase(PH_DROP, mx > 0 ? dropFrames(m.timing, mx) : 0);
    this.turnStart = { leftover: p.leftover, ac: p.all_clear, pending: p.pending };
    this.em = null;
    this.editState = "editing";
    this.halted = false;
    this.popup = null;
  }

  // ------------------------------------------------------------------ frame loop
  /** Advance by real time (ms). */
  update(dtMs: number) {
    this.acc = Math.min(this.acc + dtMs * 0.06, 8);
    while (this.acc >= 1) {
      this.acc -= 1;
      this.frame();
    }
  }

  private frame() {
    const edit = this.s.mode === "edit";
    if (edit && (this.editState !== "running" || !this.em)) return;
    const m = edit ? this.em! : this.m;
    const tick = edit ? () => this.tickEdit() : () => this.tickMain();
    const pl = () => m.players[0] as Player;
    if (pl().phase === PH_FALL) {
      tick();
      return;
    }
    const sp = this.s.chain_speed;
    if (sp <= 0) {
      let chained = false;
      for (let i = 0; i < INSTANT_CAP; i++) {
        const before = pl().chain;
        if (!tick()) break;
        if (pl().chain !== before) chained = true;
        if (pl().phase === PH_FALL) break;
      }
      const pop = edit ? this.editPopup : this.popup;
      if (chained && pop) pop.frame = m.frame;
      return;
    }
    this.chainAcc += sp;
    while (this.chainAcc >= 1) {
      this.chainAcc -= 1;
      if (!tick()) {
        this.chainAcc = 0;
        break;
      }
      if (pl().phase === PH_FALL) {
        this.chainAcc = 0;
        break;
      }
    }
  }

  /** Stop before the next link starts when stepping through chains. */
  private shouldHalt(m: Match, p: Player, enabled: boolean): boolean {
    if (!enabled || p.phase !== PH_DROP || m.frame + 1 < p.phase_end || this.resumeFrame === m.frame) return false;
    if (!willPop(p.board)) return false;
    this.halted = true;
    return true;
  }

  private tickMain(): boolean {
    const m = this.m, p = this.p;
    if (m.over || this.halted) return false;
    if (p.phase === PH_FALL) this.turnStart = { leftover: p.leftover, ac: p.all_clear, pending: p.pending };
    if (this.shouldHalt(m, p, this.s.step_chains)) return false;
    this.input.apply(p.inp);
    const live = this.s.mode === "live";
    if (!live && p.phase === PH_FALL && p.piece) {
      if (p.inp.hard || p.inp.down) {
        p.inp.down = false;
        p.inp.hard = true;
      } else {
        m.idleInputs(0);
        m.frame++; // keeps popups fading; nothing else runs on the clock while the pair waits
        return false;
      }
    }
    p.gravity = live;
    m.tick();
    this.events(m, false);
    return true;
  }

  private tickEdit(): boolean {
    const em = this.em, ep = this.ep;
    if (!em || !ep || this.editState !== "running" || this.halted) return false;
    if (this.shouldHalt(em, ep, this.editStep)) return false;
    ep.inp.clear();
    em.tick();
    this.events(em, true);
    if (ep.phase === PH_SPAWN || ep.phase === PH_FALL || !ep.alive) {
      this.editState = "done";
      if (this.editReport) this.editReport.done = true;
      return false;
    }
    return true;
  }

  /** Continue after a stop between links. */
  resume() {
    if (!this.halted) return;
    this.halted = false;
    this.resumeFrame = (this.s.mode === "edit" && this.em ? this.em : this.m).frame;
  }

  private events(m: Match, edit: boolean) {
    if (!m.events.length) return;
    const evs = m.events;
    m.events = [];
    const p = m.players[0] as Player;
    for (const [frame, , kind, data] of evs) {
      if (kind === "chain") {
        const n = (data as [number, number])[0];
        if (n === 1) {
          const ts = edit ? { leftover: 0, ac: false, pending: 0 } : this.turnStart;
          const r = analyzeChain(p.board, m.rules.target_points, ts.leftover, ts.ac ? m.rules.all_clear_bonus : 0);
          const rep: Report = { ...r, done: false, pendingBefore: ts.pending, offset: Math.min(ts.pending, r.garbage) };
          if (edit) this.editReport = rep;
          else this.report = rep;
        }
        if (this.s.popups) {
          const [col, row, color] = popOrigin(p.board, p.mark);
          const pop: Popup = { text: n > 1 ? `${n}-chain!` : "1-chain", frame, chain: n, col, row, color };
          if (edit) this.editPopup = pop;
          else this.popup = pop;
        }
      } else if (kind === "chain_end") {
        const rep = edit ? this.editReport : this.report;
        if (rep) rep.done = true;
      } else if (kind === "all_clear") {
        const pop: Popup = { text: "ALL CLEAR", frame, col: null, row: null, color: null };
        if (edit) this.editPopup = pop;
        else this.popup = pop;
      } else if (kind === "spawn" && !edit) {
        this.pushSnapshot();
        this.onTurn?.();
      }
    }
  }

  // ------------------------------------------------------------------ play actions
  press(a: string) {
    this.input.press(a);
  }
  release(a: string) {
    this.input.release(a);
  }

  /** Move the falling pair to a column (as far as it can go). Returns true if it is now there. */
  moveTo(col: number): boolean {
    const p = this.p, pc = p.piece;
    if (this.s.mode === "edit" || !pc || p.phase !== PH_FALL) return false;
    let tx = col;
    if (pc.rot === 1 && tx > W - 2) tx = W - 2;
    if (pc.rot === 3 && tx < 1) tx = 1;
    for (let i = 0; i < W && pc.x !== tx; i++) {
      const before = pc.x;
      p.shift(tx > pc.x ? 1 : -1);
      if (pc.x === before) break;
    }
    return pc.x === tx;
  }

  pieceColumns(): number[] {
    const pc = this.p.piece;
    if (!pc || this.p.phase !== PH_FALL) return [];
    const x2 = pc.x + [0, 1, 0, -1][pc.rot];
    return x2 === pc.x ? [pc.x] : [pc.x, x2];
  }

  /** Place the pair at a move index (0..21) at once: the bot's move. Returns false if it cannot be played now. */
  playMove(move: number): boolean {
    const m = this.m, p = this.p, pc = p.piece;
    if (this.s.mode === "edit" || m.over || this.halted || p.phase !== PH_FALL || !pc || move < 0 || move >= 22) return false;
    const mask = m.legalMask(0);
    let x = MOVE_X[move], rot = MOVE_ROT[move];
    if (!mask[move]) {
      // a same-colour pair: the mirrored placement is the same move
      const alt = pc.ca === pc.cc ? (rot === 2 ? moveIndex(x, 0) : rot === 3 ? moveIndex(x - 1, 1) : -1) : -1;
      if (alt < 0 || !mask[alt]) return false;
      x = MOVE_X[alt];
      rot = MOVE_ROT[alt];
    }
    this.turnStart = { leftover: p.leftover, ac: p.all_clear, pending: p.pending };
    this.input.reset();
    p.planned = [x, rot];
    p.advance();
    this.events(m, false);
    return true;
  }

  addGarbage(n: number) {
    if (n <= 0) this.p.pending = 0;
    else this.p.pending += n;
  }

  // ------------------------------------------------------------------ undo / redo
  private pushSnapshot() {
    this.undoStack.push({ m: deepClone(this.m), report: this.report ? deepClone(this.report) : null });
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
  }

  private restore(s: Snap) {
    this.m = deepClone(s.m);
    this.report = s.report ? deepClone(s.report) : null;
    this.popup = null;
    this.halted = false;
    this.input.reset();
    this.p.inp.clear();
    this.syncRules();
  }

  canUndo(): boolean {
    if (this.s.mode === "edit") return this.editState !== "editing" || this.editUndo.length > 0;
    const top = this.undoStack[this.undoStack.length - 1];
    if (!top) return false;
    return !this.atTurnStart(top) || this.undoStack.length > 1;
  }

  canRedo(): boolean {
    return this.s.mode === "edit" ? this.editRedo.length > 0 : this.redoStack.length > 0;
  }

  private atTurnStart(top: Snap): boolean {
    const p = this.p;
    return p.phase === PH_FALL && !this.m.over && (top.m.players[0] as Player).moves === p.moves;
  }

  undo() {
    if (this.s.mode === "edit") return this.editUndoStep();
    const top = this.undoStack[this.undoStack.length - 1];
    if (!top) return;
    if (this.atTurnStart(top)) {
      if (this.undoStack.length < 2) return;
      this.redoStack.push(this.undoStack.pop()!);
    } else this.redoStack = [];
    this.restore(this.undoStack[this.undoStack.length - 1]);
  }

  redo() {
    if (this.s.mode === "edit") return this.editRedoStep();
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push(s);
    this.restore(s);
  }

  // ------------------------------------------------------------------ edit actions
  private editSnapshot(board?: Board) {
    this.editUndo.push({ board: (board || this.editBoard).slice(), seq: this.m.seq.slice() });
    if (this.editUndo.length > 300) this.editUndo.shift();
    this.editRedo = [];
  }

  private editUndoStep() {
    if (this.editState !== "editing") {
      this.back();
      return;
    }
    const s = this.editUndo.pop();
    if (!s) return;
    this.editRedo.push({ board: this.editBoard.slice(), seq: this.m.seq.slice() });
    this.editBoard.set(s.board);
    if (s.seq.length === this.m.seq.length) this.m.seq.set(s.seq);
  }

  private editRedoStep() {
    if (this.editState !== "editing") this.back();
    const s = this.editRedo.pop();
    if (!s) return;
    this.editUndo.push({ board: this.editBoard.slice(), seq: this.m.seq.slice() });
    this.editBoard.set(s.board);
    if (s.seq.length === this.m.seq.length) this.m.seq.set(s.seq);
  }

  /** Continue editing from what is shown (a finished or stopped simulation's board). */
  private ensureEditing() {
    if (this.editState === "editing") return;
    if (this.editState === "running") this.finishRun();
    const result = this.editShown().slice();
    this.editSnapshot(this.preRun || this.editBoard);
    this.editBoard = result;
    this.editState = "editing";
    this.em = null;
    this.halted = false;
  }

  beginStroke(col: number, row: number) {
    this.ensureEditing();
    this.editSnapshot();
    const i = col * H + row;
    this.stroke = { erase: this.brush !== 0 && this.editBoard[i] === this.brush, changed: false };
    this.strokeAt(col, row);
  }

  strokeAt(col: number, row: number) {
    const st = this.stroke;
    if (!st || col < 0 || col >= W || row < 0 || row >= H) return;
    const i = col * H + row;
    const v = st.erase ? 0 : this.brush;
    if (this.editBoard[i] !== v) {
      this.editBoard[i] = v;
      st.changed = true;
    }
  }

  endStroke() {
    if (this.stroke && !this.stroke.changed) this.editUndo.pop();
    this.stroke = null;
  }

  /** First pair index shown in the queue: Edit mode starts with the pair in hand. */
  queueStart(): number {
    if (this.s.mode === "edit") return this.p.pair_idx;
    return this.p.piece ? this.p.pair_idx + 1 : this.p.pair_idx;
  }

  queuePairs(n: number): [number, number][] {
    const start = this.queueStart();
    return Array.from({ length: n }, (_, k) => this.m.pair(start + k));
  }

  /** Paint one blob of a queued pair (k = slot, blob 0 = bottom/axis, 1 = top). */
  paintQueue(k: number, blob: number) {
    if (this.brush < 1 || this.brush > 5) return;
    const idx = (this.queueStart() + k) % SEQ_PAIRS;
    const j = 2 * idx + (blob ? 1 : 0);
    if (this.m.seq[j] === this.brush) return;
    this.editSnapshot(this.editState === "editing" ? this.editBoard : this.preRun || this.editBoard);
    this.m.seq[j] = this.brush;
  }

  clearBoard() {
    this.ensureEditing();
    this.editSnapshot();
    this.editBoard.fill(0);
  }

  applyGravity() {
    this.ensureEditing();
    const b = this.editBoard.slice();
    if (core.gravity(b, new Int8Array(W * H)) === 0) return;
    this.editSnapshot();
    this.editBoard.set(b);
  }

  /** Simulate the edited board's chain. step = stop before every link. */
  run(step: boolean) {
    if (this.editState === "running") {
      if (!step) this.editStep = false;
      this.resume();
      return;
    }
    const src = this.editState === "done" && this.preRun ? this.preRun : this.editBoard;
    const em = new Match({ rules: this.rules(), timing: this.timing(), seed: 1, kinds: ["puyo"] });
    const ep = em.players[0] as Player;
    ep.board.set(src);
    const mx = core.gravity(ep.board, ep.fall);
    ep.setPhase(PH_DROP, mx > 0 ? dropFrames(em.timing, mx) : 0);
    this.preRun = src.slice();
    this.em = em;
    this.editReport = null;
    this.editPopup = null;
    this.editState = "running";
    this.editStep = step;
    this.halted = false;
    this.resumeFrame = -1;
  }

  private finishRun() {
    const em = this.em, ep = this.ep;
    if (!em || !ep) return;
    this.halted = false;
    for (let i = 0; i < INSTANT_CAP && this.editState === "running"; i++) {
      ep.inp.clear();
      em.tick();
      this.events(em, true);
      if (ep.phase === PH_SPAWN || ep.phase === PH_FALL || !ep.alive) this.editState = "done";
    }
    if (this.editReport) this.editReport.done = true;
  }

  /** Back to the board as it was before the simulation. */
  back() {
    if (this.editState === "editing" || !this.preRun) return;
    this.editBoard = this.preRun.slice();
    this.editState = "editing";
    this.em = null;
    this.halted = false;
  }

  // ------------------------------------------------------------------ positions and saving
  position(pairs = 16): Position {
    const board = this.s.mode === "edit" ? this.editShown() : this.p.board;
    const start = this.p.pair_idx;
    return { board: core.boardToString(board), queue: Array.from({ length: pairs }, (_, k) => this.m.pair(start + k)) };
  }

  /** Open a saved or shared position in Edit mode. */
  loadPosition(pos: Position) {
    this.newGame();
    const seq = this.m.seq;
    pos.queue.forEach(([a, c], k) => {
      if (2 * k + 1 < seq.length) {
        seq[2 * k] = a;
        seq[2 * k + 1] = c;
      }
    });
    this.p.board.set(boardFrom(pos.board));
    this.p.spawn();
    this.events(this.m, false);
    this.undoStack = [];
    this.pushSnapshot();
    this.s.mode = "edit";
    this.enterEdit();
  }

  serialize(): SavedGame {
    const p = this.p;
    return {
      v: 1, seed: this.m.seed, colors: this.m.rules.colors, seq: Array.from(this.m.seq), board: core.boardToString(p.board),
      pair_idx: p.pair_idx, score: p.score, moves: p.moves, max_chain: p.max_chain, sent: p.sent, all_clears: p.all_clears,
      all_clear: p.all_clear, leftover: p.leftover, pending: p.pending,
      edit: this.s.mode === "edit" ? core.boardToString(this.editShown()) : null,
    };
  }

  /** Restore a saved game. Returns false (and keeps the new game) when it does not fit the current options. */
  restoreSaved(d: SavedGame | null): boolean {
    if (!d || d.v !== 1 || d.colors !== this.s.colors || !Array.isArray(d.seq) || d.seq.length !== SEQ_PAIRS * 2) return false;
    if (typeof d.board !== "string" || d.board.length !== W * H) return false;
    this.newGame(d.seed);
    const p = this.p;
    this.m.seq = Int8Array.from(d.seq);
    p.board.set(boardFrom(d.board));
    Object.assign(p, {
      pair_idx: d.pair_idx | 0, score: d.score | 0, moves: d.moves | 0, max_chain: d.max_chain | 0, sent: d.sent | 0,
      all_clears: d.all_clears | 0, all_clear: !!d.all_clear, leftover: d.leftover | 0, pending: d.pending | 0,
    });
    p.spawn();
    this.m.over = !p.alive;
    if (this.m.over) this.m.winner = -1;
    this.m.events = [];
    this.undoStack = [];
    this.pushSnapshot();
    if (this.s.mode === "edit") {
      this.enterEdit();
      if (typeof d.edit === "string" && d.edit.length === W * H) this.editBoard = boardFrom(d.edit);
    }
    return true;
  }
}
