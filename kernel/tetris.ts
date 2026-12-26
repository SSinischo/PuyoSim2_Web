// @ts-nocheck (AssemblyScript, not TypeScript)
/** Tetris search kernel (AssemblyScript, compiled to WebAssembly by tools/build_kernel.mjs): move generation, the
 * evaluation and a beam that is searched once over the known pieces and then continued into sampled futures. Port of
 * the desktop's chainbot/tetris/bitcore.py; the rules in src/tetris/core.ts stay the reference.
 *
 * A field is ten 64-bit columns, row 0 in the lowest bit. Move generation handles a whole column of positions at once:
 * for every rotation and column a word says at which rows the piece fits, and shifts, kicks and drops move whole words
 * of reachable rows.
 *
 * The evaluation follows Cold Clear's (MinusKelvin): a transient value of the position (heights, holes, overhangs,
 * bumpiness, wells, row transitions, T-slots, back-to-back) plus rewards collected on the way (line clears, T-spins,
 * perfect clears, combos, attack, wasted Ts). */
import { kthLargest, sortBestFirst } from "./puyo";

const W: i32 = 10;
const H: i32 = 40;
const VIS: i32 = 20;
const I: i32 = 0;
const O: i32 = 1;
const T: i32 = 2;
const S: i32 = 3;
const Z: i32 = 4;
const SPAWN_X: i32 = 4;
const SPAWN_Y: i32 = 20;
const MAXP: i32 = 192; // placements of one piece (kept with room to spare)
const MAX_FIRST: i32 = 384;
const PATH: i32 = 24; // plies a path can hold
const XO: i32 = 2; // column offset of the position words: centre x is at index x + XO
const NXI: i32 = 14;
const PAD: i32 = 5; // wall columns on either side of the padded field
const NPAD: i32 = 20;
const ONES: u64 = 0xffffffffffffffff;
const YMASK: u64 = (1 << 43) - 1; // rows a centre can be on
const TOP_HALF: i32 = 10;
const TOP_QUARTER: i32 = 15;

// weight indices (WEIGHT_NAMES in src/tetris/presets.ts)
const W_HEIGHT = 0;
const W_TOP_HALF = 1;
const W_TOP_QUARTER = 2;
const W_BUMP = 3;
const W_BUMP_SQ = 4;
const W_ROW_TRANS = 5;
const W_CAVITY = 6;
const W_CAVITY_SQ = 7;
const W_OVERHANG = 8;
const W_OVERHANG_SQ = 9;
const W_COVERED = 10;
const W_COVERED_SQ = 11;
const W_WELL_DEPTH = 12;
const W_MAX_WELL = 13;
const W_B2B = 14;
const W_TSLOT1 = 15;
const W_JEOPARDY = 18;
const W_CLEAR1 = 19;
const W_TSPIN1 = 23;
const W_MINI1 = 26;
const W_PC = 28;
const W_B2B_CLEAR = 29;
const W_COMBO = 30;
const W_WASTED_T = 31;
const W_ATTACK = 32;
const W_WIDE_WELL = 33;
const W_WIDE_COL = 34;
const W_WIDE_W = 35;
const W_DEATH = 36;
const W_GARBAGE_CANCEL = 37;
const W_WELL_COL0 = 38;
const W_SOFTDROP = 48;
const W_SOFTDROP_BASE = 49;
const W_WIDE_INSIDE = 50;
const W_TST_SHAPE = 51;
const W_WASTED_STRICT = 52;
const W_WIDE_TARGET = 53;
const W_OPENER = 54;
const W_OPENER_SET = 55;
const W_COMBO_KEEP = 56;
const W_INPUT = 57;
const W_CENTRE = 58;
const W_CENTRE_TOP = 59;
const W_RISE = 60;

// ----------------------------------------------------------------------------- what the caller fills in and reads
/** Cells of each piece: int32 [7][4][4][2] (dx, dy); kicks: int32 [2][4][2][5][2]. */
export const T_CELLS: usize = memory.data(7 * 4 * 4 * 8, 16);
export const T_KICKS: usize = memory.data(2 * 4 * 2 * 5 * 8, 16);
/** Attack tables, int32: clears [5], T-spins [4], minis [3], the same for the gauge, its combo bonus [20], the gauge of a
 * perfect clear, nuisance per gauge [61]. */
export const T_TABLES: usize = memory.data(4 * (12 + 12 + 20 + 1 + 61), 16);
const A_CLEAR: usize = T_TABLES;
const A_TSPIN: usize = T_TABLES + 4 * 5;
const A_MINI: usize = T_TABLES + 4 * 9;
const G_CLEAR: usize = T_TABLES + 4 * 12;
const G_TSPIN: usize = T_TABLES + 4 * 17;
const G_MINI: usize = T_TABLES + 4 * 21;
const G_COMBO: usize = T_TABLES + 4 * 24;
const G_PC: usize = T_TABLES + 4 * 44;
const NUISANCE: usize = T_TABLES + 4 * 45;
const GAUGE_MAX: i32 = 60;

export const T_WTS: usize = memory.data(61 * 8, 16);
export const T_PARAMS: usize = memory.data(36 * 4, 16); // int32: b2b, perfect clear, its combo, minis, combo table [32]
export const T_ROWS: usize = memory.data(80, 16); // uint16 [40]
export const T_PIECES: usize = memory.data(64 * 4, 16);
/** int32: hold, b2b, combo, pending, gauge, unready, can hold, hold allowed, fresh field, opponent's height, against
 * Puyo, plies until unready lands, Puyo height, Puyo pending. */
export const T_SET: usize = memory.data(16 * 4, 16);
export const T_SETF: usize = memory.data(16, 16); // float64: attack multiplier, noise
/** First moves (packed as in `pack`), their values after the known pieces and after the last extension, and how far each
 * was behind when its last line fell out of the beam (-1 while it still has one after the known pieces). */
export const T_FIRST: usize = memory.data(MAX_FIRST * 4, 16);
export const T_VAL: usize = memory.data(MAX_FIRST * 8, 16);
export const T_EXT: usize = memory.data(MAX_FIRST * 8, 16);
export const T_GAP: usize = memory.data(MAX_FIRST * 8, 16);
const GAP2: usize = memory.data(MAX_FIRST * 8, 16);
const DVAL: usize = memory.data(MAX_FIRST * 8, 16);
const KEPT: usize = memory.data(MAX_FIRST, 16);

// scratch
const PADS: usize = memory.data(5 * NPAD * 8, 16);
const PADOFF: usize = memory.data(7 * 4 * 4 * 4, 16);
const BLK: usize = memory.data(4 * NXI * 8, 16);
const R: usize = memory.data(4 * NXI * 8, 16);
const F0: usize = memory.data(4 * NXI * 8, 16);
const F1: usize = memory.data(4 * NXI * 8, 16);
const F2: usize = memory.data(4 * NXI * 8, 16);
const PEND: usize = memory.data(4 * NXI * 8, 16);
const DIRECT: usize = memory.data(4 * NXI * 8, 16);
const QUEUE: usize = memory.data(64, 16);
const INQ: usize = memory.data(64, 16);
const FOUND: usize = memory.data(MAXP * 4, 16);
const C: usize = memory.data(80, 16);
const HS: usize = memory.data(40, 16);
const ROWS: usize = memory.data(128, 16);
const PROW: usize = memory.data(128, 16);

let canHold: bool = false;
let useHold: bool = false;
let minis: bool = false;
let fresh: bool = false;
let oppEff: i32 = 0;
let pvt: bool = false;
let eta: i32 = 0;
let puyoH: i32 = 0;
let puyoPend: i32 = 0;
let mult: f64 = 1.0;
let noise: f64 = 0.0;
let nFirst: i32 = 0;
let aAtt: i32 = 0; // attack(): lines, gauge, b2b after, combo after
let aGauge: i32 = 0;
let aB2b: i32 = 0;
let aCombo: i32 = 0;
let aHard: bool = false;
let tsd: i32 = 0; // tslots()
let tst: i32 = 0;
let tst3: i32 = 0;

@inline
function w(i: i32): f64 {
  return load<f64>(T_WTS + (<usize>i << 3));
}

@inline
function col(c: usize, x: i32): u64 {
  return load<u64>(c + (<usize>x << 3));
}

@inline
function copyField(to: usize, from: usize): void {
  v128.store(to, v128.load(from));
  v128.store(to, v128.load(from, 16), 16);
  v128.store(to, v128.load(from, 32), 32);
  v128.store(to, v128.load(from, 48), 48);
  v128.store(to, v128.load(from, 64), 64);
}

@inline
function dx(piece: i32, rot: i32, k: i32): i32 {
  return load<i32>(T_CELLS + (((piece * 4 + rot) * 4 + k) << 3));
}

@inline
function dy(piece: i32, rot: i32, k: i32): i32 {
  return load<i32>(T_CELLS + (((piece * 4 + rot) * 4 + k) << 3), 4);
}

@inline
function heightOf(c: u64): i32 {
  return 64 - <i32>clz<u64>(c);
}

/** A placement in one word: centre x + XO (4 bits), y (6), rotation (2), spin (2), reached by a plain hard drop (1),
 * hold first (1), piece (3). */
@inline
function pack(i: i32, y: i32, rot: i32, spin: i32, direct: i32): u32 {
  return <u32>(i | (y << 4) | (rot << 10) | (spin << 12) | (direct << 14));
}

// ----------------------------------------------------------------------------- moves
@inline
function push(s: i32, tail: i32): i32 {
  if (load<u8>(INQ + s)) return tail;
  store<u8>(INQ + s, 1);
  store<u8>(QUEUE + tail, <u8>s);
  return (tail + 1) & 63;
}

/** BLK[r][x + XO]: the rows at which the piece does not fit with its centre in column x. */
function fitWords(c: usize, piece: i32, nr: i32): void {
  for (let x = 0; x < W; x++) {
    const v = col(c, x);
    const p = PADS + <usize>((x + PAD) << 3);
    store<u64>(p, (v << 2) | 3);
    store<u64>(p, (v << 1) | 1, NPAD * 8);
    store<u64>(p, v, 2 * NPAD * 8);
    store<u64>(p, v >> 1, 3 * NPAD * 8);
    store<u64>(p, v >> 2, 4 * NPAD * 8);
  }
  for (let r = 0; r < nr; r++) {
    const off = PADOFF + (((piece * 4 + r) * 4) << 2);
    const a = PADS + <usize>load<i32>(off);
    const b = PADS + <usize>load<i32>(off, 4);
    const d = PADS + <usize>load<i32>(off, 8);
    const e = PADS + <usize>load<i32>(off, 12);
    const to = BLK + <usize>(r * NXI * 8);
    for (let i: usize = 0; i < <usize>(NXI * 8); i += 16) {
      v128.store(to + i, v128.or(v128.or(v128.load(a + i), v128.load(b + i)), v128.or(v128.load(d + i), v128.load(e + i))));
    }
  }
}

/** Every placement reachable from the spawn with shifts, rotations (with kicks) and drops to the floor, one entry per
 * set of cells covered and spin kind, packed in FOUND. Returns their number (0 = the spawn is blocked). */
function moves(c: usize, piece: i32): i32 {
  const nr = piece == O ? 1 : 4;
  fitWords(c, piece, nr);
  const at0 = SPAWN_X + XO;
  let sy = SPAWN_Y;
  const spawn = load<u64>(BLK + (at0 << 3));
  if ((spawn >> sy) & 1) return 0;
  if (((spawn >> (sy - 1)) & 1) == 0) sy--;
  const isT = piece == T;
  const kind = piece == I ? 1 : 0;
  memory.fill(R, 0, 4 * NXI * 8);
  memory.fill(PEND, 0, 4 * NXI * 8);
  if (isT) {
    memory.fill(F0, 0, 4 * NXI * 8);
    memory.fill(F1, 0, 4 * NXI * 8);
    memory.fill(F2, 0, 4 * NXI * 8);
  }
  const b0: u64 = (<u64>1) << sy;
  const low = b0 - 1;
  let head = 0;
  let tail = 0;
  // Placements reached by turning at the spawn, shifting along the spawn row and one drop. They are also where the
  // search for all the others starts: most positions are reached this way, in one step instead of many
  memory.fill(DIRECT, 0, 4 * NXI * 8);
  const open1 = nr > 1 && (load<u64>(BLK + ((NXI + at0) << 3)) & b0) == 0;
  const open3 = nr > 1 && (load<u64>(BLK + ((3 * NXI + at0) << 3)) & b0) == 0;
  for (let r = 0; r < nr; r++) {
    const row = r * NXI;
    if (load<u64>(BLK + ((row + at0) << 3)) & b0) continue;
    const start = r == 0 || (r == 1 && open1) || (r == 3 && open3) || (r == 2 && (open1 || open3));
    for (let d = -1; d < 2; d += 2) {
      let i = d < 0 ? at0 : at0 + 1;
      while (i >= 0 && i < NXI) {
        const k = row + i;
        const b = load<u64>(BLK + (k << 3));
        if (b & b0) break;
        const land = (<u64>1) << heightOf(b & low);
        store<u64>(DIRECT + (k << 3), land);
        if (start) {
          store<u64>(R + (k << 3), b0 | land);
          store<u64>(PEND + (k << 3), b0 | land);
          store<u8>(INQ + k, 1);
          store<u8>(QUEUE + tail, <u8>k);
          tail++;
        }
        i += d;
      }
    }
  }
  if (isT) store<u64>(F0 + (at0 << 3), b0);
  while (head != tail) {
    const s = <i32>load<u8>(QUEUE + head);
    head = (head + 1) & 63;
    store<u8>(INQ + s, 0);
    const r = s / NXI;
    const xi = s - r * NXI;
    const N = load<u64>(PEND + (s << 3));
    store<u64>(PEND + (s << 3), 0);
    // shifts
    for (let d = -1; d < 2; d += 2) {
      const j = xi + d;
      if (j < 0 || j >= NXI) continue;
      const k = s + d;
      let t = N & ~load<u64>(BLK + (k << 3));
      if (t == 0) continue;
      if (isT) store<u64>(F0 + (k << 3), load<u64>(F0 + (k << 3)) | t);
      const seen = load<u64>(R + (k << 3));
      t &= ~seen;
      if (t != 0) {
        store<u64>(R + (k << 3), seen | t);
        store<u64>(PEND + (k << 3), load<u64>(PEND + (k << 3)) | t);
        tail = push(k, tail);
      }
    }
    // drop to the floor
    const blk = load<u64>(BLK + (s << 3));
    let m = N;
    let t: u64 = 0;
    while (m != 0) {
      const y = 63 - <i32>clz<u64>(m);
      const below = blk & (((<u64>1) << y) - 1);
      const land = 64 - <i32>clz<u64>(below);
      if (land != y) t |= (<u64>1) << land;
      m &= ((<u64>1) << land) - 1; // everything between the landing row and y falls to the same place
      if (below == 0) break;
    }
    if (t != 0) {
      if (isT) store<u64>(F0 + (s << 3), load<u64>(F0 + (s << 3)) | t);
      const seen = load<u64>(R + (s << 3));
      t &= ~seen;
      if (t != 0) {
        store<u64>(R + (s << 3), seen | t);
        store<u64>(PEND + (s << 3), load<u64>(PEND + (s << 3)) | t);
        tail = push(s, tail);
      }
    }
    if (piece == O) continue;
    // rotations: the first kick test that fits is taken
    for (let d = 0; d < 2; d++) {
      const r2 = (d == 0 ? r + 1 : r + 3) & 3;
      let rem = N;
      const kick = T_KICKS + (((kind * 4 + r) * 2 + d) * 40);
      for (let kt = 0; kt < 5; kt++) {
        const j = xi + load<i32>(kick + (kt << 3));
        if (j < 0 || j >= NXI) continue;
        const ky = load<i32>(kick + (kt << 3), 4);
        const k = r2 * NXI + j;
        const free = ~load<u64>(BLK + (k << 3));
        if (ky >= 0) {
          t = (rem << ky) & free & YMASK;
          rem &= ~(t >> ky);
        } else {
          t = (rem >> -ky) & free;
          rem &= ~(t << -ky);
        }
        if (t != 0) {
          if (isT) {
            const f = (kt == 4 ? F2 : F1) + (k << 3);
            store<u64>(f, load<u64>(f) | t);
          }
          const seen = load<u64>(R + (k << 3));
          t &= ~seen;
          if (t != 0) {
            store<u64>(R + (k << 3), seen | t);
            store<u64>(PEND + (k << 3), load<u64>(PEND + (k << 3)) | t);
            tail = push(k, tail);
          }
        }
        if (rem == 0) break;
      }
    }
  }
  let n = 0;
  if (isT) {
    for (let r = 0; r < 4; r++) {
      for (let i = 1; i < NXI - 1; i++) {
        const s = <usize>((r * NXI + i) << 3);
        const rest = load<u64>(R + s) & ((load<u64>(BLK + s) << 1) | 1);
        if (rest == 0) continue;
        const a = load<u64>(F0 + s) & rest;
        const p1 = load<u64>(F1 + s) & rest;
        const p2 = load<u64>(F2 + s) & rest;
        const mid = PADS + 2 * NPAD * 8 + <usize>((i - XO + PAD) << 3);
        const cl = load<u64>(mid - 8);
        const cr = load<u64>(mid, 8);
        const tl = cl >> 1;
        const tr = cr >> 1;
        const bl = (cl << 1) | 1;
        const br = (cr << 1) | 1;
        const c3 = (tl & tr & (bl | br)) | (bl & br & (tl | tr));
        const front = r == 0 ? tl & tr : r == 1 ? tr & br : r == 2 ? br & bl : bl & tl;
        const full = c3 & ((p1 & front) | p2);
        let mini = c3 & p1 & ~front;
        let none = a | ((p1 | p2) & ~c3);
        if (!minis) {
          none |= mini;
          mini = 0;
        }
        const direct = load<u64>(DIRECT + s);
        for (let kd = 0; kd < 3; kd++) {
          let m = kd == 0 ? none : kd == 1 ? mini : full;
          while (m != 0 && n < MAXP) {
            const y = <i32>ctz<u64>(m);
            store<u32>(FOUND + (n << 2), pack(i, y, r, kd, kd == 0 ? <i32>((direct >> y) & 1) : 0));
            n++;
            m &= m - 1;
          }
        }
      }
    }
    return n;
  }
  const two = piece == I || piece == S || piece == Z;
  const last = two ? 2 : nr;
  for (let r = 0; r < last; r++) {
    for (let i = 0; i < NXI; i++) {
      const s = <usize>((r * NXI + i) << 3);
      let m = load<u64>(R + s) & ((load<u64>(BLK + s) << 1) | 1);
      let dd = load<u64>(DIRECT + s);
      if (two) {
        // the other two states cover the same cells one row lower / one column to the left
        const o = s + 2 * NXI * 8;
        if (r == 0) {
          m |= (load<u64>(R + o) & ((load<u64>(BLK + o) << 1) | 1)) >> 1;
          dd |= load<u64>(DIRECT + o) >> 1;
        } else if (i + 1 < NXI) {
          m |= load<u64>(R + o, 8) & ((load<u64>(BLK + o, 8) << 1) | 1);
          dd |= load<u64>(DIRECT + o, 8);
        }
      }
      while (m != 0 && n < MAXP) {
        const y = <i32>ctz<u64>(m);
        store<u32>(FOUND + (n << 2), pack(i, y, r, 0, <i32>((dd >> y) & 1)));
        n++;
        m &= m - 1;
      }
    }
  }
  return n;
}

function fits(c: usize, piece: i32, rot: i32, x: i32, y: i32): bool {
  for (let k = 0; k < 4; k++) {
    const cx = x + dx(piece, rot, k);
    const cy = y + dy(piece, rot, k);
    if (cx < 0 || cx >= W || cy < 0) return false;
    if ((col(c, cx) >> cy) & 1) return false;
  }
  return true;
}

/** Place a piece and clear full rows. Returns the lines cleared. */
function lock(c: usize, piece: i32, rot: i32, x: i32, y: i32): i32 {
  for (let k = 0; k < 4; k++) {
    const p = c + (<usize>(x + dx(piece, rot, k)) << 3);
    store<u64>(p, load<u64>(p) | ((<u64>1) << (y + dy(piece, rot, k))));
  }
  let full = col(c, 0) & col(c, 1) & col(c, 2) & col(c, 3) & col(c, 4) & col(c, 5) & col(c, 6) & col(c, 7) & col(c, 8) & col(c, 9);
  if (full == 0) return 0;
  const lines = <i32>popcnt<u64>(full);
  while (full != 0) { // the highest full row first, so the ones below stay where they are
    const y = 63 - <i32>clz<u64>(full);
    const keep = ((<u64>1) << y) - 1;
    for (let x = 0; x < W; x++) {
      const v = col(c, x);
      store<u64>(c + (<usize>x << 3), (v & keep) | ((v >> 1) & ~keep));
    }
    full &= keep;
  }
  return lines;
}

/** Attack of one lock; combo = consecutive clearing pieces before this one (-1 or less: none). */
function attack(lines: i32, spin: i32, b2b: i32, combo: i32, pc: bool): void {
  if (lines == 0) {
    aAtt = 0;
    aGauge = 0;
    aB2b = b2b;
    aCombo = -1;
    aHard = false;
    return;
  }
  const nc = combo >= 0 ? combo + 1 : 0;
  const hard = lines == 4 || spin != 0;
  let a: i32;
  let g: i32;
  if (spin == 2) {
    const k = (lines < 3 ? lines : 3) << 2;
    a = load<i32>(A_TSPIN + k);
    g = load<i32>(G_TSPIN + k);
  } else if (spin == 1) {
    const k = (lines < 2 ? lines : 2) << 2;
    a = load<i32>(A_MINI + k);
    g = load<i32>(G_MINI + k);
  } else {
    a = load<i32>(A_CLEAR + (lines << 2));
    g = load<i32>(G_CLEAR + (lines << 2));
  }
  if (hard && b2b) {
    a += load<i32>(T_PARAMS);
    g += load<i32>(T_PARAMS);
  }
  const cb = load<i32>(T_PARAMS + ((4 + (nc < 31 ? nc : 31)) << 2));
  const gcb = load<i32>(G_COMBO + ((nc < 19 ? nc : 19) << 2));
  if (pc) {
    a = load<i32>(T_PARAMS, 4) + (load<i32>(T_PARAMS, 8) ? cb : 0);
    g = load<i32>(G_PC) + gcb;
  } else {
    a += cb;
    g += gcb;
  }
  aAtt = a;
  aGauge = g;
  aB2b = hard ? 1 : 0;
  aCombo = nc;
  aHard = hard;
}

/** What a placement earns by itself. */
function reward(lines: i32, spin: i32, piece: i32, pc: bool, comboGarbage: i32, att: i32, hardB2b: bool): f64 {
  let r = 0.0;
  if (lines > 0) {
    if (spin == 2) r += w(W_TSPIN1 + (lines < 3 ? lines : 3) - 1);
    else if (spin == 1) r += w(W_MINI1 + (lines < 2 ? lines : 2) - 1);
    else r += w(W_CLEAR1 + lines - 1);
    if (hardB2b) r += w(W_B2B_CLEAR);
    if (pc) r += w(W_PC);
    r += w(W_COMBO) * <f64>comboGarbage;
    r += w(W_ATTACK) * <f64>att;
  }
  if (piece == T && (spin == 0 || (lines == 0 && w(W_WASTED_STRICT) > 0.0))) r += w(W_WASTED_T);
  return r;
}

/** Presses a placement takes, the shorter way round for a piece that looks the same turned left or right. */
function inputs(piece: i32, x: i32, rot: i32, hold: i32): i32 {
  let n = x < SPAWN_X ? SPAWN_X - x : x - SPAWN_X;
  if (rot == 1 && (piece == I || piece == S || piece == Z)) {
    const m = x + 1 < SPAWN_X ? SPAWN_X - x - 1 : x + 1 - SPAWN_X;
    if (m < n) n = m;
  }
  return n + (rot == 2 ? 2 : rot & 1) + hold;
}

// ----------------------------------------------------------------------------- the evaluation
/** The rows filled in every column but x (and y, z if they are not -1). */
function rowsBut(c: usize, x: i32, y: i32, z: i32): u64 {
  let a = ONES;
  for (let i = 0; i < W; i++) if (i != x && i != y && i != z) a &= col(c, i);
  return a;
}

/** T-slots: tsd = lines of the best T-spin double / single slot, tst = lines of the best triple being built, tst3 = 3 if
 * a complete triple is on the field. */
function tslots(c: usize): void {
  tsd = 0;
  tst = 0;
  tst3 = 0;
  for (let x = 1; x < W - 1; x++) {
    const y = load<i32>(HS + (x << 2)) + 1;
    if (y >= H - 2) continue;
    const l = col(c, x - 1) >> (y - 1); // bit 0 = row y-1, 1 = y, 2 = y+1
    const r = col(c, x + 1) >> (y - 1);
    if ((l & 3) != 1 || (r & 3) != 1) continue;
    const tl = (l >> 2) & 1;
    if (tl == ((r >> 2) & 1)) continue;
    const o = tl != 0 ? x + 1 : x - 1;
    if (load<i32>(HS + (o << 2)) > y) continue;
    const lines = <i32>((rowsBut(c, x, -1, -1) >> (y - 1)) & 1) + <i32>((rowsBut(c, x, x - 1, x + 1) >> y) & 1);
    if (lines > tsd) tsd = lines;
  }
  for (let x = 0; x < W; x++) {
    const y = load<i32>(HS + (x << 2)) + 1;
    if (y >= H - 3) continue;
    for (let s = -1; s < 2; s += 2) {
      const nx = x + s;
      if (nx < 0 || nx >= W) continue;
      if (((col(c, nx) >> (y - 1)) & 7) != 5) continue; // notch at y between filled cells at y-1 and y+1
      const fx = x - s;
      if (fx < 0 || fx >= W || (col(c, fx) >> (y + 1)) & 1) continue;
      const a = rowsBut(c, x, -1, -1);
      const lines = <i32>((a >> (y - 1)) & 1) + <i32>((rowsBut(c, x, nx, -1) >> y) & 1) + <i32>((a >> (y + 1)) & 1);
      if (lines > tst) tst = lines;
      if (lines == 3) tst3 = 3;
    }
  }
  for (let x = 0; x < W; x++) {
    const v = col(c, x);
    const e = ~v;
    // three empty cells in the column (rows y-1..y+1) on a filled one, open above, a roof at y+3
    const base = (e << 1) & e & (e >> 1) & (e >> 2) & (v >> 3) & ((v << 2) | 2) & ~(<u64>1);
    if (base == 0) continue;
    for (let s = -1; s < 2; s += 2) {
      const n1 = x + s;
      const n2 = x + 2 * s;
      if (n1 < 0 || n1 >= W || n2 < 0 || n2 >= W) continue;
      const b = col(c, n1);
      const f = ~b;
      let m = base & f & (b >> 1) & (b << 1) & (f >> 2) & (f >> 3) & (~col(c, n2) >> 2);
      while (m != 0) {
        const y = <i32>ctz<u64>(m);
        m &= m - 1;
        if (y >= H - 4 || y >= load<i32>(HS + (x << 2)) + 4 || load<i32>(HS + (n1 << 2)) > y + 2
          || load<i32>(HS + (n2 << 2)) > y + 2) continue;
        const a = rowsBut(c, x, -1, -1);
        if ((a >> (y - 1)) & (rowsBut(c, x, n1, -1) >> y) & (a >> (y + 1)) & 1) tst3 = 3;
      }
    }
  }
}

@inline
function absi(a: i32): i32 {
  return a < 0 ? -a : a;
}

/** The transient value of a position. */
function evaluate(c: usize, tAvail: bool, incoming: i32, grise: i32, combo: i32): f64 {
  let maxh = 0;
  for (let x = 0; x < W; x++) {
    const h = heightOf(col(c, x));
    store<i32>(HS + (x << 2), h);
    if (h > maxh) maxh = h;
  }
  const top = maxh + grise;
  let ch = load<i32>(HS, 12);
  for (let x = 4; x < 7; x++) if (load<i32>(HS + (x << 2)) > ch) ch = load<i32>(HS + (x << 2));
  ch += grise;
  const ww = <i32>w(W_WIDE_W);
  const c0 = <i32>w(W_WIDE_COL);
  const wide = ww > 0 && w(W_WIDE_WELL) != 0.0;
  let v = w(W_HEIGHT) * <f64>top;
  let eff: i32;
  if (wide && c0 <= 3 && c0 + ww >= 7) {
    if (ch > TOP_HALF) v += w(W_TOP_HALF) * <f64>(ch - TOP_HALF);
    if (ch > TOP_QUARTER) v += w(W_TOP_QUARTER) * <f64>(ch - TOP_QUARTER);
    if (top > 20) v += w(W_TOP_QUARTER) * <f64>(top - 20);
    eff = ch + incoming;
  } else {
    if (top > TOP_HALF) v += w(W_TOP_HALF) * <f64>(top - TOP_HALF);
    if (top > TOP_QUARTER) v += w(W_TOP_QUARTER) * <f64>(top - TOP_QUARTER);
    eff = top + incoming;
  }
  if (ch > 11) v += w(W_CENTRE) * <f64>(ch - 11);
  if (ch > 15) v += w(W_CENTRE_TOP) * <f64>(ch - 15);
  if (eff > TOP_HALF) v += w(W_JEOPARDY) * <f64>(eff - TOP_HALF) * <f64>(eff - TOP_HALF);
  if (grise > 0) v += w(W_RISE) * <f64>grise;
  let well = 0;
  let hw = load<i32>(HS);
  for (let x = 1; x < W; x++) {
    const h = load<i32>(HS + (x << 2));
    if (h < hw) {
      hw = h;
      well = x;
    }
  }
  let depth = <i32>ctz<u64>(~(rowsBut(c, well, -1, -1) >> hw));
  if (depth > 20) depth = 20;
  const md = <i32>w(W_MAX_WELL);
  if (depth > md) depth = md;
  v += w(W_WELL_DEPTH) * <f64>depth;
  if (depth > 0) v += w(W_WELL_COL0 + well);
  let bump = 0;
  let bsq = 0;
  let prev = -1;
  for (let x = 0; x < W; x++) {
    if (x == well) continue;
    const h = load<i32>(HS + (x << 2));
    if (prev >= 0) {
      const d = absi(h - prev);
      bump += d;
      bsq += d * d;
    }
    prev = h;
  }
  v += w(W_BUMP) * <f64>bump + w(W_BUMP_SQ) * <f64>bsq;
  const M = ((<u64>1) << maxh) - 1;
  let a = col(c, 0);
  let rt = popcnt<u64>(~a & M);
  for (let x = 1; x < W; x++) {
    const b = col(c, x);
    rt += popcnt<u64>(a ^ b);
    a = b;
  }
  rt += popcnt<u64>(~a & M);
  v += w(W_ROW_TRANS) * <f64>(<i32>rt);
  let cav = 0;
  let ovh = 0;
  let cov = 0;
  let covsq = 0;
  for (let x = 0; x < W; x++) {
    const cx = col(c, x);
    let hol = ~cx & (((<u64>1) << load<i32>(HS + (x << 2))) - 1);
    if (hol == 0) continue;
    let opn: u64 = 0;
    if (x > 0) opn |= ~(((<u64>1) << load<i32>(HS + (x << 2) - 4)) - 1);
    if (x < W - 1) opn |= ~(((<u64>1) << load<i32>(HS + (x << 2), 4)) - 1);
    let k = <i32>popcnt<u64>(hol & opn);
    ovh += k;
    cav += <i32>popcnt<u64>(hol) - k;
    while (hol != 0) {
      const y = <i32>ctz<u64>(hol);
      hol &= hol - 1;
      k = <i32>popcnt<u64>((cx >> (y + 1)) & 63);
      cov += k;
      covsq += k * k;
    }
  }
  v += w(W_CAVITY) * <f64>cav + w(W_CAVITY_SQ) * <f64>cav * <f64>cav;
  v += w(W_OVERHANG) * <f64>ovh + w(W_OVERHANG_SQ) * <f64>ovh * <f64>ovh;
  v += w(W_COVERED) * <f64>cov + w(W_COVERED_SQ) * <f64>covsq;
  if (tAvail) {
    tslots(c);
    const ts = tst3 == 3 || tst == 3 ? 3 : tsd;
    if (tst > 0) v += w(W_TST_SHAPE) * <f64>tst;
    if (ts > 0) v += w(W_TSLOT1 + ts - 1);
  }
  let wideRows = 0;
  if (wide) {
    let out = ONES;
    for (let x = 0; x < W; x++) if (x < c0 || x >= c0 + ww) out &= col(c, x);
    let floor = 0;
    while (floor < H && (out >> floor) & 1) {
      let k = 0;
      for (let x = c0; x < c0 + ww; x++) if ((col(c, x) >> floor) & 1) k++;
      if (k < ww - 1) break;
      floor++;
    }
    wideRows = <i32>ctz<u64>(~(out >> floor));
    if (wideRows > H - floor) wideRows = H - floor;
    const target = w(W_WIDE_TARGET) > 0.0 ? <i32>w(W_WIDE_TARGET) : 16;
    v += w(W_WIDE_WELL) * <f64>(wideRows < target ? wideRows : target);
    if (w(W_WIDE_INSIDE) != 0.0) {
      let k = 0;
      for (let x = c0; x < c0 + ww; x++) k += <i32>popcnt<u64>(col(c, x) >> floor);
      if (k > 3) v += w(W_WIDE_INSIDE) * <f64>(k - 3);
    }
  }
  if (combo > 0 && w(W_COMBO_KEEP) > 0.0) {
    if (wide) {
      const fuel = wideRows < 10 ? wideRows : 10;
      v += w(W_COMBO_KEEP) * <f64>(combo < 10 ? combo : 10) * <f64>fuel * 0.25;
    } else {
      const fuel = maxh < 6 ? maxh : 6;
      v += (w(W_COMBO_KEEP) * <f64>(combo < 6 ? combo : 6) * <f64>fuel) / 6.0;
    }
  }
  return v;
}

// ----------------------------------------------------------------------------- openers
// Each template: rows allowed and rows required, u16 [oph] each, and the opener it belongs to
let opAllow: usize = 0;
let opReq: usize = 0;
let opId: usize = 0;
let nOp: i32 = 0;
let opH: i32 = 0;
let nMask: i32 = 1; // words of a mask with a bit per template
let opOn: bool = false;

/** Room for n opener templates of h rows; returns where the allowed rows start (u16 [n][h]), the required rows follow,
 * then an int32 per template: its opener. */
export function openerRoom(n: i32, h: i32): usize {
  nOp = n;
  opH = h;
  nMask = n > 0 ? (n + 63) >> 6 : 1;
  opAllow = heap.alloc(<usize>(2 * n * h * 2 + n * 4 + 8));
  opReq = opAllow + <usize>(n * h * 2);
  opId = opReq + <usize>(n * h * 2);
  return opAllow;
}

function colsFromRows(rows: usize, c: usize): void {
  for (let x = 0; x < W; x++) {
    let v: u64 = 0;
    for (let y = 0; y < H; y++) if ((load<u16>(rows + (y << 1)) >> x) & 1) v |= (<u64>1) << y;
    store<u64>(c + (<usize>x << 3), v);
  }
}

function rowsFromCols(c: usize, to: usize): void {
  for (let y = 0; y < H; y++) {
    let r = 0;
    for (let x = 0; x < W; x++) r |= <i32>((col(c, x) >> y) & 1) << x;
    store<u16>(to + (y << 1), <u16>r);
  }
}

/** out: a bit per opener template the field (rows) fits so far: every filled cell allowed, its required cells may still
 * be missing; limited to the openers in the set (0 = all). First-bag templates (nothing required) count only on a
 * fresh field. */
function openerMask(rows: usize, set: i64, isFresh: bool, out: usize): bool {
  memory.fill(out, 0, <usize>nMask << 3);
  for (let y = opH; y < H; y++) if (load<u16>(rows + (y << 1))) return false;
  let found = false;
  for (let t = 0; t < nOp; t++) {
    if (set != 0 && ((set >> load<i32>(opId + (<usize>t << 2))) & 1) == 0) continue;
    const allow = opAllow + <usize>(t * opH * 2);
    const req = opReq + <usize>(t * opH * 2);
    if (!isFresh) {
      let free = true;
      for (let y = 0; y < opH; y++) if (load<u16>(req + (y << 1))) {
        free = false;
        break;
      }
      if (free) continue;
    }
    let ok = true;
    for (let y = 0; y < opH; y++) if (load<u16>(rows + (y << 1)) & ~load<u16>(allow + (y << 1))) {
      ok = false;
      break;
    }
    if (ok) {
      const p = out + (<usize>(t >> 6) << 3);
      store<u64>(p, load<u64>(p) | ((<u64>1) << (t & 63)));
      found = true;
    }
  }
  return found;
}

/** The templates of a node (mask) that still fit after this placement go to `to`. Returns true if one of them has all
 * its required cells filled. */
function openerStep(mask: usize, to: usize, piece: i32, rot: i32, x: i32, y: i32, cleared: bool): bool {
  let credit = false;
  let lowest = H;
  let highest = 0;
  for (let k = 0; k < 4; k++) {
    const cy = y + dy(piece, rot, k);
    if (cy < lowest) lowest = cy;
    if (cy > highest) highest = cy;
  }
  memory.fill(to, 0, <usize>nMask << 3);
  if (highest >= opH) return false;
  // the cells of the piece as rows
  let r0 = 0;
  let r1 = 0;
  let r2 = 0;
  let r3 = 0;
  for (let k = 0; k < 4; k++) {
    const at = y + dy(piece, rot, k) - lowest;
    const bit = 1 << (x + dx(piece, rot, k));
    if (at == 0) r0 |= bit;
    else if (at == 1) r1 |= bit;
    else if (at == 2) r2 |= bit;
    else r3 |= bit;
  }
  for (let wd = 0; wd < nMask; wd++) {
    let m = load<u64>(mask + (<usize>wd << 3));
    let keep: u64 = 0;
    while (m != 0) {
      const bt = <i32>ctz<u64>(m);
      m &= m - 1;
      const t = (wd << 6) + bt;
      const allow = opAllow + <usize>((t * opH + lowest) * 2);
      if (r0 & ~<i32>load<u16>(allow)) continue;
      if (r1 && r1 & ~<i32>load<u16>(allow, 2)) continue;
      if (r2 && r2 & ~<i32>load<u16>(allow, 4)) continue;
      if (r3 && r3 & ~<i32>load<u16>(allow, 6)) continue;
      if (!cleared) keep |= (<u64>1) << bt;
      if (!credit) {
        const req = opReq + <usize>(t * opH * 2);
        let ok = true;
        for (let yy = 0; yy < opH; yy++) {
          const rq = <i32>load<u16>(req + (yy << 1));
          if (rq == 0) continue;
          let row = <i32>load<u16>(PROW + (yy << 1));
          const at = yy - lowest;
          if (at == 0) row |= r0;
          else if (at == 1) row |= r1;
          else if (at == 2) row |= r2;
          else if (at == 3) row |= r3;
          if ((row & rq) != rq) {
            ok = false;
            break;
          }
        }
        credit = ok;
      }
    }
    store<u64>(to + (<usize>wd << 3), keep);
  }
  return credit;
}

// ----------------------------------------------------------------------------- noise
let seedA: u64 = 1;

/** A normally distributed random number (xorshift64*, Marsaglia's polar method). */
function normal(): f64 {
  while (true) {
    const a = 2.0 * uniform() - 1.0;
    const b = 2.0 * uniform() - 1.0;
    const s = a * a + b * b;
    if (s < 1.0 && s > 0.0) return a * Math.sqrt((-2.0 * Math.log(s)) / s);
  }
}

function uniform(): f64 {
  seedA ^= seedA >> 12;
  seedA ^= seedA << 25;
  seedA ^= seedA >> 27;
  return <f64>((seedA * 0x2545f4914f6cdd1d) >> 11) * (1.0 / 9007199254740992.0);
}

export function tetrisSeed(a: i32): void {
  seedA = (<u64><u32>a * 0x9e3779b97f4a7c15) | 1;
}

// ----------------------------------------------------------------------------- the beam
// A node: columns u64[10], acc f64 @80, val f64 @88, state i32[10] @96, path u32[24] @136 (232 bytes, kept at 240)
const NODE: usize = 240;
const N_HOLD: usize = 96;
const N_B2B: usize = 100;
const N_COMBO: usize = 104;
const N_Q: usize = 108;
const N_REM: usize = 112;
const N_GRISE: usize = 116;
const N_SENT: usize = 120;
const N_GAUGE: usize = 124;
const N_UNREADY: usize = 128;
const N_FIRST: usize = 132;
const N_PATH: usize = 136;
// A child: state i32[10] as in a node, parent i32 @40, move u32 @44, acc f64 @48
const KID: usize = 56;
let room: i32 = 0;
let roomMask: i32 = 0;
let front: usize = 0; // after the known pieces
let nFront: i32 = 0;
let dFront: i32 = 0;
let nodes0: usize = 0;
let nodes1: usize = 0;
let last: usize = 0; // after the last extension
let nLast: i32 = 0;
let kids: usize = 0;
let kidVal: usize = 0;
let tmpVal: usize = 0;
let order: usize = 0;
let table: usize = 0;
let tableSize: i32 = 0;
let maxKids: i32 = 0;
let frontMask: usize = 0;
let masks0: usize = 0;
let masks1: usize = 0;
let kidMask: usize = 0;
let curMask: usize = 0;

/** Room for a beam of this width (memory only ever grows). */
function reserve(width: i32): void {
  if (width > room) {
    room = width;
    maxKids = width * 2 * 96;
    front = heap.alloc(<usize>width * NODE);
    nodes0 = heap.alloc(<usize>width * NODE);
    nodes1 = heap.alloc(<usize>width * NODE);
    kids = heap.alloc(<usize>maxKids * KID);
    kidVal = heap.alloc(<usize>maxKids << 3);
    tmpVal = heap.alloc(<usize>maxKids << 3);
    order = heap.alloc(<usize>maxKids << 2);
    tableSize = 64;
    while (tableSize < width * 4) tableSize <<= 1;
    table = heap.alloc(<usize>tableSize << 3);
    roomMask = 0;
  }
  if (opOn && roomMask == 0) {
    roomMask = 1;
    const n = <usize>nMask << 3;
    frontMask = heap.alloc(<usize>room * n);
    masks0 = heap.alloc(<usize>room * n);
    masks1 = heap.alloc(<usize>room * n);
    kidMask = heap.alloc(<usize>maxKids * n);
  }
}

/** Search the first `depth` pieces of T_PIECES (nPieces known) from the position in T_ROWS / T_SET. Returns the number
 * of first moves (T_FIRST, T_VAL). */
export function tetrisRun(depth: i32, nPieces: i32, width: i32): i32 {
  canHold = load<i32>(T_SET, 24) != 0;
  useHold = load<i32>(T_SET, 28) != 0;
  fresh = load<i32>(T_SET, 32) != 0;
  oppEff = load<i32>(T_SET, 36);
  pvt = load<i32>(T_SET, 40) != 0;
  eta = load<i32>(T_SET, 44);
  puyoH = load<i32>(T_SET, 48);
  puyoPend = load<i32>(T_SET, 52);
  mult = load<f64>(T_SETF);
  noise = load<f64>(T_SETF, 8);
  minis = load<i32>(T_PARAMS, 12) != 0;
  opOn = w(W_OPENER) != 0.0 && nOp > 0;
  reserve(width);
  if (opOn) opOn = openerMask(T_ROWS, <i64>w(W_OPENER_SET), fresh, masks0);
  memory.fill(nodes0, 0, NODE);
  colsFromRows(T_ROWS, nodes0);
  store<i32>(nodes0, load<i32>(T_SET), N_HOLD);
  store<i32>(nodes0, load<i32>(T_SET, 4), N_B2B);
  store<i32>(nodes0, load<i32>(T_SET, 8), N_COMBO);
  store<i32>(nodes0, load<i32>(T_SET, 12), N_REM);
  store<i32>(nodes0, load<i32>(T_SET, 16), N_GAUGE);
  store<i32>(nodes0, load<i32>(T_SET, 20), N_UNREADY);
  store<i32>(nodes0, -1, N_FIRST);
  nFirst = 0;
  for (let i = 0; i < MAX_FIRST; i++) {
    store<f64>(T_VAL + (i << 3), -1e18);
    store<f64>(T_GAP + (i << 3), -1.0);
  }
  nLast = beam(1, 0, depth, nPieces, width, T_VAL, T_GAP);
  nFront = nLast;
  dFront = depthReached;
  memory.copy(front, last, <usize>nFront * NODE);
  if (opOn) memory.copy(frontMask, curMask, <usize>nFront * (<usize>nMask << 3));
  return nFirst;
}

/** Go on from where tetrisRun ended up to ply `depth`, with nPieces pieces in T_PIECES (the known ones first); the values
 * of the first moves go to T_EXT. */
export function tetrisExtend(depth: i32, nPieces: i32, width: i32): i32 {
  memory.copy(nodes0, front, <usize>nFront * NODE);
  if (opOn) memory.copy(masks0, frontMask, <usize>nFront * (<usize>nMask << 3));
  memory.copy(T_EXT, T_VAL, MAX_FIRST * 8);
  memory.copy(GAP2, T_GAP, MAX_FIRST * 8);
  nLast = beam(nFront, dFront, depth, nPieces, width, T_EXT, GAP2);
  return nLast;
}

/** The nodes after the known pieces (0) or after the last extension (1), sorted by value: their number, where they
 * start, plies done. */
export function tetrisNodes(which: i32): i32 {
  return which ? nLast : nFront;
}
export function tetrisNodesAt(which: i32): usize {
  return which ? last : front;
}
export function tetrisDepth(which: i32): i32 {
  return which ? depthReached : dFront;
}
let depthReached: i32 = 0;

/** Run the beam from ply d0 to d1 (exclusive) on the n nodes in nodes0. val: the best value found under each first move;
 * a first move whose lines all fell out of the beam is worth its gap (how far it was behind when that happened) less
 * than the worst line still in it, so that averages over sampled futures stay meaningful. Returns the nodes left, which
 * are at `last`. */
function beam(nCur: i32, d0: i32, d1: i32, nPieces: i32, width: i32, val: usize, gap: usize): i32 {
  const set: i64 = opOn ? <i64>w(W_OPENER_SET) : 0;
  const timed = w(W_SOFTDROP) != 0.0 || w(W_SOFTDROP_BASE) != 0.0;
  const maskBytes = <usize>nMask << 3;
  const hmask = <u64>(tableSize - 1);
  let cur = nodes0;
  let nxt = nodes1;
  let mcur = masks0;
  let mnxt = masks1;
  let reached = d0;
  for (let d = d0; d < d1; d++) {
    let nk = 0;
    for (let i = 0; i < MAX_FIRST; i++) store<f64>(DVAL + (i << 3), -1e18);
    for (let p = 0; p < nCur; p++) {
      const node = cur + <usize>p * NODE;
      const q = load<i32>(node, N_Q);
      if (q >= nPieces) continue;
      const piece = load<i32>(T_PIECES + (q << 2));
      const hold = load<i32>(node, N_HOLD);
      const b2b = load<i32>(node, N_B2B);
      const pmask = mcur + <usize>p * maskBytes;
      let live = false;
      if (opOn) {
        for (let wd = 0; wd < nMask; wd++) if (load<u64>(pmask + (<usize>wd << 3))) live = true;
        if (live) rowsFromCols(node, PROW);
      }
      for (let opt = 0; opt < 2; opt++) {
        let pp = piece;
        let nh = hold;
        let nq = q + 1;
        if (opt) {
          if (!useHold || (d == 0 && !canHold)) continue;
          if (hold < 0) {
            if (q + 1 >= nPieces) continue;
            pp = load<i32>(T_PIECES + (q << 2), 4);
            nq = q + 2;
          } else pp = hold;
          nh = piece;
          if (pp == piece) continue;
        }
        const n = moves(node, pp);
        if (n == 0) continue;
        const sy0 = fits(node, pp, 0, SPAWN_X, SPAWN_Y - 1) ? SPAWN_Y - 1 : SPAWN_Y;
        let tav = nh == T;
        for (let k = nq; k < nPieces && k < nq + 4; k++) if (load<i32>(T_PIECES + (k << 2)) == T) tav = true;
        for (let j = 0; j < n; j++) {
          if (nk >= maxKids) break;
          const mv = load<u32>(FOUND + (j << 2));
          const x = <i32>(mv & 15) - XO;
          const y = <i32>((mv >> 4) & 63);
          const rot = <i32>((mv >> 10) & 3);
          const spin = <i32>((mv >> 12) & 3);
          copyField(C, node);
          const lines = lock(C, pp, rot, x, y);
          let pc = false;
          if (lines > 0) {
            pc = (col(C, 0) | col(C, 1) | col(C, 2) | col(C, 3) | col(C, 4) | col(C, 5) | col(C, 6) | col(C, 7) | col(C, 8) | col(C, 9)) == 0;
          }
          attack(lines, spin, b2b, load<i32>(node, N_COMBO), pc);
          const att = aAtt;
          const nb2b = aB2b;
          const ncombo = aCombo;
          const cg = lines > 0 && ncombo > 0 ? load<i32>(T_PARAMS + ((4 + (ncombo < 31 ? ncombo : 31)) << 2)) : 0;
          let rw = reward(lines, spin, pp, pc, cg, att, aHard && b2b == 1);
          const kmask = kidMask + <usize>nk * maskBytes;
          if (opOn) {
            if (!live) memory.fill(kmask, 0, maskBytes);
            else {
              if (openerStep(pmask, kmask, pp, rot, x, y, lines > 0)) rw += w(W_OPENER);
              if (lines > 0) {
                rowsFromCols(C, ROWS);
                openerMask(ROWS, set, false, kmask);
              }
            }
          }
          // placements a hard drop cannot reach cost time (soft drop, tucks, spins)
          if (timed && ((mv >> 14) & 1) == 0) {
            rw += w(W_SOFTDROP_BASE) + w(W_SOFTDROP) * <f64>(sy0 > y ? sy0 - y : 0);
          }
          if (w(W_INPUT) != 0.0) rw += w(W_INPUT) * <f64>inputs(pp, x, rot, opt);
          let dead = false;
          let nrem = load<i32>(node, N_REM);
          let nunready = load<i32>(node, N_UNREADY);
          let ngrise = load<i32>(node, N_GRISE);
          let ngauge = load<i32>(node, N_GAUGE);
          if (pvt && nunready > 0 && d >= eta) {
            nrem += nunready;
            nunready = 0;
          }
          let net = lines > 0 ? att : 0;
          let used = 0;
          if (nrem > 0) {
            const cancel = net >= nrem ? nrem : net;
            if (cancel > 0) {
              rw += w(W_GARBAGE_CANCEL) * <f64>cancel;
              used += cancel;
            }
            net -= cancel;
            const g = nrem - cancel;
            if (g > 0) {
              if (opOn) memory.fill(kmask, 0, maskBytes); // garbage under the field: no opener fits
              const rise = g < 7 ? g : 7;
              ngrise += rise;
              nrem = g - rise;
            } else nrem = 0;
          }
          if (pvt && nunready > 0 && net > 0) {
            const cu = net >= nunready ? nunready : net;
            rw += w(W_GARBAGE_CANCEL) * <f64>cu;
            used += cu;
            nunready -= cu;
            net -= cu;
          }
          if (pvt) {
            if (lines > 0) {
              const more = aGauge - used;
              if (more > 0) {
                let ng2 = ngauge + more;
                if (ng2 > GAUGE_MAX) ng2 = GAUGE_MAX;
                rw += 26.0 * <f64>(load<i32>(NUISANCE + (ng2 << 2)) - load<i32>(NUISANCE + (ngauge << 2))) * mult;
                ngauge = ng2;
              }
            } else {
              if (ngauge > 0) {
                const nuis = <f64>load<i32>(NUISANCE + (ngauge << 2)) * mult;
                const left = 12 - puyoH;
                if (puyoH >= 8 && <f64>puyoPend + nuis >= <f64>(6 * (left > 1 ? left : 1))) {
                  if (d == 0) rw += 450.0;
                  else if (d == 1) rw += 200.0;
                }
              }
              ngauge = 0;
            }
          }
          const psent = load<i32>(node, N_SENT);
          const nsent = psent + net;
          if (oppEff >= 15 && net > 0) {
            let press = <f64>(oppEff - 14) * 20.0;
            if (press > 100.0) press = 100.0;
            const over = oppEff + nsent >= 20 && oppEff + psent < 20;
            if (d == 0) {
              rw += press * <f64>net;
              if (over) rw += 2000.0;
            } else if (d == 1) {
              rw += 0.6 * press * <f64>net;
              if (over) rw += 900.0;
            }
          }
          if (lines == 0) {
            let low = H;
            for (let k = 0; k < 4; k++) {
              const cy = y + dy(pp, rot, k);
              if (cy < low) low = cy;
            }
            if (low + load<i32>(node, N_GRISE) >= VIS) dead = true;
          }
          if (!dead && nq < nPieces) {
            const sy = SPAWN_Y - ngrise;
            if (sy < 0 || !fits(C, load<i32>(T_PIECES + (nq << 2)), 0, SPAWN_X, sy)) dead = true;
          }
          let acc = load<f64>(node, 80) + rw;
          let v = acc + evaluate(C, tav, nrem + nunready, ngrise, ncombo) + w(W_B2B) * <f64>nb2b;
          if (noise > 0.0) v += normal() * noise;
          if (dead) {
            v += w(W_DEATH);
            acc += w(W_DEATH);
          }
          let fi: i32;
          if (d == 0) {
            fi = nFirst;
            if (nFirst < MAX_FIRST) {
              store<u32>(T_FIRST + (nFirst << 2), mv | (<u32>opt << 15) | (<u32>pp << 16));
              nFirst++;
            } else fi = nFirst - 1;
          } else fi = load<i32>(node, N_FIRST);
          if (v > load<f64>(DVAL + (fi << 3))) store<f64>(DVAL + (fi << 3), v);
          store<f64>(kidVal + (<usize>nk << 3), v);
          const kid = kids + <usize>nk * KID;
          store<i32>(kid, nh);
          store<i32>(kid, nb2b, 4);
          store<i32>(kid, ncombo, 8);
          store<i32>(kid, nq, 12);
          store<i32>(kid, nrem, 16);
          store<i32>(kid, ngrise, 20);
          store<i32>(kid, nsent, 24);
          store<i32>(kid, ngauge, 28);
          store<i32>(kid, nunready, 32);
          store<i32>(kid, fi, 36);
          store<i32>(kid, p, 40);
          store<u32>(kid, mv | (<u32>opt << 15) | (<u32>pp << 16), 44);
          store<f64>(kid, acc, 48);
          nk++;
        }
      }
    }
    if (nk == 0) break;
    reached = d + 1;
    // keep the best `width` different children (field, hold, back-to-back, combo, queue position, garbage)
    let nNew = 0;
    let want = 3 * width;
    while (true) {
      const thr = kthLargest(kidVal, nk, want, tmpVal);
      let m = 0;
      for (let i = 0; i < nk; i++) if (load<f64>(kidVal + (<usize>i << 3)) >= thr) {
        store<i32>(order + (<usize>m << 2), i);
        m++;
      }
      sortBestFirst(order, m, kidVal);
      memory.fill(table, 0, <usize>tableSize << 3);
      nNew = 0;
      for (let oi = 0; oi < m; oi++) {
        if (nNew >= width) break;
        const i = load<i32>(order + (<usize>oi << 2));
        const kid = kids + <usize>i * KID;
        const par = cur + <usize>load<i32>(kid, 40) * NODE;
        const to = nxt + <usize>nNew * NODE;
        const mv = load<u32>(kid, 44);
        copyField(to, par);
        lock(to, <i32>(mv >> 16), <i32>((mv >> 10) & 3), <i32>(mv & 15) - XO, <i32>((mv >> 4) & 63));
        let h: u64 = 0x9e3779b97f4a7c15;
        for (let x = 0; x < W; x++) {
          h = (h ^ col(to, x)) * 0xff51afd7ed558ccd;
          h ^= h >> 32;
        }
        for (let k = 0; k < 9; k++) {
          if (k == 6) continue; // lines sent
          h = (h ^ <u64>(<i64>load<i32>(kid + (<usize>k << 2)) + 3)) * 0xc4ceb9fe1a85ec53;
          h ^= h >> 29;
        }
        if (h == 0) h = 1;
        let slot = h & hmask;
        let dup = false;
        while (true) {
          const e = load<u64>(table + (<usize>slot << 3));
          if (e == 0) break;
          if (e == h) {
            dup = true;
            break;
          }
          slot = (slot + 1) & hmask;
        }
        if (dup) continue;
        store<u64>(table + (<usize>slot << 3), h);
        store<f64>(to, load<f64>(kid, 48), 80);
        store<f64>(to, load<f64>(kidVal + (<usize>i << 3)), 88);
        memory.copy(to + N_HOLD, kid, 40);
        const done = d < PATH ? d : PATH;
        memory.copy(to + N_PATH, par + N_PATH, <usize>done << 2);
        if (d < PATH) store<u32>(to + (<usize>d << 2), mv, N_PATH);
        if (opOn) memory.copy(mnxt + <usize>nNew * maskBytes, kidMask + <usize>i * maskBytes, maskBytes);
        nNew++;
      }
      if (nNew >= width || m >= nk) break;
      want *= 4;
    }
    let thr = 1e18;
    memory.fill(KEPT, 0, MAX_FIRST);
    for (let k = 0; k < nNew; k++) {
      const node = nxt + <usize>k * NODE;
      const v = load<f64>(node, 88);
      if (v < thr) thr = v;
      store<u8>(KEPT + load<i32>(node, N_FIRST), 1);
    }
    for (let i = 0; i < nFirst; i++) {
      const v = load<f64>(DVAL + (i << 3));
      if (v > -1e17) {
        store<f64>(val + (i << 3), v);
        if (!load<u8>(KEPT + i)) store<f64>(gap + (i << 3), max(1e-3, thr - v));
      } else {
        if (load<f64>(gap + (i << 3)) < 0.0) store<f64>(gap + (i << 3), 1e7); // no placement left at all
        store<f64>(val + (i << 3), thr - load<f64>(gap + (i << 3)));
      }
    }
    nCur = nNew;
    const t = cur;
    cur = nxt;
    nxt = t;
    const mt = mcur;
    mcur = mnxt;
    mnxt = mt;
  }
  last = cur;
  curMask = mcur;
  depthReached = reached;
  return nCur;
}

// ----------------------------------------------------------------------------- perfect clears
/** The line found by tetrisPerfect: a packed move per piece. */
export const T_LINE: usize = memory.data(8 * 4, 16);
const SEEN_BITS: i32 = 14; // slots of the table of failed fields
let seenFields: usize = 0;
let pcMoves: usize = 0; // u32 [8][2 * MAXP]
const P_COLS: usize = memory.data(9 * 80, 16);
const P_Q: usize = memory.data(9 * 4, 16);
const P_HOLD: usize = memory.data(9 * 4, 16);
const P_H: usize = memory.data(9 * 4, 16);
const P_CNT: usize = memory.data(9 * 4, 16);
const P_IT: usize = memory.data(9 * 4, 16);

/** False if a wall leaves a number of empty cells on its left that pieces of four cannot fill. A piece crosses from one
 * column to the next only within a row, and clearing rows never opens a wall. */
function splitsOk(c: usize, h: i32): bool {
  const full = ((<u64>1) << h) - 1;
  let left = 0;
  for (let x = 0; x < W - 1; x++) {
    const e = ~col(c, x) & full;
    left += <i32>popcnt<u64>(e);
    if ((e & ~col(c, x + 1)) == 0 && (left & 3)) return false;
  }
  return true;
}

/** Fill the lowest h0 (at most 4) rows of T_ROWS with exactly k0 (at most 8) pieces: the nPieces of T_PIECES and the hold
 * of T_SET. Returns 1 if it can be done (the line is in T_LINE), 0 if not, -1 if the nodes (move generations) ran out.
 *
 * The beam keeps the fields that look best, and the way to a perfect clear often does not; but once a low field needs
 * only a few more pieces, every way to fill it can be tried. A branch ends when a placement leaves the rows being
 * cleared, when splitsOk says it cannot be filled, or when the same field was already tried with the same pieces to come. */
export function tetrisPerfect(h0: i32, k0: i32, nPieces: i32, maxNodes: i32): i32 {
  if (seenFields == 0) {
    seenFields = heap.alloc(<usize>8 << SEEN_BITS);
    pcMoves = heap.alloc(8 * 2 * MAXP * 4);
  }
  memory.fill(seenFields, 0, <usize>8 << SEEN_BITS);
  const canHoldNow = load<i32>(T_SET, 24) != 0;
  const holdOk = load<i32>(T_SET, 28) != 0;
  minis = load<i32>(T_PARAMS, 12) != 0;
  colsFromRows(T_ROWS, P_COLS);
  if (!splitsOk(P_COLS, h0)) return 0;
  store<i32>(P_Q, 0);
  store<i32>(P_HOLD, load<i32>(T_SET));
  store<i32>(P_H, h0);
  let d = 0;
  let nodes = 0;
  let isNew = true;
  while (d >= 0) {
    const at = <usize>d << 2;
    const c = P_COLS + <usize>d * 80;
    const list = pcMoves + <usize>d * (2 * MAXP * 4);
    const q = load<i32>(P_Q + at);
    const hold = load<i32>(P_HOLD + at);
    const h = load<i32>(P_H + at);
    const cur = q < nPieces ? load<i32>(T_PIECES + (<usize>q << 2)) : -1;
    if (isNew) { // the placements of this level
      isNew = false;
      store<i32>(P_IT + at, 0);
      let m = 0;
      for (let swap = 0; swap < 2; swap++) {
        let p = cur;
        if (swap) {
          if (!holdOk || (d == 0 && !canHoldNow) || cur < 0) break;
          p = hold >= 0 ? hold : q + 1 < nPieces ? load<i32>(T_PIECES + (<usize>q << 2), 4) : -1;
          if (p == cur) break;
        }
        if (p < 0) {
          // the queue is used up: only the held piece is left
          if (swap == 0 && hold >= 0 && holdOk && (d > 0 || canHoldNow)) p = hold;
          else continue;
        }
        nodes++;
        if (nodes > maxNodes) return -1;
        const g = moves(c, p);
        for (let i = 0; i < g; i++) {
          const mv = load<u32>(FOUND + (<usize>i << 2));
          let top = 0;
          for (let j = 0; j < 4; j++) {
            const y = <i32>((mv >> 4) & 63) + dy(p, <i32>((mv >> 10) & 3), j);
            if (y > top) top = y;
          }
          if (top < h) {
            store<u32>(list + (<usize>m << 2), mv | (<u32>(swap || cur < 0 ? 1 : 0) << 15) | (<u32>p << 16));
            m++;
          }
        }
      }
      store<i32>(P_CNT + at, m);
    }
    const i = load<i32>(P_IT + at);
    if (i >= load<i32>(P_CNT + at)) {
      d--;
      continue;
    }
    store<i32>(P_IT + at, i + 1);
    const mv = load<u32>(list + (<usize>i << 2));
    const next = c + 80;
    copyField(next, c);
    const lines = lock(next, <i32>(mv >> 16), <i32>((mv >> 10) & 3), <i32>(mv & 15) - XO, <i32>((mv >> 4) & 63));
    store<u32>(T_LINE + at, mv);
    const left = h - lines;
    if (left == 0) return 1;
    if (d + 1 >= k0 || !splitsOk(next, left)) continue;
    let nq: i32;
    let nh: i32;
    if (((mv >> 15) & 1) == 0) {
      nq = q + 1;
      nh = hold;
    } else if (q >= nPieces) { // the held piece after the last of the queue
      nq = q;
      nh = -1;
    } else {
      nq = q + (hold >= 0 ? 1 : 2);
      nh = cur;
    }
    store<i32>(P_Q + at, nq, 4);
    store<i32>(P_HOLD + at, nh, 4);
    store<i32>(P_H + at, left, 4);
    let key = <u64>(nq * 8 + nh + 1); // the whole state in one word: at most 4 bits a column
    for (let x = 0; x < W; x++) key = (key << 4) | col(next, x);
    const s = seenFields + (<usize>((key * 0x9e3779b97f4a7c15) >> (64 - SEEN_BITS)) << 3);
    if (load<u64>(s) == key) continue;
    store<u64>(s, key); // searched right away; it only comes back here if it fails
    d++;
    isNew = true;
  }
  return 0;
}

/** Lines of the best T-spin slot on the field in T_ROWS (0 = none). */
export function tetrisSlot(): i32 {
  colsFromRows(T_ROWS, C);
  for (let x = 0; x < W; x++) store<i32>(HS + (x << 2), heightOf(col(C, x)));
  tslots(C);
  return tst == 3 || tst3 == 3 ? 3 : tsd;
}

/** Value of the field in T_ROWS. */
export function tetrisEvaluate(tAvail: bool, incoming: i32, grise: i32, combo: i32): f64 {
  colsFromRows(T_ROWS, C);
  return evaluate(C, tAvail, incoming, grise, combo);
}

/** Call once T_CELLS is filled in. */
export function tetrisInit(): void {
  for (let dyi = 0; dyi < 5; dyi++) {
    const wall = dyi < 3 ? ONES : dyi == 3 ? ONES >> 1 : ONES >> 2;
    for (let i = 0; i < NPAD; i++) store<u64>(PADS + <usize>((dyi * NPAD + i) << 3), wall);
  }
  for (let p = 0; p < 7; p++) {
    for (let r = 0; r < 4; r++) {
      for (let k = 0; k < 4; k++) {
        store<i32>(PADOFF + (((p * 4 + r) * 4 + k) << 2), ((dy(p, r, k) + 2) * NPAD + dx(p, r, k) + PAD - XO) << 3);
      }
    }
  }
}
