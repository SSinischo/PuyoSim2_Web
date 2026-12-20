/** Variable-dimension Puyo rules kernel and solo match engine (supports Classic 6x12, Tiny Puyo 10x18,
 * and arbitrary custom widths 4..12 and visible heights 6..20). Mirrors puyo/core.ts and puyo/engine.ts
 * so chain scoring, garbage rules, wall/floor kicks and phase timings stay exact at every board size. */
import {
  GARBAGE, CHAIN_POWER, COLOR_BONUS, GROUP_BONUS, Rules, Timing, defaultRules, defaultTiming, makeSequence,
  settleFrames, dropFrames, garbageFrames, targetAt, SPLIT_DELAY, freeFallCells, garbageFallCells,
} from "../puyo/rules";
import { PH_SPAWN, PH_FALL, PH_SETTLE, PH_POP, PH_DROP, PH_GARBAGE, PH_DEAD, FAR, Inputs } from "../puyo/phases";
import { DX, DY, GameEvent } from "../puyo/engine";
import { Rng, randomSeed } from "../util/rng";
import type { Group, Link, ChainResult } from "./chain";

export const MIN_COLS = 4, MAX_COLS = 12;
export const MIN_ROWS = 6, MAX_ROWS = 20;

export interface BoardPreset {
  id: string;
  label: string;
  cols: number;
  rows: number;
}

export const BOARD_PRESETS: BoardPreset[] = [
  { id: "classic", label: "Classic (6×12)", cols: 6, rows: 12 },
  { id: "tiny", label: "Tiny Puyo (10×18)", cols: 10, rows: 18 },
  { id: "wide", label: "Wide (8×14)", cols: 8, rows: 14 },
  { id: "pocket", label: "Pocket (5×10)", cols: 5, rows: 10 },
];

export const spawnCol = (cols: number) => Math.floor((cols - 1) / 2);

export function clampBoardSize(cols: number, rows: number): [number, number] {
  return [
    Math.max(MIN_COLS, Math.min(MAX_COLS, Math.round(cols))),
    Math.max(MIN_ROWS, Math.min(MAX_ROWS, Math.round(rows))),
  ];
}

// ----------------------------------------------------------------------------- kernel
export function newBoardDims(cols: number, h: number): Int8Array {
  return new Int8Array(cols * h);
}

export function getHeightsDims(b: Int8Array, cols: number, h: number, hs: Int32Array) {
  for (let x = 0; x < cols; x++) {
    const base = x * h;
    let y = h - 1;
    while (y >= 0 && b[base + y] === 0) y--;
    hs[x] = y + 1;
  }
}

export function dropBlobDims(b: Int8Array, hs: Int32Array, h: number, x: number, col: number): number {
  const y = hs[x];
  if (y < h) {
    b[x * h + y] = col;
    hs[x] = y + 1;
    return y;
  }
  return -1;
}

export function gravityDims(b: Int8Array, cols: number, h: number, fall: Int8Array): number {
  fall.fill(0);
  let mx = 0;
  for (let x = 0; x < cols; x++) {
    const base = x * h;
    let w = 0;
    for (let y = 0; y < h; y++) {
      const c = b[base + y];
      if (c !== 0) {
        if (w !== y) {
          b[base + w] = c;
          b[base + y] = 0;
          const d = y - w;
          fall[base + w] = d;
          if (d > mx) mx = d;
        }
        w++;
      }
    }
  }
  return mx;
}

export function findPopsDims(b: Int8Array, cols: number, vis: number, h: number, mark: Int8Array, chain: number): [number, number, number] {
  mark.fill(0);
  const seen = new Uint8Array(cols * h);
  const stack = new Int32Array(cols * h);
  const grp = new Int32Array(cols * h);
  let popped = 0;
  let cmask = 0;
  let gb = 0;

  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < vis; y++) {
      const i = x * h + y;
      const c = b[i];
      if (c < 1 || c > 5 || seen[i]) continue;
      let sp = 0, gn = 0;
      stack[sp++] = i;
      seen[i] = 1;
      while (sp > 0) {
        const k = stack[--sp];
        grp[gn++] = k;
        const kx = (k / h) | 0, ky = k - kx * h;
        if (kx > 0) {
          const j = k - h;
          if (!seen[j] && b[j] === c) { seen[j] = 1; stack[sp++] = j; }
        }
        if (kx + 1 < cols) {
          const j = k + h;
          if (!seen[j] && b[j] === c) { seen[j] = 1; stack[sp++] = j; }
        }
        if (ky > 0) {
          const j = k - 1;
          if (!seen[j] && b[j] === c) { seen[j] = 1; stack[sp++] = j; }
        }
        if (ky + 1 < vis) {
          const j = k + 1;
          if (!seen[j] && b[j] === c) { seen[j] = 1; stack[sp++] = j; }
        }
      }
      if (gn >= 4) {
        for (let t = 0; t < gn; t++) mark[grp[t]] = 1;
        popped += gn;
        cmask |= 1 << c;
        gb += GROUP_BONUS[Math.min(gn, 11)];
      }
    }
  }
  if (popped === 0) return [0, 0, 0];

  let garb = 0;
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < vis; y++) {
      const i = x * h + y;
      if (mark[i] !== 1) continue;
      if (x > 0 && b[i - h] === GARBAGE && mark[i - h] === 0) { mark[i - h] = 2; garb++; }
      if (x + 1 < cols && b[i + h] === GARBAGE && mark[i + h] === 0) { mark[i + h] = 2; garb++; }
      if (y > 0 && b[i - 1] === GARBAGE && mark[i - 1] === 0) { mark[i - 1] = 2; garb++; }
      if (y + 1 < vis && b[i + 1] === GARBAGE && mark[i + 1] === 0) { mark[i + 1] = 2; garb++; }
    }
  }
  let colors = 0;
  for (let c = 1; c <= 5; c++) if (cmask & (1 << c)) colors++;
  const cp = CHAIN_POWER[Math.min(Math.max(0, chain - 1), CHAIN_POWER.length - 1)];
  const cb = COLOR_BONUS[colors];
  const bonus = Math.max(1, Math.min(999, cp + cb + gb));
  return [10 * popped * bonus, popped, garb];
}

export function removeMarkedDims(b: Int8Array, mark: Int8Array) {
  for (let i = 0; i < b.length; i++) if (mark[i] !== 0) b[i] = 0;
}

export function dropGarbageDims(b: Int8Array, hs: Int32Array, cols: number, h: number, n: number, perm: Int8Array, fall: Int8Array) {
  fall.fill(0);
  if (n <= 0) return;
  const full = Math.floor(n / cols);
  const rem = n % cols;
  for (let r = 0; r < full; r++) {
    for (let x = 0; x < cols; x++) {
      const y = dropBlobDims(b, hs, h, x, GARBAGE);
      if (y >= 0) fall[x * h + y] = Math.max(1, h - y);
    }
  }
  for (let i = 0; i < rem; i++) {
    const x = perm[i % cols];
    const y = dropBlobDims(b, hs, h, x, GARBAGE);
    if (y >= 0) fall[x * h + y] = Math.max(1, h - y);
  }
}

export function boardToStringDims(b: Int8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String(b[i]);
  return s;
}

export function boardFromStringDims(s: string, cols: number, h: number): Int8Array {
  const b = new Int8Array(cols * h);
  for (let i = 0; i < Math.min(s.length, b.length); i++) b[i] = s.charCodeAt(i) - 48;
  return b;
}

// ----------------------------------------------------------------------------- chain analysis & previews
export function analyzeChainDims(input: Int8Array, cols: number, vis: number, target = 70, leftoverBefore = 0, acBonus = 0): ChainResult {
  const h = vis + 1;
  const b = input.slice();
  const fall = new Int8Array(cols * h);
  gravityDims(b, cols, h, fall);
  const links: Link[] = [];
  const seen = new Uint8Array(cols * h);
  const stack: number[] = [];
  let total = 0;
  const tp = Math.max(1, target);
  for (let n = 1; n <= 80; n++) {
    seen.fill(0);
    const groups: Group[] = [];
    const cells: number[] = [];
    let cmask = 0;
    for (let x = 0; x < cols; x++) {
      for (let y = 0; y < vis; y++) {
        const i = x * h + y;
        const c = b[i];
        if (c < 1 || c > 5 || seen[i]) continue;
        const grp: number[] = [];
        stack.length = 0;
        stack.push(i);
        seen[i] = 1;
        while (stack.length) {
          const k = stack.pop()!;
          grp.push(k);
          const kx = (k / h) | 0, ky = k - kx * h;
          const nb = [kx > 0 ? k - h : -1, kx + 1 < cols ? k + h : -1, ky > 0 ? k - 1 : -1, ky + 1 < vis ? k + 1 : -1];
          for (const j of nb) {
            if (j >= 0 && !seen[j] && b[j] === c) {
              seen[j] = 1;
              stack.push(j);
            }
          }
        }
        if (grp.length >= 4) {
          groups.push({ color: c, size: grp.length });
          cells.push(...grp);
          cmask |= 1 << c;
        }
      }
    }
    if (!groups.length) break;
    const popped = cells.length;
    const garb = new Set<number>();
    for (const k of cells) {
      const kx = (k / h) | 0, ky = k - kx * h;
      if (kx > 0 && b[k - h] === GARBAGE) garb.add(k - h);
      if (kx + 1 < cols && b[k + h] === GARBAGE) garb.add(k + h);
      if (ky > 0 && b[k - 1] === GARBAGE) garb.add(k - 1);
      if (ky + 1 < vis && b[k + 1] === GARBAGE) garb.add(k + 1);
    }
    let colors = 0;
    for (let c = 1; c <= 5; c++) if (cmask & (1 << c)) colors++;
    const cp = CHAIN_POWER[Math.min(n - 1, CHAIN_POWER.length - 1)];
    const cb = COLOR_BONUS[colors];
    let gb = 0;
    for (const g of groups) gb += GROUP_BONUS[Math.min(g.size, 11)];
    const bonus = Math.max(1, Math.min(999, cp + cb + gb));
    const score = 10 * popped * bonus;
    total += score;
    const garbage = Math.floor((total + leftoverBefore + acBonus) / tp);
    for (const k of cells) b[k] = 0;
    for (const k of garb) b[k] = 0;
    links.push({
      n, groups, popped, garbageCleared: garb.size, colors, cp, cb, gb, bonus, score, total, garbage,
      cells: [...cells, ...garb],
    });
    gravityDims(b, cols, h, fall);
  }
  let empty = true;
  for (let x = 0; x < cols; x++) if (b[x * h] !== 0) empty = false;
  const pts = total + leftoverBefore + (links.length ? acBonus : 0);
  return {
    links, chain: links.length, score: total, garbage: links.length ? Math.floor(pts / tp) : 0,
    leftover: links.length ? pts % tp : leftoverBefore, leftoverBefore, acBonus: links.length ? acBonus : 0, target: tp,
    allClear: links.length > 0 && empty, board: b,
  };
}

export function firstPopsDims(board: Int8Array, cols: number, vis: number): Int8Array | null {
  const h = vis + 1;
  const b = board.slice();
  gravityDims(b, cols, h, new Int8Array(cols * h));
  const mark = new Int8Array(cols * h);
  const [, n] = findPopsDims(b, cols, vis, h, mark, 1);
  if (!n) return null;
  for (let i = 0; i < cols * h; i++) if (mark[i] !== 1) mark[i] = 0;
  for (let i = 0; i < cols * h; i++) if (mark[i] && board[i] !== b[i]) return null;
  return mark;
}

export function willPopDims(board: Int8Array, cols: number, vis: number): boolean {
  const h = vis + 1;
  const mark = new Int8Array(cols * h);
  return findPopsDims(board.slice(), cols, vis, h, mark, 1)[1] > 0;
}

export function popPreviewDims(board: Int8Array, cols: number, vis: number, piece: { x: number; rot: number; ca: number; cc: number }): Int8Array | null {
  const h = vis + 1;
  const b = board.slice();
  const hs = new Int32Array(cols);
  getHeightsDims(b, cols, h, hs);
  const x = piece.x, rot = piece.rot;
  if (rot === 0) {
    dropBlobDims(b, hs, h, x, piece.ca);
    dropBlobDims(b, hs, h, x, piece.cc);
  } else if (rot === 2) {
    dropBlobDims(b, hs, h, x, piece.cc);
    dropBlobDims(b, hs, h, x, piece.ca);
  } else {
    dropBlobDims(b, hs, h, x, piece.ca);
    dropBlobDims(b, hs, h, x + DX[rot], piece.cc);
  }
  const mark = new Int8Array(cols * h);
  const [, n] = findPopsDims(b, cols, vis, h, mark, 1);
  return n > 0 ? mark : null;
}

export function customDropOffsets(pl: CustomPuyoPlayer, frame: number): Float32Array {
  const out = new Float32Array(pl.cols * pl.h);
  const elapsed = Math.max(0, frame - pl.phase_start);
  const t = pl.m.timing;
  const fallen = t.use_tables && t.chain_fall > 0 ? elapsed / t.chain_fall : freeFallCells(elapsed);
  for (let i = 0; i < out.length; i++) {
    const f = pl.fall[i];
    if (f > 0) out[i] = Math.max(0, f - fallen);
  }
  return out;
}

export function customSettleOffsets(pl: CustomPuyoPlayer, frame: number): Float32Array {
  const out = new Float32Array(pl.cols * pl.h);
  const elapsed = Math.max(0, frame - pl.phase_start);
  const t = pl.m.timing;
  const sp = t.split_speed > 0 ? t.split_speed : 1;
  const fallen = elapsed * sp <= SPLIT_DELAY ? 0 : freeFallCells(elapsed * sp - SPLIT_DELAY);
  for (let i = 0; i < out.length; i++) {
    const f = pl.fall[i];
    if (f > 0) out[i] = Math.max(0, f - fallen);
  }
  return out;
}

export function customGarbageOffsets(pl: CustomPuyoPlayer, frame: number): Float32Array {
  const out = new Float32Array(pl.cols * pl.h);
  const elapsed = Math.max(0, frame - pl.phase_start);
  const t = pl.m.timing;
  const sp = t.garbage_speed > 0 ? t.garbage_speed : 1;
  for (let x = 0; x < pl.cols; x++) {
    const fallen = garbageFallCells(x % 6, elapsed * sp);
    for (let y = 0; y < pl.h; y++) {
      const i = x * pl.h + y;
      const f = pl.fall[i];
      if (f > 0) out[i] = Math.max(0, f - fallen);
    }
  }
  return out;
}

// ----------------------------------------------------------------------------- piece + solo engine
export class CustomPiece {
  rot = 0;
  fall_t = 0;
  lock_t = 0;
  armed = false;
  constructor(public x: number, public y: number, public ca: number, public cc: number) {}
  cells(): [number, number, number][] {
    return [
      [this.x, this.y, this.ca],
      [this.x + DX[this.rot], this.y + DY[this.rot], this.cc],
    ];
  }
}

function cellFree(b: Int8Array, cols: number, h: number, x: number, y: number): boolean {
  return x >= 0 && x < cols && y >= 0 && y <= h && (y >= h || b[x * h + y] === 0);
}

function fits(b: Int8Array, cols: number, h: number, x: number, y: number, rot: number): boolean {
  return cellFree(b, cols, h, x, y) && cellFree(b, cols, h, x + DX[rot], y + DY[rot]);
}

function tryRotate(b: Int8Array, cols: number, h: number, x: number, y: number, rot: number, d: number, armed: boolean):
  [number, number, number, boolean] | null {
  const nr = (((rot + d) % 4) + 4) % 4;
  if (fits(b, cols, h, x, y, nr)) return [x, y, nr, false];
  if (nr === 1 || nr === 3) {
    const kx = x - DX[nr];
    if (fits(b, cols, h, kx, y, nr)) return [kx, y, nr, false];
    if (armed) {
      const fr = (rot + 2) % 4;
      if (fits(b, cols, h, x, y, fr)) return [x, y, fr, false];
      if (fr === 2 && y + 1 <= h - 1 && fits(b, cols, h, x, y + 1, fr)) return [x, y + 1, fr, false];
      return null;
    }
    return [x, y, rot, true];
  }
  if (nr === 2 && y + 1 <= h - 1 && fits(b, cols, h, x, y + 1, nr)) return [x, y + 1, nr, false];
  return null;
}

export class CustomPuyoPlayer {
  readonly kind = "puyo" as const;
  readonly cols: number;
  readonly vis: number;
  readonly h: number;
  readonly spawnX: number;
  readonly spawnY: number;
  board: Int8Array;
  mark: Int8Array;
  fall: Int8Array;
  hs: Int32Array;
  score = 0;
  pair_idx = 0;
  pending = 0;
  incoming = 0;
  leftover = 0;
  all_clear = false;
  phase = PH_SPAWN;
  phase_start = 0;
  phase_end = 0;
  chain = 0;
  chain_score = 0;
  chain_sent = 0;
  piece: CustomPiece | null = null;
  inp = new Inputs();
  planned: [number, number] | null = null;
  alive = true;
  gravity = true;
  turn_id = 0;
  moves = 0;
  max_chain = 0;
  all_clears = 0;
  chains: number[] = [];
  sent = 0;
  received = 0;
  blobs_popped = 0;
  garbage_cleared = 0;

  constructor(public m: CustomPuyoMatch, cols: number, vis: number) {
    this.cols = cols;
    this.vis = vis;
    this.h = vis + 1;
    this.spawnX = spawnCol(cols);
    this.spawnY = vis - 1;
    this.board = newBoardDims(cols, this.h);
    this.mark = new Int8Array(cols * this.h);
    this.fall = new Int8Array(cols * this.h);
    this.hs = new Int32Array(cols);
  }

  setPhase(phase: number, dur: number) {
    this.phase = phase;
    this.phase_start = this.m.frame;
    this.phase_end = Math.trunc(this.m.frame + dur);
  }

  spawn() {
    const m = this.m;
    if (this.board[this.spawnX * this.h + this.spawnY] !== 0) {
      this.alive = false;
      this.piece = null;
      this.setPhase(PH_DEAD, FAR);
      m.events.push([m.frame, 0, "dead", null]);
      return;
    }
    const [a, c] = m.pair(this.pair_idx);
    this.piece = new CustomPiece(this.spawnX, this.spawnY, a, c);
    this.planned = null;
    this.turn_id++;
    this.setPhase(PH_FALL, FAR);
    m.events.push([m.frame, 0, "spawn", null]);
  }

  shift(dx: number) {
    const p = this.piece!;
    if (fits(this.board, this.cols, this.h, p.x + dx, p.y, p.rot)) {
      p.x += dx;
      p.armed = false;
    }
  }

  rotate(d: number) {
    const p = this.piece!;
    const r = tryRotate(this.board, this.cols, this.h, p.x, p.y, p.rot, d, p.armed);
    if (r !== null) [p.x, p.y, p.rot, p.armed] = r;
  }

  tickPiece() {
    const p = this.piece!;
    const b = this.board;
    const inp = this.inp;
    const t = this.m.timing;
    if (inp.ccw) this.rotate(-1);
    if (inp.cw) this.rotate(1);
    if (inp.left) this.shift(-1);
    if (inp.right) this.shift(1);
    if (inp.hard && this.m.rules.hard_drop) {
      while (fits(b, this.cols, this.h, p.x, p.y - 1, p.rot)) {
        p.y--;
        this.score++;
      }
      this.lock();
      return;
    }
    if (inp.down) {
      p.fall_t++;
      if (p.fall_t >= t.soft_drop_interval) {
        p.fall_t = 0;
        if (fits(b, this.cols, this.h, p.x, p.y - 1, p.rot)) {
          p.y--;
          this.score++;
        } else {
          this.lock();
          return;
        }
      }
    } else if (this.gravity) {
      p.fall_t++;
      if (p.fall_t >= t.fall_interval) {
        p.fall_t = 0;
        if (fits(b, this.cols, this.h, p.x, p.y - 1, p.rot)) p.y--;
      }
      if (!fits(b, this.cols, this.h, p.x, p.y - 1, p.rot)) {
        p.lock_t++;
        if (p.lock_t >= t.lock_delay) this.lock();
      }
    }
  }

  lock() {
    const m = this.m;
    const p = this.piece!;
    getHeightsDims(this.board, this.cols, this.h, this.hs);
    this.fall.fill(0);
    let mx = 0;
    const cells = p.cells().sort((a, b) => a[1] - b[1]);
    for (const [cx, cy, col] of cells) {
      const ly = dropBlobDims(this.board, this.hs, this.h, cx, col);
      if (ly >= 0) {
        this.fall[cx * this.h + ly] = Math.max(0, cy - ly);
        mx = Math.max(mx, cy - ly);
      }
    }
    this.piece = null;
    this.planned = null;
    this.moves++;
    this.pair_idx++;
    this.chain = 0;
    this.chain_score = 0;
    this.chain_sent = 0;
    this.setPhase(PH_SETTLE, settleFrames(m.timing, mx));
  }

  checkPop() {
    const m = this.m;
    const t = m.timing;
    const [score, n, garb] = findPopsDims(this.board, this.cols, this.vis, this.h, this.mark, this.chain + 1);
    if (n > 0) {
      this.chain++;
      this.score += score;
      this.chain_score += score;
      this.blobs_popped += n;
      this.garbage_cleared += garb;
      const tp = targetAt(m.rules, m.frame);
      let pts = score + this.leftover;
      if (this.all_clear && this.chain === 1) {
        pts += m.rules.all_clear_bonus;
        this.all_clear = false;
      }
      let g = Math.floor(pts / Math.max(1, tp));
      this.leftover = pts % Math.max(1, tp);
      if (this.pending > 0 && g > 0) {
        const off = Math.min(this.pending, g);
        this.pending -= off;
        g -= off;
      }
      this.sent += g;
      this.chain_sent += g;
      m.events.push([m.frame, 0, "chain", [this.chain, score, n, garb]]);
      this.setPhase(PH_POP, t.pop);
      return;
    }
    if (this.chain > 0) {
      this.max_chain = Math.max(this.max_chain, this.chain);
      this.chains.push(this.chain);
      m.events.push([m.frame, 0, "chain_end", [this.chain, this.chain_score, this.chain_sent]]);
      let any = false;
      for (let x = 0; x < this.cols; x++) if (this.board[x * this.h] !== 0) any = true;
      if (!any) {
        this.all_clear = true;
        this.all_clears++;
        m.events.push([m.frame, 0, "all_clear", null]);
      }
    }
    if (this.pending > 0 && !(this.chain > 0 && m.rules.fever_garbage)) {
      const cap = Math.max(m.rules.max_garbage_drop, this.cols * 5);
      const n2 = Math.min(this.pending, cap);
      this.pending -= n2;
      this.received += n2;
      getHeightsDims(this.board, this.cols, this.h, this.hs);
      const perm = Int8Array.from(m.rng.permutation(this.cols));
      dropGarbageDims(this.board, this.hs, this.cols, this.h, n2, perm, this.fall);
      m.events.push([m.frame, 0, "garbage", n2]);
      const falls: [number, number][] = [];
      for (let x = 0; x < this.cols; x++) {
        let mxf = 0;
        for (let y = 0; y < this.h; y++) mxf = Math.max(mxf, this.fall[x * this.h + y]);
        if (mxf > 0) falls.push([x % 6, mxf]);
      }
      this.setPhase(PH_GARBAGE, garbageFrames(t, falls));
      return;
    }
    this.setPhase(PH_SPAWN, t.next_delay);
  }

  advance() {
    const ph = this.phase;
    if (ph === PH_SPAWN) this.spawn();
    else if (ph === PH_SETTLE || ph === PH_DROP) this.checkPop();
    else if (ph === PH_POP) {
      removeMarkedDims(this.board, this.mark);
      const mx = gravityDims(this.board, this.cols, this.h, this.fall);
      this.setPhase(PH_DROP, dropFrames(this.m.timing, mx));
    } else if (ph === PH_GARBAGE) this.setPhase(PH_SPAWN, this.m.timing.next_delay);
  }
}

export class CustomPuyoMatch {
  rules: Rules;
  timing: Timing;
  cols: number;
  vis: number;
  h: number;
  seed: number;
  seq: Int8Array;
  rng: Rng;
  frame = 0;
  winner: number | null = null;
  over = false;
  events: GameEvent[] = [];
  players: [CustomPuyoPlayer];

  constructor(opts: { cols: number; vis: number; rules?: Rules; timing?: Timing; seed?: number | null; seqLen?: number }) {
    [this.cols, this.vis] = clampBoardSize(opts.cols, opts.vis);
    this.h = this.vis + 1;
    this.rules = opts.rules ? { ...opts.rules } : defaultRules();
    this.timing = opts.timing ? { ...opts.timing } : defaultTiming();
    this.seed = opts.seed === undefined || opts.seed === null ? randomSeed() : Math.trunc(opts.seed);
    this.seq = makeSequence(this.seed, this.rules.colors, opts.seqLen ?? 1024, this.rules.first_pairs_3_colors);
    this.rng = new Rng(this.seed + 7919);
    this.players = [new CustomPuyoPlayer(this, this.cols, this.vis)];
  }

  pair(idx: number): [number, number] {
    const n = this.seq.length / 2;
    const k = idx % n;
    return [this.seq[2 * k], this.seq[2 * k + 1]];
  }

  idleInputs() {
    const p = this.players[0];
    if (p.phase !== PH_FALL || !p.piece) return;
    if (p.inp.ccw) p.rotate(-1);
    if (p.inp.cw) p.rotate(1);
    if (p.inp.left) p.shift(-1);
    if (p.inp.right) p.shift(1);
  }

  tick() {
    if (this.over) return;
    this.frame++;
    const p = this.players[0];
    if (p.phase === PH_FALL) p.tickPiece();
    else if (p.phase !== PH_DEAD && this.frame >= p.phase_end) p.advance();
    if (!p.alive) {
      this.over = true;
      this.winner = -1;
    }
  }
}
