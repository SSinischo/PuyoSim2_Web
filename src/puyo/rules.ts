/** Rule constants, configurable rule set, timing table and the pair sequence (port of chainbot/rules.py). */
import { Rng } from "../util/rng";

export const W = 6; // columns
export const H = 13; // rows stored (12 visible + 1 hidden)
export const VIS = 12; // visible rows; blobs in the hidden row never connect or pop
export const EMPTY = 0;
export const GARBAGE = 6; // colours are 1..5
export const SPAWN_X = 2; // third column
export const SPAWN_Y = 11; // axis blob spawns in the top visible row, its partner in the hidden row
export const FPS = 60;

/** board index of column x, row y (boards are [column][row], row 0 at the bottom) */
export const idx = (x: number, y: number) => x * H + y;
export type Board = Int8Array; // length W*H

// move index <-> (column of the axis blob, rotation). rot: 0 partner up, 1 right, 2 down, 3 left
export const N_MOVES = 22;
export const MOVE_X = Int8Array.from([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 0, 1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
export const MOVE_ROT = Int8Array.from([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3]);

export const CHAIN_POWER = Int32Array.from([
  0, 8, 16, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 480, 512, 544, 576, 608, 640, 672,
]);
export const COLOR_BONUS = Int32Array.from([0, 0, 3, 6, 12, 24]);
export const GROUP_BONUS = Int32Array.from([0, 0, 0, 0, 0, 2, 3, 4, 5, 6, 7, 10]);

// After margin time the target points shrink every 16 s, at most 14 times: to 3/4, 1/2, 3/8, 1/4, 3/16, 1/8... of what they
// started at, rounded down (Puyo Nexus wiki "Margin time"; ne.jp/asahi/root/inoue "102a", table 14)
export const MARGIN_STEPS = 14;
export const MARGIN_STEP_SECONDS = 16;

export function moveIndex(x: number, rot: number): number {
  if (rot === 0) return x >= 0 && x <= 5 ? x : -1;
  if (rot === 1) return x >= 0 && x <= 4 ? 6 + x : -1;
  if (rot === 2) return x >= 0 && x <= 5 ? 11 + x : -1;
  return x >= 1 && x <= 5 ? 16 + x : -1;
}

export interface Rules {
  colors: number;
  target_points: number; // score per garbage blob
  margin_time: number; // seconds before target points start shrinking, 0 = never
  all_clear_bonus: number; // points added to the next chain (30 garbage at 70)
  max_garbage_drop: number; // garbage that can fall in one turn
  /** When garbage that is due falls. Off (Tsu rules): after every placement, once its chain (if any) has
   * offset what it can, the rest falls. On (Fever rules): a placement that pops holds the garbage back. */
  fever_garbage: boolean;
  hard_drop: boolean;
  score_battle: boolean; // no garbage; first to lead by the margin wins
  score_battle_margin: number;
  first_pairs_3_colors: number; // how many opening pairs are limited to 3 colours
}

export function defaultRules(): Rules {
  return {
    colors: 4,
    target_points: 70,
    margin_time: 96,
    all_clear_bonus: 2100,
    max_garbage_drop: 30,
    fever_garbage: false,
    hard_drop: false,
    score_battle: false,
    score_battle_margin: 20000,
    first_pairs_3_colors: 2,
  };
}

export function rulesFrom(d: Partial<Rules> | null | undefined): Rules {
  const r = defaultRules() as any;
  for (const k of Object.keys(r)) if (d && (d as any)[k] !== undefined) r[k] = (d as any)[k];
  return r;
}

/** Points per garbage at a given frame, after margin time reductions. */
export function targetAt(r: Rules, frame: number): number {
  if (r.margin_time <= 0) return r.target_points;
  const t = Math.floor(frame / FPS) - r.margin_time;
  if (t < 0) return r.target_points;
  const step = Math.min(MARGIN_STEPS, Math.floor(t / MARGIN_STEP_SECONDS) + 1);
  const halvings = step >> 1;
  return Math.max(1, step % 2 ? (r.target_points * 3) >> (halvings + 2) : r.target_points >> halvings);
}

// Frame data of Puyo Puyo Tsu (2P versus), from the Puyo Nexus wiki page "Puyo Puyo Tsu/Frame Data Tables".
// FREE_FALL[n] = frames to fall n cells.
export const FREE_FALL = [0, 10, 15, 19, 22, 25, 28, 31, 33, 35, 37, 39, 41, 43];
// GARBAGE_FALL[col][n] = frames for garbage in that column to fall n cells.
export const GARBAGE_FALL = [
  [0, 16, 22, 27, 31, 35, 38, 41, 44, 46, 49, 51, 53, 55],
  [0, 16, 22, 26, 30, 34, 37, 40, 43, 45, 47, 50, 52, 54],
  [0, 17, 24, 29, 33, 37, 40, 43, 46, 49, 52, 54, 56, 59],
  [0, 15, 21, 25, 29, 32, 35, 38, 41, 43, 45, 47, 49, 51],
  [0, 17, 23, 28, 32, 36, 39, 42, 45, 48, 50, 52, 55, 57],
  [0, 15, 21, 26, 30, 33, 36, 39, 41, 44, 46, 48, 51, 53],
];
export const SPLIT_DELAY = 2; // frames before the second puyo of a split pair starts to fall

export function freeFallFrames(cells: number): number {
  cells = Math.trunc(cells);
  if (cells <= 0) return 0;
  if (cells < FREE_FALL.length) return FREE_FALL[cells];
  return FREE_FALL[FREE_FALL.length - 1] + 2 * (cells - FREE_FALL.length + 1);
}

export function garbageFallFrames(col: number, cells: number): number {
  cells = Math.trunc(cells);
  if (cells <= 0) return 0;
  const t = GARBAGE_FALL[col];
  return t[Math.min(cells, t.length - 1)] + 2 * Math.max(0, cells - t.length + 1);
}

function tableCells(t: number[], frames: number): number {
  if (frames <= 0) return 0;
  if (frames < t[1]) return (frames / t[1]) ** 2; // starts from rest
  const last = t.length - 1;
  if (frames >= t[last]) return last + (frames - t[last]) / 2.0; // terminal speed beyond the table
  for (let i = 1; i < last; i++) if (frames < t[i + 1]) return i + (frames - t[i]) / (t[i + 1] - t[i]);
  return last;
}

/** Inverse of garbageFallFrames: cells fallen after `frames` (fractional). */
export const garbageFallCells = (col: number, frames: number) => tableCells(GARBAGE_FALL[col], frames);
/** Inverse of freeFallFrames. */
export const freeFallCells = (frames: number) => tableCells(FREE_FALL, frames);

export const TIMING_MODEL = "ppt2-1";
const USER_TIMING = ["fall_interval", "lock_delay", "ai_input_interval"];

/** All durations are frames at 60 fps. Defaults measured on Puyo Puyo Tetris 2 versus footage (see the
 * desktop app's rules.py for the measurements). */
export interface Timing {
  fall_interval: number;
  soft_drop_interval: number;
  lock_delay: number;
  bounce: number;
  pop: number;
  chain_fall: number;
  land_wait: number;
  split_speed: number;
  garbage_speed: number;
  next_delay: number;
  use_tables: boolean;
  settle_base: number;
  drop_base: number;
  drop_per_row: number;
  garbage_fall: number;
  ai_input_interval: number;
  instant: boolean; // no animations: set by withoutAnimations(), never saved
  model: string;
}

export function defaultTiming(): Timing {
  return {
    fall_interval: 16,
    soft_drop_interval: 2,
    lock_delay: 32,
    bounce: 24,
    pop: 47,
    chain_fall: 2,
    land_wait: 31,
    split_speed: 1.0,
    garbage_speed: 1.0,
    next_delay: 4,
    use_tables: true,
    settle_base: 6,
    drop_base: 10,
    drop_per_row: 2,
    garbage_fall: 24,
    ai_input_interval: 3,
    instant: false,
    model: TIMING_MODEL,
  };
}

/** The same controls and fall speed, but nothing after a pair locks takes any time: splits, pops, falls, garbage and the
 * next pair all happen in the frame of the lock (Match.tick). */
export function withoutAnimations(t: Timing): Timing {
  return { ...t, instant: true, bounce: 0, pop: 0, land_wait: 0, next_delay: 0 };
}

export function timingFrom(d: any): Timing {
  d = { ...(d || {}) };
  if (["tsu-1", "tsu-2", "tsu-3"].includes(d.model)) {
    d = Object.fromEntries(Object.entries(d).filter(([k]) => USER_TIMING.includes(k)));
  } else if (d.model !== TIMING_MODEL) {
    d = Object.fromEntries(Object.entries(d).filter(([k]) => k === "ai_input_interval"));
  }
  const t = defaultTiming() as any;
  for (const k of Object.keys(t)) if (d[k] !== undefined) t[k] = d[k];
  return t;
}

const round = (v: number) => Math.round(v); // Python round() on .5 is banker's; frames are whole here

export function splitFallFrames(t: Timing, splitRows: number): number {
  if (splitRows <= 0 || t.instant) return 0;
  const frames = !t.use_tables ? t.settle_base + t.drop_per_row * splitRows : SPLIT_DELAY + freeFallFrames(splitRows);
  return t.split_speed > 0 ? Math.max(1, round(frames / t.split_speed)) : frames;
}

/** After a pair locks: one puyo may drop splitRows on its own, then the bounce. */
export function settleFrames(t: Timing, splitRows: number): number {
  if (t.instant) return 0;
  let frames: number;
  if (!t.use_tables) frames = t.settle_base + t.drop_per_row * splitRows;
  else {
    const fall = splitRows > 0 ? SPLIT_DELAY + freeFallFrames(splitRows) : 0;
    frames = fall + t.bounce;
  }
  if (splitRows > 0 && t.split_speed > 0) frames = Math.max(1, round(frames / t.split_speed));
  return frames;
}

export function dropFallFrames(t: Timing, rows: number): number {
  if (t.instant) return 0;
  if (!t.use_tables) return t.drop_base + t.drop_per_row * rows;
  if (t.chain_fall > 0) return t.chain_fall * Math.max(0, Math.trunc(rows));
  return freeFallFrames(rows);
}

export function dropFrames(t: Timing, rows: number): number {
  if (!t.use_tables) return dropFallFrames(t, rows);
  return dropFallFrames(t, rows) + t.land_wait;
}

export function garbageFrames(t: Timing, falls: [number, number][]): number {
  if (t.instant) return 0;
  if (!t.use_tables) return t.garbage_fall;
  let frames = 0;
  for (const [c, n] of falls) frames = Math.max(frames, garbageFallFrames(c, n));
  if (frames > 0 && t.garbage_speed > 0) frames = Math.max(1, round(frames / t.garbage_speed));
  return frames;
}

/** Rough length of one chain link: the pop, a typical fall and the pause after it (at least 1: the AIs read 0 as "not
 * known"). */
export function linkFrames(t: Timing, rows = 2): number {
  return Math.max(1, t.pop + dropFrames(t, rows));
}

/** Rough length of one placement for a quick player. */
export function moveFrames(t: Timing): number {
  return 2 + 2 * t.ai_input_interval + 6 * t.soft_drop_interval + t.bounce + t.next_delay;
}

/** Seedable pair sequence shared by both players: [length][2], values 1..colors. Every colour comes about
 *  equally often (the opening moves the balance by a few puyos), and with more than three colours the first
 *  `first3` pairs use only three of them. As in the games since Puyo Puyo!! 20th Anniversary, those pairs are
 *  copied from a 3-colour pool of their own and overwrite what was there: the pairs after them are not affected. */
export function makeSequence(seed: number, colors: number, length = 128, first3 = 2): Int8Array {
  const rng = new Rng(seed);
  const n = length * 2;
  const pool = new Int8Array(n);
  for (let i = 0; i < n; i++) pool[i] = (i % colors) + 1;
  rng.shuffle(pool);
  const k = Math.min(n, first3 * 2);
  if (colors > 3 && k > 0) {
    const three = rng.permutation(colors).slice(0, 3).map((v) => v + 1);
    const opening = new Int8Array(n);
    for (let i = 0; i < n; i++) opening[i] = three[i % 3];
    rng.shuffle(opening);
    pool.set(opening.subarray(0, k));
  }
  return pool; // pair p = (pool[2p], pool[2p+1])
}
