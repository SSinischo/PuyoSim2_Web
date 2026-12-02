/** Falling-block search: the position evaluation (Cold Clear style) and a beam search over the known pieces
 * (port of chainbot/tetris/search_core.py). */
import { W, H, VIS, FULL, T, TS_NONE, TS_MINI, TS_FULL, GAUGE_NUISANCE, GAUGE_MAX, cdx, cdy } from "./rules";
import { MoveGen, lockCount, attack, spawnState, heights, countBits, isEmpty, fits, dropY, TBoard, MAX_PLACEMENTS } from "./core";
import { Rng } from "../util/rng";
import openersData from "../data/openers.json";

export const W_HEIGHT = 0, W_TOP_HALF = 1, W_TOP_QUARTER = 2, W_BUMP = 3, W_BUMP_SQ = 4, W_ROW_TRANS = 5, W_CAVITY = 6,
  W_CAVITY_SQ = 7, W_OVERHANG = 8, W_OVERHANG_SQ = 9, W_COVERED = 10, W_COVERED_SQ = 11, W_WELL_DEPTH = 12,
  W_MAX_WELL = 13, W_B2B = 14, W_TSLOT1 = 15, W_TSLOT2 = 16, W_TSLOT3 = 17, W_JEOPARDY = 18, W_CLEAR1 = 19,
  W_CLEAR2 = 20, W_CLEAR3 = 21, W_CLEAR4 = 22, W_TSPIN1 = 23, W_TSPIN2 = 24, W_TSPIN3 = 25, W_MINI1 = 26,
  W_MINI2 = 27, W_PC = 28, W_B2B_CLEAR = 29, W_COMBO = 30, W_WASTED_T = 31, W_ATTACK = 32, W_WIDE_WELL = 33,
  W_WIDE_COL = 34, W_WIDE_W = 35, W_DEATH = 36, W_GARBAGE_CANCEL = 37, W_WELL_COL0 = 38;
export const W_SOFTDROP = W_WELL_COL0 + W;
export const W_SOFTDROP_BASE = W_SOFTDROP + 1;
export const W_WIDE_INSIDE = W_SOFTDROP + 2;
export const W_TST_SHAPE = W_SOFTDROP + 3;
export const W_WASTED_STRICT = W_SOFTDROP + 4;
export const W_WIDE_TARGET = W_SOFTDROP + 5;
export const W_OPENER = W_SOFTDROP + 6;
export const W_OPENER_SET = W_SOFTDROP + 7;
export const W_COMBO_KEEP = W_SOFTDROP + 8;
export const N_WEIGHTS = W_SOFTDROP + 9;
const TOP_HALF = 10;
const TOP_QUARTER = 15;

// ---------------------------------------------------------------- opener templates (openers.py)
export const OP_NAMES: string[] = openersData.names;
export const OP_ABOUT: string[] = openersData.about;
export const OPH: number = openersData.oph;
export const N_TEMPLATES = openersData.ids.length;
export const OP_ALLOW = new Uint16Array(N_TEMPLATES * OPH);
export const OP_REQ = new Uint16Array(N_TEMPLATES * OPH);
export const OP_IDS = Int32Array.from(openersData.ids);
const OP_REQ_ANY = new Uint8Array(N_TEMPLATES);
for (let t = 0; t < N_TEMPLATES; t++) {
  for (let y = 0; y < OPH; y++) {
    OP_ALLOW[t * OPH + y] = openersData.allow[t][y];
    OP_REQ[t * OPH + y] = openersData.req[t][y];
    if (openersData.req[t][y]) OP_REQ_ANY[t] = 1;
  }
}
const OPB = 32;
export const NWD = Math.max(1, Math.ceil(N_TEMPLATES / OPB));

/** The "opener_set" weight for a repertoire: 0 = every opener, else a bit per opener index. */
export function openerSetMask(names: string[]): number {
  let m = 0;
  for (const nm of names) {
    const k = OP_NAMES.indexOf(nm);
    if (k >= 0) m += 2 ** k;
  }
  return m;
}

const opsetHas = (opset: number, id: number) => opset === 0 || Math.floor(opset / 2 ** id) % 2 === 1;

/** No line cleared and no garbage risen yet: every cell on the field is one of the pieces placed. */
export function freshField(board: TBoard, moveNo: number): boolean {
  let cells = 0;
  for (let r = 0; r < H; r++) cells += countBits(board[r]);
  return cells === 4 * moveNo;
}

/** Openers whose templates the field fits, in name order ([] for an empty field). */
export function openerFits(board: TBoard, names: string[] | null = null, fresh = true): string[] {
  let anyCell = false;
  for (let r = 0; r < H; r++) {
    if (board[r]) anyCell = true;
    if (r >= OPH && board[r]) return [];
  }
  if (!anyCell) return [];
  const found = new Set<number>();
  for (let t = 0; t < N_TEMPLATES; t++) {
    const k = OP_IDS[t];
    if (found.has(k) || (names && names.length && !names.includes(OP_NAMES[k]))) continue;
    if (!fresh && !OP_REQ_ANY[t]) continue;
    let ok = true;
    for (let y = 0; y < OPH; y++) {
      const a = OP_ALLOW[t * OPH + y], rq = OP_REQ[t * OPH + y];
      if ((board[y] & ~a) !== 0 || (board[y] & rq) !== rq) {
        ok = false;
        break;
      }
    }
    if (ok) found.add(k);
  }
  return [...found].sort((a, b) => a - b).map((k) => OP_NAMES[k]);
}

export function describeOpeners(board: TBoard, names: string[] | null = null, limit = 3, fresh = true): string {
  const f = openerFits(board, names, fresh);
  if (!f.length) return "";
  return f.slice(0, limit).join(", ") + (f.length > limit ? ` (+${f.length - limit} more)` : "");
}

/** out: a bit per template the field fits so far (limited to opset). Returns true if any. */
function openerMask(b: TBoard, opset: number, fresh: boolean, out: Uint32Array, off: number): boolean {
  for (let i = 0; i < NWD; i++) out[off + i] = 0;
  for (let y = OPH; y < H; y++) if (b[y] !== 0) return false;
  let found = false;
  for (let t = 0; t < N_TEMPLATES; t++) {
    if (!opsetHas(opset, OP_IDS[t])) continue;
    if (!fresh && !OP_REQ_ANY[t]) continue;
    let ok = true;
    for (let y = 0; y < OPH; y++) {
      if ((b[y] & ~OP_ALLOW[t * OPH + y]) !== 0) {
        ok = false;
        break;
      }
    }
    if (ok) {
      out[off + ((t / OPB) | 0)] |= 1 << t % OPB;
      found = true;
    }
  }
  return found;
}

// ---------------------------------------------------------------- evaluation
function cell(b: TBoard, x: number, y: number): boolean {
  if (x < 0 || x >= W || y < 0) return true;
  if (y >= H) return false;
  return ((b[y] >> x) & 1) === 1;
}

/** [best TSD/TSS slot lines, TST structure lines, 3 if a complete TST slot] */
export function tslots(b: TBoard, hs: Int32Array): [number, number, number] {
  let best = 0;
  let tst = 0;
  for (let x = 1; x < W - 1; x++) {
    const y = hs[x] + 1;
    if (y >= H - 2) continue;
    if (cell(b, x - 1, y) || cell(b, x, y) || cell(b, x + 1, y)) continue;
    if (!(cell(b, x - 1, y - 1) && cell(b, x + 1, y - 1))) continue;
    const tl = cell(b, x - 1, y + 1);
    const tr = cell(b, x + 1, y + 1);
    if (tl === tr) continue;
    if (cell(b, x, y + 1)) continue;
    const o = tl ? x + 1 : x - 1;
    if (hs[o] > y) continue;
    let lines = 0;
    if ((b[y - 1] | (1 << x)) === FULL) lines++;
    if ((b[y] | (1 << (x - 1)) | (1 << x) | (1 << (x + 1))) === FULL) lines++;
    if (lines > best) best = lines;
  }
  let tst3 = 0;
  for (let x = 0; x < W; x++) {
    const y = hs[x] + 1;
    if (y < 1 || y >= H - 3) continue;
    for (const s of [-1, 1]) {
      const nx = x + s;
      if (nx < 0 || nx >= W) continue;
      if (cell(b, x, y) || cell(b, x, y + 1) || cell(b, nx, y)) continue;
      if (!(cell(b, nx, y + 1) && cell(b, nx, y - 1))) continue;
      if (cell(b, x, y + 2) || cell(b, x - s, y + 1)) continue;
      let lines = 0;
      if ((b[y - 1] | (1 << x)) === FULL) lines++;
      if ((b[y] | (1 << x) | (1 << nx)) === FULL) lines++;
      if ((b[y + 1] | (1 << x)) === FULL) lines++;
      if (lines > tst) tst = lines;
      if (lines === 3) tst3 = 3;
    }
  }
  for (let c = 0; c < W; c++) {
    for (const s of [-1, 1]) {
      const n1 = c + s, n2 = c + 2 * s;
      if (n1 < 0 || n1 >= W || n2 < 0 || n2 >= W) continue;
      const ymax = Math.min(H - 4, hs[c] + 4);
      for (let y = 1; y < ymax; y++) {
        if (cell(b, c, y - 1) || cell(b, c, y) || cell(b, c, y + 1) || cell(b, n1, y)) continue;
        if (!(cell(b, n1, y + 1) && cell(b, n1, y - 1) && cell(b, c, y - 2))) continue;
        if (cell(b, c, y + 2) || cell(b, n1, y + 2) || cell(b, n2, y + 2) || cell(b, n1, y + 3)) continue;
        if (hs[n1] > y + 2 || hs[n2] > y + 2) continue;
        let lines = 0;
        if ((b[y - 1] | (1 << c)) === FULL) lines++;
        if ((b[y] | (1 << c) | (1 << n1)) === FULL) lines++;
        if ((b[y + 1] | (1 << c)) === FULL) lines++;
        if (lines === 3 && cell(b, c, y + 3)) tst3 = 3;
      }
    }
  }
  return [best, tst, tst3];
}

/** Transient value of a position (higher is better). */
export function evalHs(b: TBoard, hs: Int32Array, w: Float64Array, tAvail: number, incoming: number, grise: number,
  combo = 0): number {
  heights(b, hs);
  let maxh = 0;
  for (let x = 0; x < W; x++) if (hs[x] > maxh) maxh = hs[x];
  const effMaxh = maxh + grise;
  let ch = Math.max(hs[3], hs[4], hs[5], hs[6]);
  ch += grise;
  const ww = Math.trunc(w[W_WIDE_W]);
  const c0 = Math.trunc(w[W_WIDE_COL]);
  const centreWide = ww > 0 && w[W_WIDE_WELL] !== 0 && c0 <= 3 && c0 + ww >= 7;
  let v = 0;
  v += w[W_HEIGHT] * effMaxh;
  let eff: number;
  if (centreWide) {
    if (ch > TOP_HALF) v += w[W_TOP_HALF] * (ch - TOP_HALF);
    if (ch > TOP_QUARTER) v += w[W_TOP_QUARTER] * (ch - TOP_QUARTER);
    if (effMaxh > 20) v += w[W_TOP_QUARTER] * (effMaxh - 20);
    eff = ch + incoming;
  } else {
    if (effMaxh > TOP_HALF) v += w[W_TOP_HALF] * (effMaxh - TOP_HALF);
    if (effMaxh > TOP_QUARTER) v += w[W_TOP_QUARTER] * (effMaxh - TOP_QUARTER);
    eff = effMaxh + incoming;
  }
  if (ch > 11) v -= 60 * (ch - 11);
  if (ch > 15) v -= 220 * (ch - 15);
  if (eff > TOP_HALF) v += w[W_JEOPARDY] * (eff - TOP_HALF) * (eff - TOP_HALF);
  if (grise > 0) v -= 60 * grise;
  let well = 0;
  for (let x = 1; x < W; x++) if (hs[x] < hs[well]) well = x;
  let depth = 0;
  for (let y = hs[well]; y < Math.min(H, hs[well] + 20); y++) {
    if ((b[y] | (1 << well)) === FULL) depth++;
    else break;
  }
  const md = Math.trunc(w[W_MAX_WELL]);
  if (depth > md) depth = md;
  v += w[W_WELL_DEPTH] * depth;
  if (depth > 0) v += w[W_WELL_COL0 + well];
  let bump = 0, bsq = 0, prev = -1;
  for (let x = 0; x < W; x++) {
    if (x === well) continue;
    if (prev >= 0) {
      const d = Math.abs(hs[x] - hs[prev]);
      bump += d;
      bsq += d * d;
    }
    prev = x;
  }
  v += w[W_BUMP] * bump + w[W_BUMP_SQ] * bsq;
  let rt = 0;
  for (let y = 0; y < maxh; y++) {
    const row = b[y];
    let last = 1;
    for (let x = 0; x < W; x++) {
      const c = (row >> x) & 1;
      if (c !== last) rt++;
      last = c;
    }
    if (last !== 1) rt++;
  }
  v += w[W_ROW_TRANS] * rt;
  let cav = 0, ovh = 0, cov = 0, covsq = 0;
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < hs[x] - 1; y++) {
      if ((b[y] >> x) & 1) continue;
      const leftOpen = x > 0 && y >= hs[x - 1];
      const rightOpen = x < W - 1 && y >= hs[x + 1];
      if (leftOpen || rightOpen) ovh++;
      else cav++;
      let c = 0;
      for (let yy = y + 1; yy < Math.min(hs[x], y + 7); yy++) if ((b[yy] >> x) & 1) c++;
      cov += c;
      covsq += c * c;
    }
  }
  v += w[W_CAVITY] * cav + w[W_CAVITY_SQ] * cav * cav;
  v += w[W_OVERHANG] * ovh + w[W_OVERHANG_SQ] * ovh * ovh;
  v += w[W_COVERED] * cov + w[W_COVERED_SQ] * covsq;
  if (tAvail > 0) {
    const [tsd, tst, tst3] = tslots(b, hs);
    const ts = tst3 === 3 || tst === 3 ? 3 : tsd;
    if (tst > 0) v += w[W_TST_SHAPE] * tst;
    if (ts === 1) v += w[W_TSLOT1];
    else if (ts === 2) v += w[W_TSLOT2];
    else if (ts === 3) v += w[W_TSLOT3];
  }
  let wideRows = 0;
  if (ww > 0 && w[W_WIDE_WELL] !== 0) {
    let inside = 0;
    for (let k = 0; k < ww; k++) inside |= 1 << (c0 + k);
    const outside = FULL & ~inside;
    let floor = 0;
    while (floor < H && (b[floor] & outside) === outside && countBits(b[floor] & inside) >= ww - 1) floor++;
    for (let y = floor; y < H; y++) {
      if ((b[y] & outside) === outside) wideRows++;
      else break;
    }
    const target = w[W_WIDE_TARGET] > 0 ? Math.trunc(w[W_WIDE_TARGET]) : 16;
    v += w[W_WIDE_WELL] * Math.min(wideRows, target);
    if (w[W_WIDE_INSIDE] !== 0) {
      let cnt = 0;
      for (let y = floor; y < H; y++) {
        const r = b[y] & inside;
        if (r) cnt += countBits(r);
      }
      if (cnt > 3) v += w[W_WIDE_INSIDE] * (cnt - 3);
    }
  }
  if (combo > 0 && w[W_COMBO_KEEP] > 0) {
    if (ww > 0 && w[W_WIDE_WELL] !== 0) {
      const fuel = wideRows < 10 ? wideRows : 10;
      const cEff = combo < 10 ? combo : 10;
      v += w[W_COMBO_KEEP] * cEff * fuel * 0.25;
    } else {
      const fuel = maxh < 6 ? maxh : 6;
      const cEff = combo < 6 ? combo : 6;
      v += (w[W_COMBO_KEEP] * cEff * fuel) / 6.0;
    }
  }
  return v;
}

export function evaluateT(b: TBoard, w: Float64Array, tAvail: number, incoming: number): number {
  return evalHs(b, new Int32Array(W), w, tAvail, incoming, 0);
}

export function reward(w: Float64Array, lines: number, spin: number, piece: number, pc: boolean, comboGarbage: number,
  att: number, difficultB2b: boolean): number {
  let r = 0;
  if (lines > 0) {
    if (spin === TS_FULL) r += w[W_TSPIN1 + Math.min(lines, 3) - 1];
    else if (spin === TS_MINI) r += w[W_MINI1 + Math.min(lines, 2) - 1];
    else r += w[W_CLEAR1 + lines - 1];
    if (difficultB2b) r += w[W_B2B_CLEAR];
    if (pc) r += w[W_PC];
    r += w[W_COMBO] * comboGarbage;
    r += w[W_ATTACK] * att;
  }
  if (piece === T && (spin === TS_NONE || (lines === 0 && w[W_WASTED_STRICT] > 0))) r += w[W_WASTED_T];
  return r;
}

/** True if a placement is reached by turning at the spawn, shifting along the spawn row and hard dropping. */
export function directDrop(b: TBoard, piece: number, rot: number, x: number, y: number, spin: number, sx: number,
  sy: number): boolean {
  if (spin !== TS_NONE) return false;
  if (!fits(b, piece, rot, sx, sy)) return false;
  const step = x >= sx ? 1 : -1;
  let xx = sx;
  while (xx !== x) {
    xx += step;
    if (!fits(b, piece, rot, xx, sy)) return false;
  }
  return dropY(b, piece, rot, x, sy) === y;
}

// ---------------------------------------------------------------- beam search
export interface TBeamArgs {
  board: TBoard;
  pieces: number[];
  hold0: number;
  canHold: boolean;
  b2b0: number;
  combo0: number;
  incoming: number;
  params: Int32Array;
  w: Float64Array;
  width: number;
  depth: number;
  useHold: boolean;
  minis: boolean;
  noise: number;
  seed: number;
  fresh0: boolean;
  oppEff: number;
  pvtOn: number;
  gauge0: number;
  unreadyInc: number;
  etaPlies: number;
  oppPuyoH: number;
  oppPuyoPend: number;
  attMult: number;
}

export interface TBeamResult {
  /** first moves: [hold, x, y, rot, spin] */
  first: [number, number, number, number, number][];
  values: number[];
  plan: [number, number, number, number, number][];
  reached: number;
  best: number;
}

class TScratch {
  cb: Uint16Array; chold: Int32Array; cb2b: Int32Array; ccombo: Int32Array; cq: Int32Array; crem: Int32Array;
  cgrise: Int32Array; csent: Int32Array; cgauge: Int32Array; cunready: Int32Array; cacc: Float64Array;
  cfirst: Int32Array; cpath: Int32Array; newpath: Int32Array; cmask: Uint32Array;
  kb: Uint16Array; khold: Int32Array; kb2b: Int32Array; kcombo: Int32Array; kq: Int32Array; krem: Int32Array;
  kgrise: Int32Array; ksent: Int32Array; kgauge: Int32Array; kunready: Int32Array; kacc: Float64Array;
  kval: Float64Array; kfirst: Int32Array; kpar: Int32Array; kmove: Int32Array; kmask: Uint32Array | null = null;
  order: Int32Array; htable: Float64Array; hsize: number;
  constructor(public width: number) {
    const maxc = width * 2 * MAX_PLACEMENTS;
    this.cb = new Uint16Array(width * H); this.chold = new Int32Array(width); this.cb2b = new Int32Array(width);
    this.ccombo = new Int32Array(width); this.cq = new Int32Array(width); this.crem = new Int32Array(width);
    this.cgrise = new Int32Array(width); this.csent = new Int32Array(width); this.cgauge = new Int32Array(width);
    this.cunready = new Int32Array(width); this.cacc = new Float64Array(width); this.cfirst = new Int32Array(width);
    this.cpath = new Int32Array(width * 16 * 5); this.newpath = new Int32Array(width * 16 * 5);
    this.cmask = new Uint32Array(width * NWD);
    this.kb = new Uint16Array(maxc * H); this.khold = new Int32Array(maxc); this.kb2b = new Int32Array(maxc);
    this.kcombo = new Int32Array(maxc); this.kq = new Int32Array(maxc); this.krem = new Int32Array(maxc);
    this.kgrise = new Int32Array(maxc); this.ksent = new Int32Array(maxc); this.kgauge = new Int32Array(maxc);
    this.kunready = new Int32Array(maxc); this.kacc = new Float64Array(maxc); this.kval = new Float64Array(maxc);
    this.kfirst = new Int32Array(maxc); this.kpar = new Int32Array(maxc); this.kmove = new Int32Array(maxc * 5);
    this.order = new Int32Array(maxc);
    let hsize = 64;
    while (hsize < width * 4) hsize *= 2;
    this.hsize = hsize;
    this.htable = new Float64Array(hsize);
  }
  masks(): Uint32Array {
    if (!this.kmask) this.kmask = new Uint32Array(this.width * 2 * MAX_PLACEMENTS * NWD);
    return this.kmask;
  }
}

const tscratch = new Map<number, TScratch>();
function getScratch(width: number): TScratch {
  let s = tscratch.get(width);
  if (!s) {
    if (tscratch.size > 4) tscratch.clear();
    s = new TScratch(width);
    tscratch.set(width, s);
  }
  return s;
}

const mg = new MoveGen();
const GNUIS = GAUGE_NUISANCE;

function nodeHash(kb: Uint16Array, c: number, vals: number[]): number {
  let h1 = 0x811c9dc5 | 0, h2 = 0x2545f491 | 0;
  const o = c * H;
  for (let r = 0; r < H; r++) {
    const rv = kb[o + r];
    if (rv !== 0) {
      h1 = Math.imul(h1 ^ (rv + r * 65537), 0x01000193);
      h2 = Math.imul(h2 ^ (rv * 31 + r), 0x5bd1e995);
      h2 ^= h2 >>> 13;
    }
  }
  for (const v of vals) {
    h1 = Math.imul(h1 ^ (v + 2), 0x01000193);
    h2 = Math.imul(h2 ^ (v + 7), 0x5bd1e995);
    h2 ^= h2 >>> 13;
  }
  const hv = (h1 >>> 0) * 2097152 + ((h2 >>> 0) >>> 11);
  return hv === 0 ? 1 : hv;
}

/** Beam search over the known pieces (pieces[0] current, then the queue). See search_core.beam_search. */
export function tBeamSearch(a: TBeamArgs): TBeamResult {
  const { board, pieces, hold0, canHold, b2b0, combo0, incoming, params, w, width, depth, useHold, minis, noise } = a;
  const rng = new Rng(a.seed);
  const npieces = pieces.length;
  let effDepth = depth;
  if (hold0 < 0 && useHold && npieces >= 2 && effDepth >= npieces) effDepth = npieces - 1;
  const S = getScratch(width);
  const maxc = width * 2 * MAX_PLACEMENTS;
  let opOn = w[W_OPENER] !== 0 && N_TEMPLATES > 0;
  const opset = opOn ? Math.trunc(w[W_OPENER_SET]) : 0;
  const cmask = S.cmask;
  if (opOn) {
    if (!openerMask(board, opset, a.fresh0, cmask, 0)) opOn = false;
  }
  const kmask = opOn ? S.masks() : null;
  const pcx = new Int32Array(4), pcy = new Int32Array(4);
  const { cb, chold, cb2b, ccombo, cq, crem, cgrise, csent, cgauge, cunready, cacc, cfirst, kb, khold, kb2b, kcombo,
    kq, krem, kgrise, ksent, kgauge, kunready, kacc, kval, kfirst, kpar, kmove, htable, hsize } = S;
  let cpath = S.cpath, newpath = S.newpath;
  let nCur = 1;
  cb.set(board, 0);
  chold[0] = hold0;
  cb2b[0] = b2b0;
  ccombo[0] = combo0;
  cq[0] = 0;
  crem[0] = incoming > 0 ? incoming : 0;
  cgrise[0] = 0;
  csent[0] = 0;
  cgauge[0] = a.pvtOn && a.gauge0 > 0 ? a.gauge0 : 0;
  cunready[0] = a.pvtOn && a.unreadyInc > 0 ? a.unreadyInc : 0;
  cacc[0] = 0;
  cfirst[0] = -1;
  const aout = new Int32Array(6);
  const sp = new Int32Array(2), sp0 = new Int32Array(2);
  const tmp = new Uint16Array(H);
  const ehs = new Int32Array(W);
  const firstMoves: [number, number, number, number, number][] = [];
  const firstVal: number[] = [];
  const dval: number[] = [];
  let reached = 0;
  const { px, py, pr, ps } = mg;
  for (let d = 0; d < effDepth; d++) {
    let nk = 0;
    for (let i = 0; i < dval.length; i++) dval[i] = -1e18;
    for (let ni = 0; ni < nCur; ni++) {
      const q = cq[ni];
      if (q >= npieces) continue;
      const cur = pieces[q];
      const parent = cb.subarray(ni * H, ni * H + H);
      for (let opt = 0; opt < 2; opt++) {
        let pp: number, nh: number, nq: number, hflag: number;
        if (opt === 0) {
          pp = cur;
          nh = chold[ni];
          nq = q + 1;
          hflag = 0;
        } else {
          if (!useHold || (d === 0 && !canHold)) continue;
          if (chold[ni] < 0) {
            if (q + 1 >= npieces) continue;
            pp = pieces[q + 1];
            nq = q + 2;
          } else {
            pp = chold[ni];
            nq = q + 1;
          }
          nh = cur;
          hflag = 1;
          if (pp === cur) continue;
        }
        const n = mg.gen(parent, pp, minis);
        let timed = w[W_SOFTDROP] !== 0 || w[W_SOFTDROP_BASE] !== 0;
        if (timed && !spawnState(parent, pp, sp0)) timed = false;
        let tav = nh === 2 ? 1 : 0;
        for (let k = nq; k < Math.min(npieces, nq + 4); k++) if (pieces[k] === 2) tav = 1;
        for (let j = 0; j < n; j++) {
          if (nk >= maxc) break;
          tmp.set(parent);
          const lines = lockCount(tmp, pp, pr[j], px[j], py[j]);
          const pc = lines > 0 && isEmpty(tmp);
          attack(lines, ps[j], cb2b[ni], ccombo[ni], pc, params, aout);
          const att = aout[0];
          const nb2b = lines > 0 ? aout[2] : cb2b[ni];
          const ncombo = aout[3];
          const diffB2b = aout[5] === 1 && cb2b[ni] === 1;
          const cg = lines > 0 && ncombo > 0 ? params[4 + Math.min(ncombo, 31)] : 0;
          let rw = reward(w, lines, ps[j], pp, pc, cg, att, diffB2b);
          if (opOn) {
            const ko = nk * NWD, co = ni * NWD;
            for (let wd = 0; wd < NWD; wd++) kmask![ko + wd] = 0;
            let live = false;
            for (let wd = 0; wd < NWD; wd++) if (cmask[co + wd] !== 0) live = true;
            if (live) {
              for (let c = 0; c < 4; c++) {
                pcx[c] = px[j] + cdx(pp, pr[j], c);
                pcy[c] = py[j] + cdy(pp, pr[j], c);
              }
              let credit = false;
              for (let wd = 0; wd < NWD; wd++) {
                const m = cmask[co + wd];
                if (m === 0) continue;
                for (let bt = 0; bt < OPB; bt++) {
                  if (((m >>> bt) & 1) === 0) continue;
                  const t = wd * OPB + bt;
                  let inside = true;
                  for (let c = 0; c < 4; c++) {
                    if (pcy[c] >= OPH || ((OP_ALLOW[t * OPH + pcy[c]] >> pcx[c]) & 1) === 0) {
                      inside = false;
                      break;
                    }
                  }
                  if (!inside) continue;
                  if (lines === 0) kmask![ko + wd] |= 1 << bt;
                  if (!credit) {
                    let full = true;
                    for (let y = 0; y < OPH; y++) {
                      const rq = OP_REQ[t * OPH + y];
                      if (rq === 0) continue;
                      let row = parent[y];
                      for (let c = 0; c < 4; c++) if (pcy[c] === y) row |= 1 << pcx[c];
                      if ((row & rq) !== rq) {
                        full = false;
                        break;
                      }
                    }
                    if (full) credit = true;
                  }
                }
              }
              if (credit) rw += w[W_OPENER];
              if (lines > 0) openerMask(tmp, opset, false, kmask!, ko);
            }
          }
          if (timed && !directDrop(parent, pp, pr[j], px[j], py[j], ps[j], sp0[0], sp0[1]))
            rw += w[W_SOFTDROP_BASE] + w[W_SOFTDROP] * Math.max(0, sp0[1] - py[j]);
          let dead = false;
          let nrem = crem[ni];
          let nunready = cunready[ni];
          let ngrise = cgrise[ni];
          let ngauge = cgauge[ni];
          if (a.pvtOn && nunready > 0 && d >= a.etaPlies) {
            nrem += nunready;
            nunready = 0;
          }
          let netAtt = lines > 0 ? att : 0;
          let usedCancel = 0;
          if (nrem > 0) {
            const cancel = netAtt >= nrem ? nrem : netAtt;
            if (cancel > 0) {
              rw += w[W_GARBAGE_CANCEL] * cancel;
              usedCancel += cancel;
            }
            netAtt -= cancel;
            const g = nrem - cancel;
            if (g > 0) {
              if (opOn) for (let wd = 0; wd < NWD; wd++) kmask![nk * NWD + wd] = 0;
              const rise = g < 7 ? g : 7;
              ngrise += rise;
              nrem = g - rise;
            } else nrem = 0;
          }
          if (a.pvtOn && nunready > 0 && netAtt > 0) {
            const cu = nunready >= netAtt ? netAtt : nunready;
            rw += w[W_GARBAGE_CANCEL] * cu;
            usedCancel += cu;
            nunready -= cu;
            netAtt -= cu;
          }
          if (a.pvtOn) {
            if (lines > 0) {
              const gAdd = aout[1] - usedCancel;
              if (gAdd > 0) {
                let ng2 = ngauge + gAdd;
                if (ng2 > GAUGE_MAX) ng2 = GAUGE_MAX;
                const dnuis = (GNUIS[ng2] - GNUIS[ngauge]) * a.attMult;
                rw += 26.0 * dnuis;
                ngauge = ng2;
              }
            } else {
              if (ngauge > 0) {
                const nuis = GNUIS[ngauge] * a.attMult;
                if (a.oppPuyoH >= 8 && a.oppPuyoPend + nuis >= 6 * Math.max(1, 12 - a.oppPuyoH)) {
                  if (d === 0) rw += 450;
                  else if (d === 1) rw += 200;
                }
              }
              ngauge = 0;
            }
          }
          const nsent = csent[ni] + netAtt;
          if (a.oppEff >= 15 && netAtt > 0) {
            let press = (a.oppEff - 14) * 20.0;
            if (press > 100) press = 100;
            if (d === 0) {
              rw += press * netAtt;
              if (a.oppEff + nsent >= 20 && a.oppEff + csent[ni] < 20) rw += 2000;
            } else if (d === 1) {
              rw += 0.6 * press * netAtt;
              if (a.oppEff + nsent >= 20 && a.oppEff + csent[ni] < 20) rw += 900;
            }
          }
          if (lines === 0) {
            let low = H;
            for (let c = 0; c < 4; c++) {
              const cy = py[j] + cdy(pp, pr[j], c);
              if (cy < low) low = cy;
            }
            if (low + cgrise[ni] >= VIS) dead = true;
          }
          if (!dead && nq < npieces) {
            if (ngrise === 0) {
              if (!spawnState(tmp, pieces[nq], sp)) dead = true;
            } else {
              const syEff = 20 - ngrise;
              if (syEff < 0 || !fits(tmp, pieces[nq], 0, 4, syEff)) dead = true;
            }
          }
          const acc = cacc[ni] + rw;
          let val = acc + evalHs(tmp, ehs, w, tav, nrem + nunready, ngrise, ncombo) + w[W_B2B] * nb2b;
          if (noise > 0) val += rng.normal() * noise;
          if (dead) val += w[W_DEATH];
          kb.set(tmp, nk * H);
          khold[nk] = nh;
          kb2b[nk] = nb2b;
          kcombo[nk] = ncombo;
          kq[nk] = nq;
          krem[nk] = nrem;
          kgrise[nk] = ngrise;
          ksent[nk] = nsent;
          kgauge[nk] = ngauge;
          kunready[nk] = nunready;
          kacc[nk] = acc + (dead ? w[W_DEATH] : 0);
          kval[nk] = val;
          kpar[nk] = ni;
          kmove[nk * 5] = hflag;
          kmove[nk * 5 + 1] = px[j];
          kmove[nk * 5 + 2] = py[j];
          kmove[nk * 5 + 3] = pr[j];
          kmove[nk * 5 + 4] = ps[j];
          if (d === 0) {
            if (firstMoves.length < 2 * MAX_PLACEMENTS) {
              firstMoves.push([hflag, px[j], py[j], pr[j], ps[j]]);
              firstVal.push(-1e18);
              dval.push(-1e18);
              kfirst[nk] = firstMoves.length - 1;
            } else kfirst[nk] = firstMoves.length - 1;
          } else kfirst[nk] = cfirst[ni];
          const fi = kfirst[nk];
          if (val > dval[fi]) dval[fi] = val;
          nk++;
        }
      }
    }
    if (nk === 0) break;
    reached = d + 1;
    for (let i = 0; i < firstMoves.length; i++) {
      if (dval[i] > -1e17) firstVal[i] = dval[i];
      else if (firstVal[i] > -1e17) firstVal[i] = firstVal[i] - 1e9;
    }
    const ord = S.order.subarray(0, nk);
    for (let k = 0; k < nk; k++) ord[k] = k;
    ord.sort((x, y) => kval[y] - kval[x]);
    htable.fill(0);
    let nNew = 0;
    for (let oi = 0; oi < nk; oi++) {
      if (nNew >= width) break;
      const c = ord[oi];
      const vals = a.pvtOn ? [khold[c], kb2b[c], kcombo[c], kq[c], krem[c], kgrise[c], kgauge[c], kunready[c]]
        : [khold[c], kb2b[c], kcombo[c], kq[c], krem[c], kgrise[c]];
      const hv = nodeHash(kb, c, vals);
      let slot = hv % hsize;
      let dup = false;
      while (htable[slot] !== 0) {
        if (htable[slot] === hv) {
          dup = true;
          break;
        }
        slot = (slot + 1) & (hsize - 1);
      }
      if (dup) continue;
      htable[slot] = hv;
      const par = kpar[c];
      for (let dd = 0; dd < Math.min(d, 15); dd++)
        for (let e = 0; e < 5; e++) newpath[(nNew * 16 + dd) * 5 + e] = cpath[(par * 16 + dd) * 5 + e];
      if (d < 16) for (let e = 0; e < 5; e++) newpath[(nNew * 16 + d) * 5 + e] = kmove[c * 5 + e];
      cb.set(kb.subarray(c * H, c * H + H), nNew * H);
      chold[nNew] = khold[c];
      cb2b[nNew] = kb2b[c];
      ccombo[nNew] = kcombo[c];
      cq[nNew] = kq[c];
      crem[nNew] = krem[c];
      cgrise[nNew] = kgrise[c];
      csent[nNew] = ksent[c];
      cgauge[nNew] = kgauge[c];
      cunready[nNew] = kunready[c];
      cacc[nNew] = kacc[c];
      cfirst[nNew] = kfirst[c];
      if (opOn) for (let wd = 0; wd < NWD; wd++) cmask[nNew * NWD + wd] = kmask![c * NWD + wd];
      nNew++;
    }
    const t = cpath;
    cpath = newpath;
    newpath = t;
    nCur = nNew;
  }
  S.cpath = cpath;
  S.newpath = newpath;
  if (!firstMoves.length) return { first: [], values: [], plan: [], reached: 0, best: -1 };
  let best = 0;
  for (let i = 0; i < firstMoves.length; i++) if (firstVal[i] > firstVal[best]) best = i;
  const plan: [number, number, number, number, number][] = [];
  for (let t = 0; t < nCur; t++) {
    if (cfirst[t] === best) {
      for (let dd = 0; dd < Math.min(reached, 16); dd++) {
        const o = (t * 16 + dd) * 5;
        plan.push([cpath[o], cpath[o + 1], cpath[o + 2], cpath[o + 3], cpath[o + 4]]);
      }
      break;
    }
  }
  return { first: firstMoves, values: firstVal, plan, reached, best };
}
