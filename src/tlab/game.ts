/** Tetris Lab's game model: solo Tetris driven by the shared Match/TetrisPlayer engine,
 * four modes (Live, Paused, Edit, Opening Trainer), seven creative Challenge Modes with strict
 * modifier-scoped high scores, undo/redo, clear history breakdown, garbage/cheese practice,
 * saved positions and shareable links. */
import { Match, PH_FALL, PH_SPAWN, PH_CLEAR } from "../puyo/engine";
import { Inputs } from "../puyo/phases";
import * as tc from "../tetris/core";
import { TetrisPlayer } from "../tetris/engine";
import {
  W, H, VIS, N_PIECES, PIECE_NAMES, GARBAGE_COLOR, TS_NONE, TS_MINI, TS_FULL,
  defaultTetrisRules, defaultTetrisTiming, withoutTetrisAnimations, makePieces, TetrisRules, TetrisTiming, gaugeNuisance, cdx, cdy,
} from "../tetris/rules";
import * as openbook from "../tetris/openbook";
import { deepClone } from "../util/clone";
import { randomSeed, Rng } from "../util/rng";
import { LabCountdown } from "../util/countdown";
import { storage } from "../util/storage";
import { tetrisChallengeMeta, tetrisChallengeName, tetrisModifierScope, marathonGravity } from "../sim/challenges";
import { RecordResult, recordScore, formatMetric } from "../sim/highscores";
import type { TMove } from "../types";
import type { TLabSettings, TLabMode } from "./settings";

const INSTANT_CAP = 2000;
const OPENER_STATS_KEY = "tlab:opener-stats";

/** Touch/keyboard state -> per-frame Tetris inputs with DAS/ARR. */
export class TetrisInput {
  held = new Set<string>();
  queue: string[] = [];
  dasDir: string | null = null;
  dasT = 0;
  constructor(public delay = 10, public repeat = 2) {}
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
    for (const a of this.queue) if (a in inp) (inp as any)[a] = true;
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

export interface ClearLogItem {
  label: string;
  lines: number;
  spin: number;
  b2b: boolean;
  combo: number;
  pc: boolean;
  attack: number;
  gaugeNuisance: number;
  piece: number;
  frame: number;
}

export interface OpenerMastery {
  drills: number;
  clean: number;
  streak: number;
  bestMs: number | null;
}

export interface OpenerState {
  target: string;
  plan: openbook.BookPlan | null;
  status: "building" | "complete" | "off_book";
  stageTitle: string;
  placed: number;
  total: number;
  stagesCompleted: number;
  mistakes: number;
  startMs: number;
  elapsedMs: number;
  peek: boolean;
  message: string;
}

export interface TetrisChallengeState {
  active: boolean;
  finished: boolean;
  won: boolean;
  reason: string;
  elapsedMs: number;
  remainingMs: number;
  totalAttack: number;
  maxCombo: number;
  cheeseSpawned: number;
  cheeseCleared: number;
  level: number;
  record: RecordResult | null;
}

export interface TPosition {
  board: string; // W*VIS chars '0'..'8' (column-major, rows 0..19)
  queue: number[];
  hold: number;
}

export interface SavedTGame {
  v: 1;
  seed: number;
  pieces: number[];
  colors: number[];
  piece_idx: number;
  hold_piece: number;
  can_hold: boolean;
  score: number;
  lines: number;
  moves: number;
  b2b: number;
  combo: number;
  tspins: number;
  tetrises: number;
  pcs: number;
  editColors: number[] | null;
}

interface TSnap {
  m: Match;
  history: ClearLogItem[];
  opener: { stagesCompleted: number; mistakes: number; status: "building" | "complete" | "off_book" } | null;
}
interface TEditSnap {
  colors: Int8Array;
  pieces: Int8Array;
  hold: number;
}

export function clearLabel(info: { lines: number; spin: number; b2b: boolean; combo: number; pc: boolean }): string {
  const words = ["", "Single", "Double", "Triple", "Tetris"];
  let base: string;
  if (info.spin === TS_FULL) base = "T-Spin " + ["Zero", "Single", "Double", "Triple"][Math.min(Math.max(info.lines, 0), 3)];
  else if (info.spin === TS_MINI) base = "Mini T-Spin" + (info.lines > 0 ? " " + (words[info.lines] || "") : "");
  else base = words[info.lines] || `${info.lines}L`;
  const tags: string[] = [];
  if (info.b2b) tags.push("B2B");
  if (info.combo >= 1) tags.push(`${info.combo}C`);
  if (info.pc) tags.push("PC");
  return tags.length ? `${base} · ${tags.join(" ")}` : base;
}

export function encodeTPosition(pos: TPosition): string {
  const b = pos.board.replace(/0+$/, "");
  const q = pos.queue.map((p) => PIECE_NAMES[p] || "I").join("");
  const h = pos.hold >= 0 ? PIECE_NAMES[pos.hold] : "";
  return `tb=${b}&q=${q}${h ? `&h=${h}` : ""}`;
}

export function decodeTPosition(s: string): TPosition | null {
  const params = new URLSearchParams(s.replace(/^[#?]/, ""));
  const b = params.get("tb");
  if (b === null || !/^[0-8]*$/.test(b) || b.length > W * VIS) return null;
  const qStr = (params.get("q") || "").toUpperCase();
  const queue: number[] = [];
  for (const ch of qStr) {
    const idx = PIECE_NAMES.indexOf(ch);
    if (idx < 0) return null;
    queue.push(idx);
  }
  const hStr = (params.get("h") || "").toUpperCase();
  const hold = hStr ? PIECE_NAMES.indexOf(hStr[0]) : -1;
  return { board: b.padEnd(W * VIS, "0"), queue, hold };
}

function emptyChallenge(): TetrisChallengeState {
  return {
    active: false, finished: false, won: false, reason: "", elapsedMs: 0, remainingMs: 0,
    totalAttack: 0, maxCombo: 0, cheeseSpawned: 0, cheeseCleared: 0, level: 1, record: null,
  };
}

function emptyOpener(target: string): OpenerState {
  return {
    target, plan: null, status: "building", stageTitle: target === "any" ? "Any Opener" : target,
    placed: 0, total: 0, stagesCompleted: 0, mistakes: 0, startMs: 0, elapsedMs: 0, peek: false, message: "",
  };
}

export function loadOpenerMastery(): Record<string, OpenerMastery> {
  return storage.get<Record<string, OpenerMastery>>(OPENER_STATS_KEY, {});
}

function recordOpenerCompletion(opener: string, clean: boolean, elapsedMs: number) {
  const all = loadOpenerMastery();
  const cur: OpenerMastery = all[opener] || { drills: 0, clean: 0, streak: 0, bestMs: null };
  cur.drills++;
  if (clean) {
    cur.clean++;
    cur.streak++;
    if (cur.bestMs === null || elapsedMs < cur.bestMs) cur.bestMs = Math.round(elapsedMs);
  } else {
    cur.streak = 0;
  }
  all[opener] = cur;
  storage.set(OPENER_STATS_KEY, all);
}

/** Sync bitboard rows from colors array (x*H + y). */
function colorsToBoard(colors: Int8Array): tc.TBoard {
  const b = tc.newTBoard();
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) if (colors[x * H + y] !== 0) row |= 1 << x;
    b[y] = row;
  }
  return b;
}

export class TLabGame {
  m!: Match;
  input: TetrisInput;
  undoStack: TSnap[] = [];
  redoStack: TSnap[] = [];
  history: ClearLogItem[] = [];
  popup: any = null;
  private acc = 0;
  countdown = new LabCountdown();
  private clearAcc = 0;
  // edit mode
  editColors: Int8Array = new Int8Array(W * H);
  editUndo: TEditSnap[] = [];
  editRedo: TEditSnap[] = [];
  brush = 1; // 1..7 piece colours, 8 garbage, 0 eraser
  private stroke: { erase: boolean; changed: boolean } | null = null;
  // opener trainer
  private book: openbook.Book | null = null;
  opener: OpenerState = emptyOpener("TKI");
  private prevOpenerPlan: openbook.BookPlan | null = null;
  // challenge
  ch: TetrisChallengeState = emptyChallenge();
  /** Cumulative play time (ms) and attack lines for live statistics across all modes. */
  playMs = 0;
  totalAttack = 0;
  bestCombo = 0;
  private cheeseRng = new Rng(1);
  private lastCheeseHole = -1;
  onTurn: (() => void) | null = null;
  onChallengeEnd: ((st: TetrisChallengeState) => void) | null = null;

  constructor(public s: TLabSettings) {
    this.input = new TetrisInput(s.das, s.arr);
    this.newGame();
  }

  get p(): TetrisPlayer {
    return this.m.players[0] as TetrisPlayer;
  }

  get isChallenge(): boolean {
    return this.s.challenge.id !== "free";
  }

  trules(): TetrisRules {
    return {
      ...defaultTetrisRules(),
      next_count: this.s.next_count,
      hold: this.s.hold,
      hard_drop: true,
      randomizer: this.s.mode === "opener" ? "bag" : this.s.randomizer,
      tspin_minis: this.s.tspin_minis,
      b2b_bonus: this.s.b2b_bonus,
      combo_table: this.s.combo_table,
    };
  }

  ttiming(): TetrisTiming {
    const t = {
      ...defaultTetrisTiming(),
      gravity: this.s.challenge.id === "marathon_ascent" ? marathonGravity(this.ch.level || 1) : this.s.gravity,
      soft_drop: this.s.soft_drop,
      lock_delay: this.s.lock_delay,
      move_resets: this.s.move_resets,
      das: this.s.das,
      arr: this.s.arr,
    };
    return this.s.no_animations ? withoutTetrisAnimations(t) : t;
  }

  syncRules() {
    const r = this.trules();
    Object.assign(this.m.trules, r);
    Object.assign(this.p.rules, r);
    this.m.tparams = tc.attackParams(this.m.trules);
    const t = this.ttiming();
    Object.assign(this.m.ttiming, t);
    this.input.delay = this.s.das;
    this.input.repeat = this.s.arr;
    this.p.gravity = this.s.mode === "live" || this.isChallenge;
  }

  /** Pick a seed whose opening 7-bag is guaranteed buildable for the selected opener. */
  private pickOpenerSeed(target: string): number {
    const base = randomSeed();
    if (!this.s.opener_smart_bag || target === "any" || !openbook.NAMES.includes(target)) return base;
    const book = new openbook.Book([target], target, 0, new Rng(1), this.s.tspin_minis);
    const empty = tc.newTBoard();
    const tr = this.trules();
    for (let k = 0; k < 140; k++) {
      const sd = (base + k * 7919) >>> 0;
      const pieces = makePieces(sd, 28, "bag");
      const obs: any = {
        kind: "tetris", board: empty, piece: pieces[0], queue: Array.from(pieces.slice(1, 7)),
        hold: -1, can_hold: this.s.hold, b2b: 0, combo: -1, pending: 0, rules: tr, move_no: 0, bag_left: [pieces[6]],
      };
      const plan = book.plan(obs, this.s.hold);
      if (plan && (plan.complete || plan.inbook >= 6)) return sd;
    }
    return base;
  }

  newGame(seed?: number) {
    if (this.isChallenge) this.s.mode = "live";
    const isOpener = this.s.mode === "opener" && !this.isChallenge;
    const sd = seed ?? (isOpener ? this.pickOpenerSeed(this.s.opener_target) : this.isChallenge ? randomSeed() : (this.s.seed ?? randomSeed()));
    this.m = new Match({ trules: this.trules(), ttiming: this.ttiming(), seed: sd, kinds: ["tetris"] });
    this.undoStack = [];
    this.redoStack = [];
    this.history = [];
    this.popup = null;
    this.playMs = 0;
    this.totalAttack = 0;
    this.bestCombo = 0;
    this.input.reset();
    this.initChallenge();
    this.initOpener();
    this.syncRules();
    this.p.spawn();
    this.events(this.m);
    if (isOpener) this.refreshOpenerState(false);
    if (this.s.mode === "edit" && !this.isChallenge) this.enterEdit();
    this.countdown.newGame();
    this.startCountdown();
  }

  restart() {
    this.newGame(this.isChallenge || this.s.mode === "opener" ? undefined : this.m.seed);
  }

  private initOpener() {
    const target = this.s.opener_target;
    this.opener = emptyOpener(target);
    this.prevOpenerPlan = null;
    if (this.s.mode === "opener" && !this.isChallenge) {
      const names = target === "any" || !openbook.NAMES.includes(target) ? openbook.CLASSIC : [target];
      const prefer = target === "any" || !openbook.NAMES.includes(target) ? null : target;
      this.book = new openbook.Book(names, prefer, 0, new Rng(this.m.seed + 3), this.s.tspin_minis);
    } else {
      this.book = null;
    }
  }

  private initChallenge() {
    const c = this.s.challenge;
    this.ch = emptyChallenge();
    if (c.id === "free") return;
    this.ch.active = true;
    this.ch.level = 1;
    if (c.id === "ultra_surge" || c.id === "line_harvest" || c.id === "spin_doctor" || c.id === "combo_tower") {
      this.ch.remainingMs = c.time_limit * 1000;
    }
    if (c.id === "cheese_carver") {
      this.cheeseRng = new Rng(this.m.seed + 99991);
      this.lastCheeseHole = -1;
      const init = Math.min(c.target_lines, c.cheese_height);
      this.injectCheese(init);
    }
  }

  private countGarbageRows(): number {
    let n = 0;
    for (let y = 0; y < H; y++) {
      let hasG = false;
      for (let x = 0; x < W; x++) if (this.p.colors[x * H + y] === GARBAGE_COLOR) { hasG = true; break; }
      if (hasG) n++;
    }
    return n;
  }

  private injectCheese(n: number) {
    const p = this.p;
    for (let k = 0; k < n; k++) {
      let hole = this.cheeseRng.integers(W);
      if (hole === this.lastCheeseHole) hole = (hole + 1 + this.cheeseRng.integers(W - 1)) % W;
      this.lastCheeseHole = hole;
      const over = tc.addGarbage(p.board, 1, hole);
      for (let x = 0; x < W; x++) {
        for (let y = H - 1; y >= 1; y--) p.colors[x * H + y] = p.colors[x * H + y - 1];
        p.colors[x * H] = GARBAGE_COLOR;
      }
      p.colors[hole * H] = 0;
      this.ch.cheeseSpawned++;
      if (over) {
        p.die("garbage out");
        break;
      }
    }
  }

  private topUpCheese() {
    if (this.s.challenge.id !== "cheese_carver" || !this.ch.active || this.ch.finished) return;
    const c = this.s.challenge;
    const current = this.countGarbageRows();
    this.ch.cheeseCleared = Math.max(0, this.ch.cheeseSpawned - current);
    if (this.ch.cheeseCleared >= c.target_lines) {
      this.finishChallenge(true, `All ${c.target_lines} cheese lines carved!`);
      return;
    }
    const remainingToSpawn = c.target_lines - this.ch.cheeseSpawned;
    if (remainingToSpawn > 0 && current < c.cheese_height) {
      const need = Math.min(remainingToSpawn, c.cheese_height - current);
      this.injectCheese(need);
    }
  }

  /** 3, 2, 1 if the game is about to run by itself (Live or a challenge) and has not started yet. */
  private startCountdown() {
    this.countdown.begin(this.s.mode === "live", this.p.moves);
  }

  // ------------------------------------------------------------------ modes
  setMode(mode: TLabMode) {
    if (this.isChallenge && mode !== "live") return;
    const was = this.s.mode;
    if (was === mode) return;
    if (was === "edit") this.applyEdit();
    this.s.mode = mode;
    if (mode === "edit") {
      this.enterEdit();
    } else if (mode === "opener") {
      this.newGame();
      return;
    } else {
      this.book = null;
      this.p.gravity = mode === "live";
    }
    this.input.reset();
    this.startCountdown();
  }

  private finishMain() {
    for (let i = 0; i < INSTANT_CAP && !this.m.over && this.p.phase !== PH_FALL; i++) {
      this.p.inp.clear();
      this.m.tick();
      this.events(this.m);
    }
  }

  enterEdit() {
    if (this.isChallenge) return;
    this.finishMain();
    this.editColors = this.p.colors.slice();
    this.editUndo = [];
    this.editRedo = [];
  }

  applyEdit() {
    const p = this.p;
    p.colors.set(this.editColors);
    p.board = colorsToBoard(this.editColors);
    p.clear_rows = [];
    p.clear_colors_before = null;
    p.alive = true;
    this.m.over = false;
    this.m.winner = null;
    if (!p.piece) {
      p.spawn();
      this.events(this.m);
    }
  }

  // ------------------------------------------------------------------ frame loop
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
    if (this.s.mode === "opener" && !this.isChallenge && this.opener.status === "building") {
      this.opener.elapsedMs += dtMs;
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
    if (c.id === "ultra_surge" || c.id === "line_harvest" || c.id === "spin_doctor" || c.id === "combo_tower") {
      ch.remainingMs = Math.max(0, ch.remainingMs - dtMs);
      if (ch.remainingMs <= 0) {
        this.finishChallenge(true, "Time's up!");
      }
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
    const meta = tetrisChallengeMeta(c.id);
    const p = this.p;
    let value = 0;
    let secondary: number | undefined;
    let secondaryLabel: string | undefined;
    let eligible = true;

    if (c.id === "flash_sprint") {
      value = Math.round(ch.elapsedMs);
      secondary = p.moves;
      secondaryLabel = "pcs";
      eligible = won;
    } else if (c.id === "ultra_surge" || c.id === "marathon_ascent") {
      value = p.score;
      secondary = p.lines;
      secondaryLabel = "lines";
      eligible = value > 0;
    } else if (c.id === "line_harvest") {
      value = p.lines;
      secondary = p.score;
      secondaryLabel = "pts";
      eligible = value > 0;
    } else if (c.id === "cheese_carver") {
      value = Math.round(ch.elapsedMs);
      secondary = p.moves;
      secondaryLabel = "pcs";
      eligible = won;
    } else if (c.id === "spin_doctor") {
      value = ch.totalAttack;
      secondary = p.tspins + p.tetrises;
      secondaryLabel = "big clears";
      eligible = value > 0;
    } else if (c.id === "combo_tower") {
      value = ch.maxCombo;
      secondary = ch.totalAttack;
      secondaryLabel = "atk";
      eligible = value > 0;
    }

    if (eligible) {
      const scope = tetrisModifierScope(c, {
        randomizer: this.s.randomizer, hold: this.s.hold, next_count: this.s.next_count,
        gravity: this.s.gravity, tspin_minis: this.s.tspin_minis, b2b_bonus: this.s.b2b_bonus, combo_table: this.s.combo_table,
        no_animations: this.s.no_animations,
      });
      const pps = ch.elapsedMs > 500 ? (p.moves / (ch.elapsedMs / 1000)).toFixed(2) : "0.00";
      const summary = `${p.lines}L · ${p.moves} pcs · ${pps} PPS`;
      ch.record = recordScore({
        game: "tetris",
        modeId: c.id,
        modeName: tetrisChallengeName(c),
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
          summary,
        },
      });
    }
    this.onChallengeEnd?.(ch);
  }

  challengeMetricText(): string {
    const ch = this.ch;
    const c = this.s.challenge;
    const p = this.p;
    if (!ch.active) return "";
    if (c.id === "flash_sprint") return `${p.lines} / ${c.target_lines} lines`;
    if (c.id === "ultra_surge") return formatMetric(p.score, "score");
    if (c.id === "line_harvest") return `${p.lines} lines cleared`;
    if (c.id === "cheese_carver") return `${ch.cheeseCleared} / ${c.target_lines} cheese carved`;
    if (c.id === "spin_doctor") return `${ch.totalAttack} atk (${p.tspins} T-Spins, ${p.tetrises} Tet)`;
    if (c.id === "combo_tower") return `Best ${ch.maxCombo} combo (now ${Math.max(0, p.combo)})`;
    if (c.id === "marathon_ascent") {
      const goal = c.target_lines > 0 ? ` · ${p.lines}/${c.target_lines}L` : ` · ${p.lines}L`;
      return `Lv ${ch.level}${goal}`;
    }
    return "";
  }

  private frame() {
    if (this.s.mode === "edit" && !this.isChallenge) return;
    const m = this.m, p = this.p;
    if (m.over) return;
    if (p.phase === PH_FALL) {
      this.tickMain();
      if (!this.s.no_animations) return;
    }
    const sp = this.s.no_animations ? 0 : this.isChallenge ? 1 : this.s.clear_speed;
    if (sp <= 0) {
      for (let i = 0; i < INSTANT_CAP && !m.over && p.phase !== PH_FALL; i++) this.tickMain();
      return;
    }
    this.clearAcc += sp;
    while (this.clearAcc >= 1) {
      this.clearAcc -= 1;
      if (!this.tickMain() || p.phase === PH_FALL) {
        this.clearAcc = 0;
        break;
      }
    }
  }

  private tickMain(): boolean {
    const m = this.m, p = this.p;
    if (m.over) return false;
    if (p.phase === PH_FALL || !this.s.no_animations) this.input.apply(p.inp); // (held keys count frames)
    const live = this.s.mode === "live" || this.isChallenge;
    if (!live && p.phase === PH_FALL && p.piece) {
      // Paused or Opener mode: piece waits without gravity/lock-delay until hard-dropped
      if (p.inp.hold) {
        p.doHold();
        p.inp.hold = false;
        if (this.s.mode === "opener") this.refreshOpenerState(false);
      }
      if (p.piece) {
        if (p.inp.ccw) p.rotate(-1);
        if (p.inp.cw) p.rotate(1);
        if (p.inp.left) p.shift(-1);
        if (p.inp.right) p.shift(1);
        if (p.inp.down) {
          // Soft drop one row at a time (essential for T-Spin entry in Paused/Opener mode!)
          if (tc.fits(p.board, p.piece.type, p.piece.rot, p.piece.x, p.piece.y - 1)) {
            p.piece.y--;
            p.piece.rotated = false;
            p.score++;
          }
        }
        if (p.inp.hard) {
          const ny = tc.dropY(p.board, p.piece.type, p.piece.rot, p.piece.x, p.piece.y);
          if (ny < p.piece.y) {
            p.score += 2 * (p.piece.y - ny);
            p.piece.rotated = false;
            p.piece.y = ny;
          }
          p.lock();
          this.events(m);
          return true;
        }
      }
      m.frame++;
      return false;
    }
    p.gravity = live;
    m.tick();
    this.events(m);
    if (m.over && this.ch.active && !this.ch.finished) {
      this.finishChallenge(false, "Topped out");
    }
    return true;
  }

  private events(m: Match) {
    if (!m.events.length) return;
    const evs = m.events;
    m.events = [];
    const p = this.p;
    for (const [frame, , kind, data] of evs) {
      if (kind === "clear") {
        const info = data;
        const att = info.attack || 0;
        const item: ClearLogItem = {
          label: clearLabel(info),
          lines: info.lines,
          spin: info.spin,
          b2b: !!info.b2b,
          combo: info.combo ?? -1,
          pc: !!info.pc,
          attack: att,
          gaugeNuisance: att > 0 ? gaugeNuisance(att) : 0,
          piece: info.piece,
          frame,
        };
        this.history.unshift(item);
        if (this.history.length > 40) this.history.length = 40;
        if (this.s.popups) this.popup = { ...info, frame };
        this.totalAttack += att;
        if (info.combo >= 1) this.bestCombo = Math.max(this.bestCombo, info.combo);
        if (this.ch.active && !this.ch.finished) {
          this.ch.totalAttack += att;
          if (info.combo >= 1) this.ch.maxCombo = Math.max(this.ch.maxCombo, info.combo);
          const c = this.s.challenge;
          if (c.id === "flash_sprint" && p.lines >= c.target_lines) {
            this.finishChallenge(true, `${c.target_lines} lines cleared!`);
          } else if (c.id === "marathon_ascent") {
            const newLv = Math.floor(p.lines / 10) + 1;
            if (newLv !== this.ch.level) {
              this.ch.level = newLv;
              this.m.ttiming.gravity = marathonGravity(newLv);
            }
            if (c.target_lines > 0 && p.lines >= c.target_lines) {
              this.finishChallenge(true, `Marathon ${c.target_lines}L complete!`);
            }
          }
        }
      } else if (kind === "spawn") {
        this.topUpCheese();
        if (this.s.mode === "opener" && !this.isChallenge && p.moves > 0) {
          this.refreshOpenerState(true);
        }
        if (!this.isChallenge) this.pushSnapshot();
        this.onTurn?.();
      }
    }
  }

  // ------------------------------------------------------------------ Opening Trainer
  private refreshOpenerState(afterPlacement: boolean) {
    if (!this.book || !this.p.piece) return;
    const prev = this.prevOpenerPlan;
    const plan = this.book.plan(this.p.observe(), this.s.hold);
    this.opener.plan = plan;
    if (plan) {
      // Detect if we just completed a stage and rolled into a continuation!
      if (afterPlacement && prev && (plan.stage.idx !== prev.stage.idx && plan.placed <= prev.placed)) {
        this.opener.stagesCompleted++;
        this.opener.message = `Stage complete! Continuing into ${plan.stage.title}`;
        if (this.s.popups) this.popup = { lines: 0, spin: 0, b2b: false, combo: -1, pc: true, frame: this.m.frame };
      } else {
        this.opener.message = plan.moves.length
          ? (plan.moves[0].hold ? "Hold first, then place the highlighted piece." : "Place the piece in the highlighted slot.")
          : "";
      }
      this.opener.stageTitle = plan.stage.title;
      this.opener.placed = plan.placed;
      this.opener.total = plan.total;
      this.opener.status = "building";
      this.prevOpenerPlan = plan;
      return;
    }
    // No plan matched — either we finished the opener (or its continuation bag ended) or went off book!
    if (afterPlacement && prev && ((prev.placed + 1 >= prev.total && prev.left.size <= 1) || this.opener.stagesCompleted > 0)) {
      if (prev.placed + 1 >= prev.total && prev.left.size <= 1) {
        this.opener.stagesCompleted++;
        this.opener.placed = prev.total;
        this.opener.total = prev.total;
      }
      this.opener.status = "complete";
      this.opener.message = `Opener complete! (${this.opener.mistakes === 0 ? "Clean build!" : `${this.opener.mistakes} mistake(s)`})`;
      recordOpenerCompletion(prev.stage.opener, this.opener.mistakes === 0, this.opener.elapsedMs);
    } else if (afterPlacement && this.opener.status === "building") {
      this.opener.status = "off_book";
      this.opener.mistakes++;
      this.opener.message = "Off book — press Undo to retry that piece, or Next Drill.";
    }
    this.prevOpenerPlan = null;
  }

  /** Next recommended opener placement cells [[x, y, color]] for guided/peek display. */
  openerNextCells(): { cells: [number, number, number][]; hold: boolean } | null {
    const plan = this.opener.plan;
    if (!plan || !plan.moves.length || !this.p.piece) return null;
    const mv = plan.moves[0];
    const pt = mv.hold ? (this.p.hold_piece >= 0 ? this.p.hold_piece : this.m.piece(this.p.piece_idx)) : this.p.piece.type;
    const cells: [number, number, number][] = [0, 1, 2, 3].map((k) => [mv.x + cdx(pt, mv.rot, k), mv.y + cdy(pt, mv.rot, k), pt + 1]);
    return { cells, hold: mv.hold };
  }

  // ------------------------------------------------------------------ play actions
  press(a: string) {
    this.input.press(a);
  }
  release(a: string) {
    this.input.release(a);
  }

  moveTo(col: number): boolean {
    if (this.countdown.left > 0) return false;
    const p = this.p, pc = p.piece;
    if (this.s.mode === "edit" || !pc || p.phase !== PH_FALL) return false;
    for (let i = 0; i < W && pc.x !== col; i++) {
      const before = pc.x;
      p.shift(col > pc.x ? 1 : -1);
      if (pc.x === before) break;
    }
    return pc.x === col;
  }

  pieceColumns(): number[] {
    const pc = this.p.piece;
    if (!pc || this.p.phase !== PH_FALL) return [];
    const set = new Set<number>();
    for (let k = 0; k < 4; k++) set.add(pc.x + cdx(pc.type, pc.rot, k));
    return [...set];
  }

  playMove(mv: TMove): boolean {
    if (this.isChallenge || this.countdown.left > 0) return false;
    const p = this.p;
    if (this.s.mode === "edit" || this.m.over || p.phase !== PH_FALL || !p.piece) return false;
    this.input.reset();
    p.planned = mv;
    p.advance();
    this.events(this.m);
    return true;
  }

  addGarbage(lines: number) {
    if (this.isChallenge) return;
    if (lines <= 0) this.p.garbage = [];
    else this.p.receive(lines, ++this.m.attack_id, true);
  }

  // ------------------------------------------------------------------ undo / redo
  private pushSnapshot() {
    this.undoStack.push({
      m: deepClone(this.m),
      history: this.history.slice(0, 40),
      opener: this.s.mode === "opener"
        ? { stagesCompleted: this.opener.stagesCompleted, mistakes: this.opener.mistakes, status: this.opener.status }
        : null,
    });
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
  }

  private restore(s: TSnap) {
    this.m = deepClone(s.m);
    this.history = s.history.slice();
    this.popup = null;
    this.input.reset();
    this.p.inp.clear();
    this.syncRules();
    if (this.s.mode === "opener" && s.opener) {
      this.opener.stagesCompleted = s.opener.stagesCompleted;
      this.opener.mistakes = s.opener.mistakes;
      this.opener.status = s.opener.status;
      this.refreshOpenerState(false);
    }
  }

  canUndo(): boolean {
    if (this.isChallenge) return false;
    if (this.s.mode === "edit") return this.editUndo.length > 0;
    const top = this.undoStack[this.undoStack.length - 1];
    if (!top) return false;
    return !this.atTurnStart(top) || this.undoStack.length > 1;
  }

  canRedo(): boolean {
    if (this.isChallenge) return false;
    return this.s.mode === "edit" ? this.editRedo.length > 0 : this.redoStack.length > 0;
  }

  private atTurnStart(top: TSnap): boolean {
    const p = this.p;
    return p.phase === PH_FALL && !this.m.over && (top.m.players[0] as TetrisPlayer).moves === p.moves;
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
  private editSnapshot() {
    this.editUndo.push({ colors: this.editColors.slice(), pieces: this.m.pieces.slice(), hold: this.p.hold_piece });
    if (this.editUndo.length > 300) this.editUndo.shift();
    this.editRedo = [];
  }

  private editUndoStep() {
    const s = this.editUndo.pop();
    if (!s) return;
    this.editRedo.push({ colors: this.editColors.slice(), pieces: this.m.pieces.slice(), hold: this.p.hold_piece });
    this.editColors.set(s.colors);
    this.m.pieces = s.pieces.slice();
    this.p.hold_piece = s.hold;
  }

  private editRedoStep() {
    const s = this.editRedo.pop();
    if (!s) return;
    this.editUndo.push({ colors: this.editColors.slice(), pieces: this.m.pieces.slice(), hold: this.p.hold_piece });
    this.editColors.set(s.colors);
    this.m.pieces = s.pieces.slice();
    this.p.hold_piece = s.hold;
  }

  beginStroke(col: number, row: number) {
    this.editSnapshot();
    const i = col * H + row;
    this.stroke = { erase: this.brush !== 0 && this.editColors[i] === this.brush, changed: false };
    this.strokeAt(col, row);
  }

  strokeAt(col: number, row: number) {
    const st = this.stroke;
    if (!st || col < 0 || col >= W || row < 0 || row >= VIS + 2) return;
    const i = col * H + row;
    const v = st.erase ? 0 : this.brush;
    if (this.editColors[i] !== v) {
      this.editColors[i] = v;
      st.changed = true;
    }
  }

  endStroke() {
    if (this.stroke && !this.stroke.changed) this.editUndo.pop();
    this.stroke = null;
  }

  clearBoard() {
    this.editSnapshot();
    this.editColors.fill(0);
  }

  /** Shift edited board up by 1 and add a garbage row with one random hole. */
  addEditGarbageRow() {
    this.editSnapshot();
    const hole = Math.floor(Math.random() * W);
    for (let x = 0; x < W; x++) {
      for (let y = H - 1; y >= 1; y--) this.editColors[x * H + y] = this.editColors[x * H + y - 1];
      this.editColors[x * H] = x === hole ? 0 : GARBAGE_COLOR;
    }
  }

  /** Clear any full rows in the edited board. */
  clearFullEditRows() {
    const rows: number[] = [];
    for (let y = 0; y < H; y++) {
      let full = true;
      for (let x = 0; x < W; x++) if (!this.editColors[x * H + y]) { full = false; break; }
      if (full) rows.push(y);
    }
    if (!rows.length) return;
    this.editSnapshot();
    tc.clearColors(this.editColors, rows);
  }

  /** Queue pieces shown (Edit mode includes the active piece first). */
  shownQueue(n: number): number[] {
    const p = this.p;
    if (this.s.mode === "edit" && p.piece) {
      return [p.piece.type, ...p.queue(Math.max(0, n - 1))];
    }
    return p.queue(n);
  }

  /** Tap a queue slot or Hold slot in Edit mode to set or cycle its piece type. */
  paintQueueSlot(kind: "hold" | "queue", index: number) {
    this.editSnapshot();
    const p = this.p;
    if (kind === "hold") {
      if (this.brush === 0) p.hold_piece = -1;
      else if (this.brush >= 1 && this.brush <= 7) p.hold_piece = this.brush - 1;
      else p.hold_piece = p.hold_piece >= N_PIECES - 1 ? -1 : p.hold_piece + 1;
      return;
    }
    const targetPiece = this.brush >= 1 && this.brush <= 7 ? this.brush - 1 : -1;
    if (index === 0 && p.piece) {
      p.piece.type = targetPiece >= 0 ? targetPiece : (p.piece.type + 1) % N_PIECES;
      return;
    }
    const qIdx = p.piece ? p.piece_idx + index - 1 : p.piece_idx + index;
    this.m.piece(qIdx); // ensure length
    this.m.pieces[qIdx] = targetPiece >= 0 ? targetPiece : (this.m.pieces[qIdx] + 1) % N_PIECES;
  }

  // ------------------------------------------------------------------ positions & saving
  position(qLen = 12): TPosition {
    const src = this.s.mode === "edit" ? this.editColors : this.p.colors;
    let board = "";
    for (let x = 0; x < W; x++) for (let y = 0; y < VIS; y++) board += String(src[x * H + y]);
    return {
      board,
      queue: this.shownQueue(qLen),
      hold: this.p.hold_piece,
    };
  }

  loadPosition(pos: TPosition) {
    this.s.challenge.id = "free";
    this.newGame();
    const p = this.p;
    p.colors.fill(0);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < VIS; y++) {
        const ch = pos.board[x * VIS + y];
        p.colors[x * H + y] = ch ? ch.charCodeAt(0) - 48 : 0;
      }
    }
    p.board = colorsToBoard(p.colors);
    p.hold_piece = pos.hold >= 0 && pos.hold < N_PIECES ? pos.hold : -1;
    if (pos.queue.length) {
      p.piece_idx = 0;
      pos.queue.forEach((pt, i) => {
        if (i < this.m.pieces.length) this.m.pieces[i] = pt;
      });
      p.spawn();
      this.events(this.m);
    }
    this.s.mode = "edit";
    this.enterEdit();
    this.startCountdown();
  }

  serialize(): SavedTGame {
    const p = this.p;
    return {
      v: 1, seed: this.m.seed, pieces: Array.from(this.m.pieces.slice(0, Math.max(200, p.piece_idx + 40))),
      colors: Array.from(p.colors), piece_idx: p.piece_idx, hold_piece: p.hold_piece, can_hold: p.can_hold,
      score: p.score, lines: p.lines, moves: p.moves, b2b: p.b2b, combo: p.combo,
      tspins: p.tspins, tetrises: p.tetrises, pcs: p.pcs,
      editColors: this.s.mode === "edit" ? Array.from(this.editColors) : null,
    };
  }

  restoreSaved(d: SavedTGame | null): boolean {
    if (this.isChallenge || this.s.mode === "opener") return false;
    if (!d || d.v !== 1 || !Array.isArray(d.colors) || d.colors.length !== W * H || !Array.isArray(d.pieces)) return false;
    this.newGame(d.seed);
    const p = this.p;
    this.m.pieces = Int8Array.from(d.pieces);
    p.colors.set(d.colors);
    p.board = colorsToBoard(p.colors);
    Object.assign(p, {
      piece_idx: Math.max(0, (d.piece_idx | 0) - 1),
      hold_piece: d.hold_piece ?? -1, can_hold: d.can_hold !== false,
      score: d.score | 0, lines: d.lines | 0, moves: d.moves | 0,
      b2b: d.b2b | 0, combo: d.combo ?? -1, tspins: d.tspins | 0, tetrises: d.tetrises | 0, pcs: d.pcs | 0,
    });
    p.spawn();
    this.m.events = [];
    this.undoStack = [];
    this.pushSnapshot();
    if (this.s.mode === "edit") {
      this.enterEdit();
      if (d.editColors && d.editColors.length === W * H) this.editColors = Int8Array.from(d.editColors);
    }
    this.startCountdown();
    return true;
  }
}
