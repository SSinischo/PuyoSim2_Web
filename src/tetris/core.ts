/** Rules kernel of the falling-block game: collision, SRS rotation, T-spin detection, locking and line
 * clears, attack, garbage and move generation (port of chainbot/tetris/core.py). */
import {
  W, H, FULL, CELLS, KICKS, I, O, T, SPAWN_X, SPAWN_Y, TS_NONE, TS_MINI, TS_FULL, CLEAR_ATTACK, TSPIN_ATTACK,
  MINI_ATTACK, GAUGE_CLEAR, GAUGE_TSPIN, GAUGE_MINI, COMBO_GAUGE, SCORE_CLEAR, SCORE_TSPIN, SCORE_MINI, SCORE_PC,
  TetrisRules, defaultTetrisRules, comboTable, cdx, cdy,
} from "./rules";

export type TBoard = Uint16Array;
export const MAX_PLACEMENTS = 256;
export const XOFF = 2;
export const NX = W + 4;
export const NY = H + 4;
export const NSTATE = NX * NY * 4 * 3;

export const P_B2B = 0, P_PC = 1, P_PC_COMBO = 2, P_MINIS = 3, P_COMBO = 4;
export const P_LEN = P_COMBO + 32;

export const newTBoard = (): TBoard => new Uint16Array(H);

export function attackParams(rules?: TetrisRules): Int32Array {
  const r = rules || defaultTetrisRules();
  const p = new Int32Array(P_LEN);
  p[P_B2B] = r.b2b_bonus;
  p[P_PC] = r.pc_attack;
  p[P_PC_COMBO] = r.pc_combo ? 1 : 0;
  p[P_MINIS] = r.tspin_minis ? 1 : 0;
  const tab = comboTable(r);
  for (let k = 0; k < 32; k++) p[P_COMBO + k] = tab[Math.min(k, tab.length - 1)];
  return p;
}

export function fits(b: TBoard, piece: number, rot: number, x: number, y: number): boolean {
  const base = (piece * 4 + rot) * 8;
  for (let k = 0; k < 4; k++) {
    const cx = x + CELLS[base + k * 2];
    const cy = y + CELLS[base + k * 2 + 1];
    if (cx < 0 || cx >= W || cy < 0) return false;
    if (cy < H && (b[cy] >> cx) & 1) return false;
  }
  return true;
}

/** Walls and floor count as filled (for T-spin corners). */
export function filled(b: TBoard, x: number, y: number): boolean {
  if (x < 0 || x >= W || y < 0) return true;
  if (y >= H) return false;
  return ((b[y] >> x) & 1) === 1;
}

export function dropY(b: TBoard, piece: number, rot: number, x: number, y: number): number {
  while (fits(b, piece, rot, x, y - 1)) y--;
  return y;
}

/** Rotate cw (d=0) or ccw (d=1) with SRS kicks. out = [x, y, rot, kick index]; false if every test fails. */
export function rotate(b: TBoard, piece: number, rot: number, x: number, y: number, d: number, out: Int32Array): boolean {
  const nr = d === 0 ? (rot + 1) % 4 : (rot + 3) % 4;
  if (piece === O) {
    out[0] = x;
    out[1] = y;
    out[2] = nr;
    out[3] = 0;
    return true;
  }
  const kind = piece === I ? 1 : 0;
  for (let t = 0; t < 5; t++) {
    const k = (((kind * 4 + rot) * 2 + d) * 5 + t) * 2;
    const nx = x + KICKS[k];
    const ny = y + KICKS[k + 1];
    if (fits(b, piece, nr, nx, ny)) {
      out[0] = nx;
      out[1] = ny;
      out[2] = nr;
      out[3] = t;
      return true;
    }
  }
  return false;
}

/** T-spin rule of Puyo Puyo Tetris (Guideline 3-corner rule). */
export function tspinKind(b: TBoard, piece: number, rot: number, x: number, y: number, rotated: boolean, kick: number,
  minis: boolean): number {
  if (piece !== T || !rotated) return TS_NONE;
  const a = filled(b, x - 1, y + 1);
  const bb = filled(b, x + 1, y + 1);
  const c = filled(b, x + 1, y - 1);
  const dd = filled(b, x - 1, y - 1);
  const n = +a + +bb + +c + +dd;
  if (n < 3) return TS_NONE;
  let front: boolean;
  if (rot === 0) front = a && bb;
  else if (rot === 1) front = bb && c;
  else if (rot === 2) front = c && dd;
  else front = dd && a;
  if (front || kick === 4) return TS_FULL;
  return minis ? TS_MINI : TS_NONE;
}

/** Place a piece and clear full rows. Returns the cleared rows (row indices before clearing, ascending). */
export function lock(b: TBoard, piece: number, rot: number, x: number, y: number): number[] {
  const base = (piece * 4 + rot) * 8;
  for (let k = 0; k < 4; k++) {
    const cx = x + CELLS[base + k * 2];
    const cy = y + CELLS[base + k * 2 + 1];
    if (cy >= 0 && cy < H) b[cy] |= 1 << cx;
  }
  const rows: number[] = [];
  let w = 0;
  for (let r = 0; r < H; r++) {
    if (b[r] === FULL) rows.push(r);
    else b[w++] = b[r];
  }
  for (let r = w; r < H; r++) b[r] = 0;
  return rows;
}

/** lock() that only counts the cleared rows (no array), for the search. */
export function lockCount(b: TBoard, piece: number, rot: number, x: number, y: number): number {
  const base = (piece * 4 + rot) * 8;
  for (let k = 0; k < 4; k++) {
    const cx = x + CELLS[base + k * 2];
    const cy = y + CELLS[base + k * 2 + 1];
    if (cy >= 0 && cy < H) b[cy] |= 1 << cx;
  }
  let n = 0;
  let w = 0;
  for (let r = 0; r < H; r++) {
    if (b[r] === FULL) n++;
    else b[w++] = b[r];
  }
  for (let r = w; r < H; r++) b[r] = 0;
  return n;
}

export function countBits(m: number): number {
  let n = 0;
  while (m) {
    m &= m - 1;
    n++;
  }
  return n;
}

export function isEmpty(b: TBoard): boolean {
  for (let r = 0; r < H; r++) if (b[r] !== 0) return false;
  return true;
}

/** Attack of one lock. combo = consecutive clearing pieces before this one (-1: none).
 * out = [lines vs Tetris, gauge vs Puyo, b2b after, combo after, score, difficult]. */
export function attack(lines: number, spin: number, b2b: number, combo: number, pc: boolean, params: Int32Array,
  out: Int32Array) {
  if (lines === 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = b2b;
    out[3] = -1;
    let sc = 0;
    if (spin === TS_FULL) sc = SCORE_TSPIN[0];
    else if (spin === TS_MINI) sc = SCORE_MINI[0];
    out[4] = sc;
    out[5] = 0;
    return;
  }
  const ncombo = combo >= 0 ? combo + 1 : 0;
  const difficult = lines === 4 || spin !== TS_NONE;
  let a: number, g: number, sc: number;
  if (spin === TS_FULL) {
    a = TSPIN_ATTACK[Math.min(lines, 3)];
    g = GAUGE_TSPIN[Math.min(lines, 3)];
    sc = SCORE_TSPIN[Math.min(lines, 3)];
  } else if (spin === TS_MINI) {
    a = MINI_ATTACK[Math.min(lines, 2)];
    g = GAUGE_MINI[Math.min(lines, 2)];
    sc = SCORE_MINI[Math.min(lines, 2)];
  } else {
    a = CLEAR_ATTACK[lines];
    g = GAUGE_CLEAR[lines];
    sc = SCORE_CLEAR[lines];
  }
  if (difficult && b2b) {
    a += params[P_B2B];
    g += params[P_B2B];
    sc = Math.floor((sc * 3) / 2);
  }
  const cb = params[P_COMBO + Math.min(ncombo, 31)];
  const gcb = COMBO_GAUGE[Math.min(ncombo, COMBO_GAUGE.length - 1)];
  if (pc) {
    a = params[P_PC] + (params[P_PC_COMBO] ? cb : 0);
    g = 6 + gcb;
    sc += SCORE_PC[lines];
  } else {
    a += cb;
    g += gcb;
  }
  sc += 50 * ncombo;
  out[0] = a;
  out[1] = g;
  out[2] = difficult ? 1 : 0;
  out[3] = ncombo;
  out[4] = sc;
  out[5] = difficult ? 1 : 0;
}

/** Push the stack up n rows and fill the bottom with garbage rows (hole at `hole`).
 * Returns true if filled cells were pushed out of the top. */
export function addGarbage(b: TBoard, n: number, hole: number): boolean {
  let over = false;
  for (let r = H - n; r < H; r++) if (r >= 0 && b[r] !== 0) over = true;
  for (let r = H - 1; r >= n; r--) b[r] = b[r - n];
  const row = FULL & ~(1 << hole);
  for (let r = 0; r < Math.min(n, H); r++) b[r] = row;
  return over;
}

export function heights(b: TBoard, hs: Int32Array) {
  hs.fill(0);
  for (let r = H - 1; r >= 0; r--) {
    const row = b[r];
    if (row === 0) continue;
    for (let x = 0; x < W; x++) if (hs[x] === 0 && (row >> x) & 1) hs[x] = r + 1;
  }
}

/** Where a new piece appears; out = [x, y]; false when the spawn is blocked (block out). */
export function spawnState(b: TBoard, piece: number, out: Int32Array): boolean {
  const x = SPAWN_X;
  let y = SPAWN_Y;
  if (!fits(b, piece, 0, x, y)) return false;
  if (fits(b, piece, 0, x, y - 1)) y--;
  out[0] = x;
  out[1] = y;
  return true;
}

const sidx = (x: number, y: number, rot: number, flag: number) => ((flag * 4 + rot) * NY + y) * NX + (x + XOFF);

/** Scratch buffers for movegen (one set per worker). */
export class MoveGen {
  px = new Int32Array(MAX_PLACEMENTS);
  py = new Int32Array(MAX_PLACEMENTS);
  pr = new Int32Array(MAX_PLACEMENTS);
  ps = new Int32Array(MAX_PLACEMENTS);
  pk = new Float64Array(MAX_PLACEMENTS);
  qx = new Int16Array(NSTATE);
  qy = new Int16Array(NSTATE);
  qr = new Int16Array(NSTATE);
  qf = new Int16Array(NSTATE);
  seen = new Int8Array(NSTATE);
  rb = new Int32Array(4);

  /** Every placement reachable from the spawn with left/right, rotations and soft drop. Returns the count
   * (0 = blocked spawn); results in px/py/pr/ps. Placements covering the same cells with the same spin are
   * reported once. */
  gen(b: TBoard, piece: number, minis: boolean): number {
    const { px, py, pr, ps, pk, qx, qy, qr, qf, seen, rb } = this;
    const sx = SPAWN_X;
    let sy = SPAWN_Y;
    if (!fits(b, piece, 0, sx, sy)) return 0;
    if (fits(b, piece, 0, sx, sy - 1)) sy--;
    let head = 0;
    let tail = 0;
    qx[tail] = sx;
    qy[tail] = sy;
    qr[tail] = 0;
    qf[tail] = 0;
    tail++;
    seen[sidx(sx, sy, 0, 0)] = 1;
    let n = 0;
    const isT = piece === T;
    const isO = piece === O;
    while (head < tail) {
      const x = qx[head];
      const y = qy[head];
      const r = qr[head];
      const f = qf[head];
      head++;
      if (!fits(b, piece, r, x, y - 1)) {
        let spin = TS_NONE;
        if (isT && f > 0) spin = tspinKind(b, piece, r, x, y, true, f === 2 ? 4 : 0, minis);
        let c0 = (y + cdy(piece, r, 0)) * W + x + cdx(piece, r, 0);
        let c1 = (y + cdy(piece, r, 1)) * W + x + cdx(piece, r, 1);
        let c2 = (y + cdy(piece, r, 2)) * W + x + cdx(piece, r, 2);
        let c3 = (y + cdy(piece, r, 3)) * W + x + cdx(piece, r, 3);
        let t: number;
        if (c0 > c1) { t = c0; c0 = c1; c1 = t; }
        if (c2 > c3) { t = c2; c2 = c3; c3 = t; }
        if (c0 > c2) { t = c0; c0 = c2; c2 = t; }
        if (c1 > c3) { t = c1; c1 = c3; c3 = t; }
        if (c1 > c2) { t = c1; c1 = c2; c2 = t; }
        const key = (((c0 * 1024 + c1) * 1024 + c2) * 1024 + c3) * 4 + spin;
        let dup = false;
        for (let j = 0; j < n; j++) {
          if (pk[j] === key) {
            dup = true;
            break;
          }
        }
        if (!dup && n < MAX_PLACEMENTS) {
          px[n] = x;
          py[n] = y;
          pr[n] = r;
          ps[n] = spin;
          pk[n] = key;
          n++;
        }
      }
      for (let a = 0; a < 5; a++) {
        let nf = 0;
        let nx: number, ny: number, nr: number;
        if (a === 0 || a === 1) {
          nx = a === 0 ? x - 1 : x + 1;
          ny = y;
          nr = r;
          if (!fits(b, piece, r, nx, ny)) continue;
        } else if (a === 2 || a === 3) {
          if (isO) continue;
          if (!rotate(b, piece, r, x, y, a - 2, rb)) continue;
          nx = rb[0];
          ny = rb[1];
          nr = rb[2];
          if (isT) nf = rb[3] === 4 ? 2 : 1;
        } else {
          ny = dropY(b, piece, r, x, y);
          if (ny === y) continue;
          nx = x;
          nr = r;
        }
        if (ny >= NY - 1) continue;
        const si = sidx(nx, ny, nr, nf);
        if (seen[si]) continue;
        seen[si] = 1;
        qx[tail] = nx;
        qy[tail] = ny;
        qr[tail] = nr;
        qf[tail] = nf;
        tail++;
      }
    }
    for (let k = 0; k < tail; k++) seen[sidx(qx[k], qy[k], qr[k], qf[k])] = 0;
    return n;
  }

  /** [[x, y, rot, spin]] for every placement of a piece. */
  run(board: TBoard, piece: number, minis = true): [number, number, number, number][] {
    const n = this.gen(board, piece, minis);
    const out: [number, number, number, number][] = [];
    for (let i = 0; i < n; i++) out.push([this.px[i], this.py[i], this.pr[i], this.ps[i]]);
    return out;
  }
}

export function pieceCells(piece: number, rot: number, x: number, y: number): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; k < 4; k++) out.push([x + cdx(piece, rot, k), y + cdy(piece, rot, k)]);
  return out;
}

/** Apply cleared rows (from lock) to a colour board (Int8Array W*H, index x*H+y). */
export function clearColors(colors: Int8Array, rows: number[]) {
  if (!rows.length) return;
  const set = new Set(rows);
  for (let x = 0; x < W; x++) {
    let w = 0;
    for (let y = 0; y < H; y++) {
      if (set.has(y)) continue;
      colors[x * H + w] = colors[x * H + y];
      w++;
    }
    for (let y = w; y < H; y++) colors[x * H + y] = 0;
  }
}

export function tboardToHex(b: TBoard): string {
  let s = "";
  for (let r = 0; r < H; r++) {
    const v = b[r];
    s += (v & 0xff).toString(16).padStart(2, "0") + ((v >> 8) & 0xff).toString(16).padStart(2, "0");
  }
  return s;
}

export function tboardFromHex(s: string): TBoard {
  const b = newTBoard();
  for (let r = 0; r < H && r * 4 + 4 <= s.length; r++) {
    const lo = parseInt(s.slice(r * 4, r * 4 + 2), 16);
    const hi = parseInt(s.slice(r * 4 + 2, r * 4 + 4), 16);
    b[r] = lo | (hi << 8);
  }
  return b;
}
