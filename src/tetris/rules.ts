/** Falling-block (Tetris) rules: pieces, SRS rotation, attack tables, rule set, timing and the piece
 * sequence (port of chainbot/tetris/rules.py). A board is a Uint16Array of H rows, bit x = column x. */
import { Rng } from "../util/rng";

export const W = 10;
export const H = 40; // rows stored (20 visible + 20 buffer)
export const VIS = 20;
export const FULL = (1 << W) - 1;

export const I = 0, O = 1, T = 2, S = 3, Z = 4, J = 5, L = 6;
export const PIECE_NAMES = "IOTSZJL";
export const N_PIECES = 7;
export const GARBAGE_COLOR = 8; // display colours: 1 + piece type, 8 = garbage

const BASE: number[][][] = [
  [[-1, 0], [0, 0], [1, 0], [2, 0]], // I
  [[0, 0], [1, 0], [0, 1], [1, 1]], // O
  [[-1, 0], [0, 0], [1, 0], [0, 1]], // T
  [[-1, 0], [0, 0], [0, 1], [1, 1]], // S
  [[-1, 1], [0, 1], [0, 0], [1, 0]], // Z
  [[-1, 1], [-1, 0], [0, 0], [1, 0]], // J
  [[1, 1], [-1, 0], [0, 0], [1, 0]], // L
];

function rotateCw(piece: number, cells: number[][]): number[][] {
  if (piece === I) return cells.map(([x, y]) => [y + 1, -x]);
  if (piece === O) return cells;
  return cells.map(([x, y]) => [y, -x]);
}

/** CELLS[((piece*4+rot)*4+k)*2 + 0/1] = dx/dy */
export const CELLS = new Int8Array(N_PIECES * 4 * 4 * 2);
for (let p = 0; p < N_PIECES; p++) {
  let c = BASE[p];
  for (let r = 0; r < 4; r++) {
    for (let k = 0; k < 4; k++) {
      CELLS[((p * 4 + r) * 4 + k) * 2] = c[k][0];
      CELLS[((p * 4 + r) * 4 + k) * 2 + 1] = c[k][1];
    }
    c = rotateCw(p, c);
  }
}
export const cdx = (p: number, r: number, k: number) => CELLS[((p * 4 + r) * 4 + k) * 2];
export const cdy = (p: number, r: number, k: number) => CELLS[((p * 4 + r) * 4 + k) * 2 + 1];

const JLSTZ: Record<string, number[][]> = {
  "0,1": [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  "1,0": [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  "1,2": [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  "2,1": [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  "2,3": [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  "3,2": [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  "3,0": [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  "0,3": [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};
const IK: Record<string, number[][]> = {
  "0,1": [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  "1,0": [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  "1,2": [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
  "2,1": [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  "2,3": [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  "3,2": [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  "3,0": [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  "0,3": [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};
/** KICKS[((((kind*4+from)*2+dir)*5+test)*2 + 0/1] (kind 0 = JLSTZ, 1 = I; dir 0 cw, 1 ccw) */
export const KICKS = new Int8Array(2 * 4 * 2 * 5 * 2);
[JLSTZ, IK].forEach((table, kind) => {
  for (let r = 0; r < 4; r++) {
    for (const [d, nr] of [[0, (r + 1) % 4], [1, (r + 3) % 4]]) {
      const t = table[`${r},${nr}`];
      for (let k = 0; k < 5; k++) {
        KICKS[(((kind * 4 + r) * 2 + d) * 5 + k) * 2] = t[k][0];
        KICKS[(((kind * 4 + r) * 2 + d) * 5 + k) * 2 + 1] = t[k][1];
      }
    }
  }
});

export const SPAWN_X = 4;
export const SPAWN_Y = 20;

export const TS_NONE = 0, TS_MINI = 1, TS_FULL = 2;

export const CLEAR_ATTACK = [0, 0, 1, 2, 4];
export const TSPIN_ATTACK = [0, 2, 4, 6];
export const MINI_ATTACK = [0, 0, 1];
export const COMBO_PPT = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5];
export const COMBO_GUIDELINE = [0, 0, 1, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5];
export const COMBO_NONE = [0];
export const COMBO_TABLES: Record<string, number[]> = { ppt: COMBO_PPT, guideline: COMBO_GUIDELINE, none: COMBO_NONE };

export const GAUGE_CLEAR = [0, 0, 1, 2, 4];
export const GAUGE_TSPIN = [0, 2, 3, 4];
export const GAUGE_MINI = [0, 0, 1];
export const GAUGE_PC = 6;
export const COMBO_GAUGE = [0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5];
export const GAUGE_NUISANCE = [
  0, 4, 5, 6, 8, 10, 13, 16, 20, 24, 28, 33, 38, 43, 49, 55, 61, 68, 75, 83, 92, 102, 113, 125, 138, 152, 167, 183, 200,
  218, 237, 257, 278, 300, 323, 347, 372, 398, 425, 453, 482, 512, 543, 575, 608, 642, 677, 713, 750, 788, 827, 867, 908,
  950, 993, 1037, 1082, 1128, 1175, 1223, 1272,
];
export const GAUGE_MAX = 60;

export const SCORE_CLEAR = [0, 100, 300, 500, 800];
export const SCORE_TSPIN = [400, 800, 1200, 1600];
export const SCORE_MINI = [100, 200, 400];
export const SCORE_PC = [0, 800, 1000, 1800, 2000];

export function gaugeNuisance(gauge: number): number {
  return GAUGE_NUISANCE[Math.max(0, Math.min(GAUGE_MAX, Math.trunc(gauge)))];
}

export interface TetrisRules {
  next_count: number;
  hold: boolean;
  hard_drop: boolean;
  randomizer: string; // "bag" | "random"
  combo_table: string; // ppt / guideline / none
  b2b_bonus: number;
  pc_attack: number;
  pc_combo: boolean;
  tspin_minis: boolean;
  lock_out: boolean;
  garbage_cap: number;
  hole_change_attack: number;
  hole_change_line: number;
  pvt_gauge: boolean;
  nuisance_per_line: number;
  pvt_margin: boolean;
  score_level: number;
}

export function defaultTetrisRules(): TetrisRules {
  return {
    next_count: 5,
    hold: true,
    hard_drop: true,
    randomizer: "bag",
    combo_table: "ppt",
    b2b_bonus: 1,
    pc_attack: 10,
    pc_combo: false,
    tspin_minis: true,
    lock_out: true,
    garbage_cap: 7,
    hole_change_attack: 0.9,
    hole_change_line: 0.3,
    pvt_gauge: true,
    nuisance_per_line: 4,
    pvt_margin: true,
    score_level: 3,
  };
}

export function tetrisRulesFrom(d: any): TetrisRules {
  const r = defaultTetrisRules() as any;
  for (const k of Object.keys(r)) if (d && d[k] !== undefined) r[k] = d[k];
  return r;
}

export const comboTable = (r: TetrisRules) => COMBO_TABLES[r.combo_table] || COMBO_PPT;

export const TETRIS_TIMING_MODEL = "ppt2-t1";

/** Durations in frames (measured on a PPT2 replay; see the desktop app's tetris/rules.py). */
export interface TetrisTiming {
  are: number;
  clear_delay: number[];
  pc_delay: number;
  gravity: number;
  soft_drop: number;
  lock_delay: number;
  move_resets: number;
  das: number;
  arr: number;
  ai_input_interval: number;
  ai_delay: number;
  /** Frames an attack on a Puyo player is on its way before it can fall (PPT2 replay: it reaches the tray 20 frames at
   * 30 fps after the send, and a pair placed meanwhile drops none of it). */
  attack_travel: number;
  instant: boolean; // no animations: set by withoutTetrisAnimations(), never saved
  model: string;
}

export function defaultTetrisTiming(): TetrisTiming {
  return {
    are: 7,
    clear_delay: [0, 36, 41, 41, 46],
    pc_delay: 1,
    gravity: 36.0,
    soft_drop: 20.0,
    lock_delay: 30,
    move_resets: 15,
    das: 10,
    arr: 2,
    ai_input_interval: 2,
    ai_delay: 0,
    attack_travel: 40,
    instant: false,
    model: TETRIS_TIMING_MODEL,
  };
}

/** The same controls and fall speed, but lines clear, garbage rises and the next piece appears in the frame a piece locks
 * (Match.tick), and attacks on a Puyo player arrive at once. */
export function withoutTetrisAnimations(t: TetrisTiming): TetrisTiming {
  return { ...t, instant: true, are: 0, clear_delay: t.clear_delay.map(() => 0), pc_delay: 0, attack_travel: 0 };
}

export function tetrisTimingFrom(d: any): TetrisTiming {
  d = { ...(d || {}) };
  if (d.model !== TETRIS_TIMING_MODEL) {
    d = Object.fromEntries(Object.entries(d).filter(([k]) => ["das", "arr", "ai_input_interval"].includes(k)));
  }
  const t = defaultTetrisTiming() as any;
  for (const k of Object.keys(t)) if (d[k] !== undefined) t[k] = d[k];
  t.clear_delay = (t.clear_delay as number[]).map((v) => Math.trunc(v));
  return t;
}

export function clearFrames(t: TetrisTiming, lines: number, pc = false): number {
  if (lines <= 0) return 0;
  if (pc) return t.pc_delay;
  return Math.trunc(t.clear_delay[Math.min(lines, t.clear_delay.length - 1)]);
}

export function tMoveFrames(t: TetrisTiming): number {
  return 3 * t.ai_input_interval + 2 + t.are;
}

/** Seedable piece sequence shared by every Tetris player of a match. */
export function makePieces(seed: number, length = 1400, randomizer = "bag"): Int8Array {
  const rng = new Rng(seed + 104729);
  const out = new Int8Array(length);
  if (randomizer === "random") {
    for (let i = 0; i < length; i++) out[i] = rng.integers(N_PIECES);
    return out;
  }
  for (let k = 0; k < length; k += N_PIECES) {
    const perm = rng.permutation(N_PIECES);
    for (let i = 0; i < Math.min(N_PIECES, length - k); i++) out[k + i] = perm[i];
  }
  return out;
}
