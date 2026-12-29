/** Puyo Lab's game model, without any drawing: one solo match driven by the shared rules engine
 * (puyo/engine.ts for classic 6x12, or customPuyo.ts for custom board sizes such as Tiny Puyo 10x18),
 * three modes (Live, Paused, Edit), challenge modes with modifier-scoped high scores,
 * chain speed and link-by-link stepping, undo/redo, the chain report and autosave. */
import { Match, Player, PH_FALL, PH_SPAWN, PH_DROP } from "../puyo/engine";
import { Inputs } from "../puyo/phases";
import * as core from "../puyo/core";
import { W, H, VIS, defaultRules, defaultTiming, makeSequence, dropFrames, moveIndex, MOVE_X, MOVE_ROT, Rules, Timing, Board } from "../puyo/rules";
import { deepClone } from "../util/clone";
import { randomSeed } from "../util/rng";
import { LabCountdown } from "../util/countdown";
import { ChainResult, Position } from "./chain";
import {
  CustomPuyoMatch, CustomPuyoPlayer, analyzeChainDims, firstPopsDims, willPopDims, boardToStringDims, boardFromStringDims,
  gravityDims, getHeightsDims, dropGarbageDims, newBoardDims, clampBoardSize,
} from "./customPuyo";
import { puyoChallengeMeta, puyoChallengeName, puyoModifierScope } from "./challenges";
import { RecordResult, recordScore, formatMetric } from "./highscores";
import type { SimSettings, Mode } from "./settings";

export const SEQ_PAIRS = 1024;
const INSTANT_CAP = 20000;

export type AnyPuyoMatch = Match | CustomPuyoMatch;
export type AnyPuyoPlayer = Player | CustomPuyoPlayer;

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

export interface PuyoChallengeState {
  active: boolean;
  finished: boolean;
  won: boolean;
  reason: string;
  elapsedMs: number;
  remainingMs: number;
  blobsPopped: number;
  garbageCleared: number;
  garbageSpawned: number;
  bestChain: number;
  bestChainScore: number;
  ladderTarget: number;
  ladderCleared: number;
  ladderMovesLeft: number;
  nextTrickleMs: number;
  record: RecordResult | null;
}

interface Snap {
  m: AnyPuyoMatch;
  report: Report | null;
}
interface EditSnap {
  board: Board;
  seq: Int8Array;
}

/** Saved between visits. */
export interface SavedGame {
  v: 1;
  cols?: number;
  rows?: number;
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

function popOriginDims(board: Board, mark: Int8Array, cols: number, h: number): [number | null, number | null, number | null] {
  const counts = new Map<number, [number, number, number]>();
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < h; y++) {
      const c = board[x * h + y];
      if (mark[x * h + y] === 1 && c >= 1 && c <= 5) {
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

function emptyChallengeState(): PuyoChallengeState {
  return {
    active: false, finished: false, won: false, reason: "", elapsedMs: 0, remainingMs: 0,
    blobsPopped: 0, garbageCleared: 0, garbageSpawned: 0, bestChain: 0, bestChainScore: 0,
    ladderTarget: 1, ladderCleared: 0, ladderMovesLeft: 0, nextTrickleMs: 0, record: null,
  };
}

export class SimGame {
  m!: AnyPuyoMatch;
  input: TouchInput;
  undoStack: Snap[] = [];
  redoStack: Snap[] = [];
  report: Report | null = null;
  popup: Popup | null = null;
  halted = false; // stopped between two links (step through chains)
  private resumeFrame = -1;
  private acc = 0;
  countdown = new LabCountdown();
  private chainAcc = 0;
  private turnStart = { leftover: 0, ac: false, pending: 0 };
  // edit mode
  editBoard: Board = core.newBoard();
  editState: EditState = "editing";
  editUndo: EditSnap[] = [];
  editRedo: EditSnap[] = [];
  em: AnyPuyoMatch | null = null; // scratch match that runs the simulated chain
  editReport: Report | null = null;
  editPopup: Popup | null = null;
  editStep = false;
  preRun: Board | null = null;
  brush = 1; // 1..5 colours, 6 garbage, 0 eraser
  private stroke: { erase: boolean; changed: boolean } | null = null;
  /** Live state for the active challenge mode. */
  ch: PuyoChallengeState = emptyChallengeState();
  /** Cumulative play time (ms) and blobs popped for live statistics across all modes. */
  playMs = 0;
  totalBlobsPopped = 0;
  /** Called when a turn starts (autosave). */
  onTurn: (() => void) | null = null;
  /** Called once when a challenge finishes (win, time up, or top out). */
  onChallengeEnd: ((st: PuyoChallengeState) => void) | null = null;

  constructor(public s: SimSettings) {
    this.input = new TouchInput(s.das_delay, s.das_repeat);
    this.newGame();
  }

  get cols(): number {
    return this.m instanceof CustomPuyoMatch ? this.m.cols : W;
  }
  get vis(): number {
    return this.m instanceof CustomPuyoMatch ? this.m.vis : VIS;
  }
  get bh(): number {
    return this.vis + 1;
  }
  get isClassicBoard(): boolean {
    return this.cols === W && this.vis === VIS;
  }
  get isChallenge(): boolean {
    return this.s.challenge.id !== "free";
  }

  get p(): AnyPuyoPlayer {
    return this.m.players[0] as AnyPuyoPlayer;
  }
  get ep(): AnyPuyoPlayer | null {
    return this.em ? (this.em.players[0] as AnyPuyoPlayer) : null;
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
    this.p.gravity = this.s.mode === "live" || this.isChallenge;
  }

  private createMatch(cols: number, vis: number, seed: number): AnyPuyoMatch {
    if (cols === W && vis === VIS) {
      const m = new Match({ rules: this.rules(), timing: this.timing(), seed, kinds: ["puyo"] });
      m.seq = makeSequence(seed, this.s.colors, SEQ_PAIRS, this.s.first3);
      return m;
    }
    return new CustomPuyoMatch({ cols, vis, rules: this.rules(), timing: this.timing(), seed, seqLen: SEQ_PAIRS });
  }

  newGame(seed?: number) {
    const [cols, vis] = clampBoardSize(this.s.cols, this.s.rows);
    this.s.cols = cols;
    this.s.rows = vis;
    if (this.isChallenge) this.s.mode = "live";
    const sd = seed ?? (this.isChallenge ? randomSeed() : (this.s.seed ?? randomSeed()));
    this.m = this.createMatch(cols, vis, sd);
    this.editBoard = newBoardDims(cols, vis + 1);
    this.undoStack = [];
    this.redoStack = [];
    this.report = null;
    this.popup = null;
    this.halted = false;
    this.playMs = 0;
    this.totalBlobsPopped = 0;
    this.input.reset();
    this.initChallenge();
    this.syncRules();
    this.p.spawn();
    this.events(this.m, false);
    if (this.s.mode === "edit" && !this.isChallenge) this.enterEdit();
    this.countdown.newGame();
    this.startCountdown();
  }

  restart() {
    this.newGame(this.isChallenge ? undefined : this.m.seed);
  }

  private initChallenge() {
    const c = this.s.challenge;
    this.ch = emptyChallengeState();
    if (c.id === "free") return;
    this.ch.active = true;
    if (c.id === "score_rush" || c.id === "chain_crucible" || c.id === "fever_frenzy") {
      this.ch.remainingMs = c.time_limit * 1000;
    } else if (c.id === "chain_ladder") {
      this.ch.ladderTarget = 1;
      this.ch.ladderCleared = 0;
      if (c.ladder_style === "timed") this.ch.remainingMs = c.ladder_budget * 1000;
      else this.ch.ladderMovesLeft = c.ladder_budget;
    }
    if (c.id === "fever_frenzy") {
      this.ch.nextTrickleMs = this.feverIntervalMs();
    }
    if (c.id === "garbage_gauntlet") {
      const cols = this.cols, h = this.bh;
      const initRows = Math.max(2, Math.min(4, Math.floor(this.vis / 4)));
      const initBlobs = c.target_garbage > 0 ? Math.min(c.target_garbage, initRows * cols) : initRows * cols;
      this.seedBoardGarbage(initBlobs);
      this.ch.garbageSpawned = initBlobs;
      this.ch.nextTrickleMs = 4500;
    }
  }

  private feverIntervalMs(): number {
    const i = this.s.challenge.intensity;
    return i === "gentle" ? 8000 : i === "intense" ? 3200 : 5200;
  }

  private seedBoardGarbage(count: number) {
    if (count <= 0) return;
    const p = this.p;
    const cols = this.cols, h = this.bh;
    const hs = new Int32Array(cols);
    getHeightsDims(p.board, cols, h, hs);
    const perm = Int8Array.from(this.m.rng.permutation(cols));
    dropGarbageDims(p.board, hs, cols, h, count, perm, new Int8Array(cols * h));
  }

  private countBoardGarbage(): number {
    const b = this.p.board;
    let n = 0;
    for (let i = 0; i < b.length; i++) if (b[i] === 6) n++;
    return n;
  }

  /** 3, 2, 1 if the game is about to run by itself (Live or a challenge) and has not started yet. */
  private startCountdown() {
    this.countdown.begin(this.s.mode === "live", this.p.moves);
  }

  // ------------------------------------------------------------------ modes
  setMode(mode: Mode) {
    if (this.isChallenge && mode !== "live") return;
    const was = this.s.mode;
    if (was === mode) return;
    if (was === "edit") this.applyEdit();
    this.s.mode = mode;
    if (mode === "edit") this.enterEdit();
    this.input.reset();
    this.p.gravity = mode === "live";
    this.startCountdown();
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
    if (this.isChallenge) return;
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
    const mx = gravityDims(p.board, this.cols, this.bh, p.fall);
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
    if (this.countdown.left > 0) {
      while (this.acc >= 1 && this.countdown.left > 0) {
        this.acc -= 1;
        this.countdown.tick(this.p.moves);
      }
      this.input.queue = []; // taps during the countdown don't carry into the game
      return;
    }
    if (!this.m.over && this.s.mode !== "edit") {
      if (this.ch.active || this.p.moves > 0) this.playMs += dtMs;
    }
    if (this.ch.active && !this.ch.finished && !this.m.over) {
      this.tickChallengeClock(dtMs);
    }
    while (this.acc >= 1) {
      this.acc -= 1;
      this.countdown.tick(this.p.moves);
      this.frame();
    }
  }

  private tickChallengeClock(dtMs: number) {
    const ch = this.ch;
    const c = this.s.challenge;
    ch.elapsedMs += dtMs;
    if (c.id === "score_rush" || c.id === "chain_crucible" || c.id === "fever_frenzy" || (c.id === "chain_ladder" && c.ladder_style === "timed")) {
      ch.remainingMs = Math.max(0, ch.remainingMs - dtMs);
      if (ch.remainingMs <= 0) {
        this.finishChallenge(c.id !== "chain_ladder", "Time's up!");
        return;
      }
    }
    if (c.id === "fever_frenzy" && ch.elapsedMs >= ch.nextTrickleMs) {
      const amount = c.intensity === "intense" ? Math.round(this.cols * 1.5) : this.cols;
      this.p.pending += amount;
      ch.nextTrickleMs += this.feverIntervalMs();
    }
    if (c.id === "garbage_gauntlet" && ch.elapsedMs >= ch.nextTrickleMs) {
      const onBoard = this.countBoardGarbage() + this.p.pending;
      const wantOnBoard = Math.max(this.cols * 2, Math.floor((this.cols * this.vis) / 4));
      if (onBoard < wantOnBoard) {
        const remaining = c.target_garbage > 0 ? c.target_garbage - ch.garbageSpawned : this.cols * 2;
        const drop = Math.min(remaining, this.cols);
        if (drop > 0) {
          this.p.pending += drop;
          ch.garbageSpawned += drop;
        }
      }
      ch.nextTrickleMs += 3800;
    }
  }

  private finishChallenge(won: boolean, reason: string) {
    const ch = this.ch;
    if (!ch.active || ch.finished) return;
    ch.finished = true;
    ch.won = won;
    ch.reason = reason;
    this.m.over = true;
    this.m.winner = won ? 0 : -1;

    const c = this.s.challenge;
    const meta = puyoChallengeMeta(c.id, c);
    const p = this.p;
    let value = 0;
    let secondary: number | undefined;
    let secondaryLabel: string | undefined;
    let eligible = true;

    if (c.id === "score_rush" || c.id === "fever_frenzy") {
      value = p.score;
      secondary = p.max_chain;
      secondaryLabel = "max chain";
      eligible = value > 0;
    } else if (c.id === "chain_crucible") {
      value = ch.bestChain;
      secondary = ch.bestChainScore;
      secondaryLabel = "chain pts";
      eligible = value > 0;
    } else if (c.id === "pop_blitz") {
      value = Math.round(ch.elapsedMs);
      secondary = p.moves;
      secondaryLabel = "pairs";
      eligible = won;
    } else if (c.id === "chain_ladder") {
      value = ch.ladderCleared;
      secondary = p.score;
      secondaryLabel = "score";
      eligible = value > 0;
    } else if (c.id === "garbage_gauntlet") {
      if (c.target_garbage > 0) {
        value = Math.round(ch.elapsedMs);
        secondary = p.moves;
        secondaryLabel = "pairs";
        eligible = won;
      } else {
        value = ch.garbageCleared;
        secondary = p.score;
        secondaryLabel = "score";
        eligible = value > 0;
      }
    }

    if (eligible) {
      const scope = puyoModifierScope(c, {
        cols: this.cols, rows: this.vis, colors: this.s.colors, first3: this.s.first3,
        target_points: this.s.target_points, fever: this.s.fever, fall_interval: this.s.fall_interval,
        no_animations: this.s.no_animations,
      });
      const summaryParts = [
        `${p.moves} pairs`,
        p.max_chain ? `max ${p.max_chain}-ch` : "",
        `${p.score.toLocaleString("en-US")} pts`,
      ].filter(Boolean);
      ch.record = recordScore({
        game: "puyo",
        modeId: c.id,
        modeName: puyoChallengeName(c),
        mods: scope.mods,
        modLabel: scope.label,
        metric: meta.metric,
        lowerIsBetter: meta.lowerIsBetter,
        entry: {
          value,
          secondary,
          secondaryLabel,
          elapsedMs: Math.round(ch.elapsedMs),
          pieces: p.moves,
          date: Date.now(),
          summary: summaryParts.join(" · "),
        },
      });
    }
    this.onChallengeEnd?.(ch);
  }

  /** Summary metric string for the active challenge HUD. */
  challengeMetricText(): string {
    const ch = this.ch;
    const c = this.s.challenge;
    if (!ch.active) return "";
    if (c.id === "score_rush" || c.id === "fever_frenzy") return formatMetric(this.p.score, "score");
    if (c.id === "chain_crucible") return ch.bestChain ? `${ch.bestChain}-chain` : "0-chain";
    if (c.id === "pop_blitz") return `${ch.blobsPopped} / ${c.target_blobs} blobs`;
    if (c.id === "chain_ladder") return `Target: ${ch.ladderTarget}-chain (best ${ch.ladderCleared})`;
    if (c.id === "garbage_gauntlet") {
      return c.target_garbage > 0 ? `${ch.garbageCleared} / ${c.target_garbage} cleared` : `${ch.garbageCleared} cleared`;
    }
    return "";
  }

  private frame() {
    const edit = this.s.mode === "edit" && !this.isChallenge;
    if (edit && (this.editState !== "running" || !this.em)) return;
    const m = edit ? this.em! : this.m;
    const tick = edit ? () => this.tickEdit() : () => this.tickMain();
    const pl = () => m.players[0] as AnyPuyoPlayer;
    if (pl().phase === PH_FALL) {
      const going = tick();
      if (!this.s.no_animations || !going) return;
      if (pl().phase === PH_FALL) return;
    }
    const sp = this.s.no_animations ? 0 : this.isChallenge ? 1 : this.s.chain_speed;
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
  private shouldHalt(m: AnyPuyoMatch, p: AnyPuyoPlayer, enabled: boolean): boolean {
    if (!enabled || this.isChallenge || p.phase !== PH_DROP || m.frame + 1 < p.phase_end || this.resumeFrame === m.frame) return false;
    if (!willPopDims(p.board, this.cols, this.vis)) return false;
    this.halted = true;
    return true;
  }

  private tickMain(): boolean {
    const m = this.m, p = this.p;
    if (m.over || this.halted) return false;
    if (p.phase === PH_FALL) this.turnStart = { leftover: p.leftover, ac: p.all_clear, pending: p.pending };
    if (this.shouldHalt(m, p, this.s.step_chains)) return false;
    // (without animations the phases between two pairs run within one frame: held keys must not count them as time)
    if (p.phase === PH_FALL || !this.s.no_animations) this.input.apply(p.inp);
    const live = this.s.mode === "live" || this.isChallenge;
    if (!live && p.phase === PH_FALL && p.piece) {
      if (p.inp.hard || p.inp.down) {
        p.inp.down = false;
        p.inp.hard = true;
      } else {
        if (m instanceof CustomPuyoMatch) m.idleInputs();
        else m.idleInputs(0);
        m.frame++; // keeps popups fading; nothing else runs on the clock while the pair waits
        return false;
      }
    }
    p.gravity = live;
    m.tick();
    this.events(m, false);
    if (m.over && this.ch.active && !this.ch.finished) {
      this.finishChallenge(false, "Topped out");
    }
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

  private events(m: AnyPuyoMatch, edit: boolean) {
    if (!m.events.length) return;
    const evs = m.events;
    m.events = [];
    const p = m.players[0] as AnyPuyoPlayer;
    const cols = this.cols, vis = this.vis, bh = this.bh;
    for (const [frame, , kind, data] of evs) {
      if (kind === "chain") {
        const n = (data as number[])[0];
        if (n === 1) {
          const ts = edit ? { leftover: 0, ac: false, pending: 0 } : this.turnStart;
          const r = analyzeChainDims(p.board, cols, vis, m.rules.target_points, ts.leftover, ts.ac ? m.rules.all_clear_bonus : 0);
          const rep: Report = { ...r, done: false, pendingBefore: ts.pending, offset: Math.min(ts.pending, r.garbage) };
          if (edit) this.editReport = rep;
          else this.report = rep;
        }
        if (!edit) {
          const rep = this.report;
          const link = rep?.links[n - 1];
          if (link) {
            this.totalBlobsPopped += link.popped;
            if (this.ch.active && !this.ch.finished) {
              this.ch.blobsPopped += link.popped;
              this.ch.garbageCleared += link.garbageCleared;
              if (this.s.challenge.id === "pop_blitz" && this.ch.blobsPopped >= this.s.challenge.target_blobs) {
                this.finishChallenge(true, `${this.s.challenge.target_blobs} blobs popped!`);
              } else if (
                this.s.challenge.id === "garbage_gauntlet" &&
                this.s.challenge.target_garbage > 0 &&
                this.ch.garbageCleared >= this.s.challenge.target_garbage
              ) {
                this.finishChallenge(true, `All ${this.s.challenge.target_garbage} garbage cleared!`);
              }
            }
          }
        }
        if (this.s.popups) {
          const [col, row, color] = popOriginDims(p.board, p.mark, cols, bh);
          const pop: Popup = { text: n > 1 ? `${n}-chain!` : "1-chain", frame, chain: n, col, row, color };
          if (edit) this.editPopup = pop;
          else this.popup = pop;
        }
      } else if (kind === "chain_end") {
        const rep = edit ? this.editReport : this.report;
        if (rep) rep.done = true;
        if (!edit && this.ch.active && !this.ch.finished) {
          const [chainLen, chainScore] = data as [number, number];
          if (chainLen > this.ch.bestChain || (chainLen === this.ch.bestChain && chainScore > this.ch.bestChainScore)) {
            this.ch.bestChain = chainLen;
            this.ch.bestChainScore = chainScore;
          }
          if (this.s.challenge.id === "chain_ladder" && chainLen >= this.ch.ladderTarget) {
            this.ch.ladderCleared = this.ch.ladderTarget;
            this.ch.ladderTarget++;
            if (this.s.challenge.ladder_style === "timed") {
              this.ch.remainingMs += (15 + 3 * this.ch.ladderCleared) * 1000;
            } else {
              this.ch.ladderMovesLeft = this.s.challenge.ladder_budget + 1; // +1 because spawn decrements
            }
            if (this.s.popups) {
              this.popup = { text: `RUNG ${this.ch.ladderCleared}!`, frame, col: null, row: null, color: null };
            }
          }
        }
      } else if (kind === "all_clear") {
        const pop: Popup = { text: "ALL CLEAR", frame, col: null, row: null, color: null };
        if (edit) this.editPopup = pop;
        else this.popup = pop;
      } else if (kind === "spawn" && !edit) {
        if (this.ch.active && !this.ch.finished && this.s.challenge.id === "chain_ladder" && this.s.challenge.ladder_style === "pieces" && p.moves > 0) {
          this.ch.ladderMovesLeft--;
          if (this.ch.ladderMovesLeft <= 0) {
            this.finishChallenge(false, "Out of pairs for this rung!");
            continue;
          }
        }
        if (!this.isChallenge) this.pushSnapshot();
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
    if (this.countdown.left > 0) return false;
    const p = this.p, pc = p.piece;
    const cols = this.cols;
    if (this.s.mode === "edit" || !pc || p.phase !== PH_FALL) return false;
    let tx = col;
    if (pc.rot === 1 && tx > cols - 2) tx = cols - 2;
    if (pc.rot === 3 && tx < 1) tx = 1;
    for (let i = 0; i < cols && pc.x !== tx; i++) {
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

  /** Place the pair at a move index (0..21) at once: the bot's move (Classic 6x12 free play only). */
  playMove(move: number): boolean {
    if (this.isChallenge || !this.isClassicBoard || this.countdown.left > 0) return false;
    const m = this.m as Match, p = this.p as Player, pc = p.piece;
    if (this.s.mode === "edit" || m.over || this.halted || p.phase !== PH_FALL || !pc || move < 0 || move >= 22) return false;
    const mask = m.legalMask(0);
    let x = MOVE_X[move], rot = MOVE_ROT[move];
    if (!mask[move]) {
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
    if (this.isChallenge) return;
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
    if (this.isChallenge) return false;
    if (this.s.mode === "edit") return this.editState !== "editing" || this.editUndo.length > 0;
    const top = this.undoStack[this.undoStack.length - 1];
    if (!top) return false;
    return !this.atTurnStart(top) || this.undoStack.length > 1;
  }

  canRedo(): boolean {
    if (this.isChallenge) return false;
    return this.s.mode === "edit" ? this.editRedo.length > 0 : this.redoStack.length > 0;
  }

  private atTurnStart(top: Snap): boolean {
    const p = this.p;
    return p.phase === PH_FALL && !this.m.over && (top.m.players[0] as AnyPuyoPlayer).moves === p.moves;
  }

  undo() {
    if (this.isChallenge) return;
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
    if (this.isChallenge) return;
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
    const i = col * this.bh + row;
    this.stroke = { erase: this.brush !== 0 && this.editBoard[i] === this.brush, changed: false };
    this.strokeAt(col, row);
  }

  strokeAt(col: number, row: number) {
    const st = this.stroke;
    if (!st || col < 0 || col >= this.cols || row < 0 || row >= this.bh) return;
    const i = col * this.bh + row;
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
    if (gravityDims(b, this.cols, this.bh, new Int8Array(this.cols * this.bh)) === 0) return;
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
    const em = this.createMatch(this.cols, this.vis, 1);
    const ep = em.players[0] as AnyPuyoPlayer;
    ep.board.set(src);
    const mx = gravityDims(ep.board, this.cols, this.bh, ep.fall);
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
    return {
      board: boardToStringDims(board),
      queue: Array.from({ length: pairs }, (_, k) => this.m.pair(start + k)),
      cols: this.cols,
      rows: this.vis,
    };
  }

  /** Open a saved or shared position in Edit mode. */
  loadPosition(pos: Position) {
    if (pos.cols && pos.rows) {
      [this.s.cols, this.s.rows] = clampBoardSize(pos.cols, pos.rows);
    }
    this.s.challenge.id = "free";
    this.newGame();
    const seq = this.m.seq;
    pos.queue.forEach(([a, c], k) => {
      if (2 * k + 1 < seq.length) {
        seq[2 * k] = a;
        seq[2 * k + 1] = c;
      }
    });
    this.p.board.set(boardFromStringDims(pos.board, this.cols, this.bh));
    this.p.spawn();
    this.events(this.m, false);
    this.undoStack = [];
    this.pushSnapshot();
    this.s.mode = "edit";
    this.enterEdit();
    this.startCountdown();
  }

  serialize(): SavedGame {
    const p = this.p;
    return {
      v: 1, cols: this.cols, rows: this.vis, seed: this.m.seed, colors: this.m.rules.colors,
      seq: Array.from(this.m.seq), board: boardToStringDims(p.board),
      pair_idx: p.pair_idx, score: p.score, moves: p.moves, max_chain: p.max_chain, sent: p.sent, all_clears: p.all_clears,
      all_clear: p.all_clear, leftover: p.leftover, pending: p.pending,
      edit: this.s.mode === "edit" ? boardToStringDims(this.editShown()) : null,
    };
  }

  /** Restore a saved game. Returns false (and keeps the new game) when it does not fit the current options. */
  restoreSaved(d: SavedGame | null): boolean {
    if (this.isChallenge) return false;
    if (!d || d.v !== 1 || d.colors !== this.s.colors || !Array.isArray(d.seq) || d.seq.length !== SEQ_PAIRS * 2) return false;
    const cols = d.cols ?? W, vis = d.rows ?? VIS, bh = vis + 1;
    if (cols !== this.s.cols || vis !== this.s.rows) return false;
    if (typeof d.board !== "string" || d.board.length !== cols * bh) return false;
    this.newGame(d.seed);
    const p = this.p;
    this.m.seq = Int8Array.from(d.seq);
    p.board.set(boardFromStringDims(d.board, cols, bh));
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
      if (typeof d.edit === "string" && d.edit.length === cols * bh) this.editBoard = boardFromStringDims(d.edit, cols, bh);
    }
    this.startCountdown();
    return true;
  }
}

export { firstPopsDims, analyzeChainDims, boardToStringDims };
