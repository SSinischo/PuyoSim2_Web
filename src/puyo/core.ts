/** Rules kernel: placement, pops, scoring, gravity and garbage (port of chainbot/core.py).
 *
 * Every board is an Int8Array of W*H cells indexed [column*H + row], row 0 at the bottom. These functions
 * are the single implementation of the rules: the real-time engine, the search AI and the hints call them,
 * so they cannot disagree. */
import { W, H, VIS, GARBAGE, CHAIN_POWER, COLOR_BONUS, GROUP_BONUS, Board } from "./rules";

export const newBoard = (): Board => new Int8Array(W * H);
export const newHeights = () => new Int32Array(W);

export function getHeights(b: Board, hs: Int32Array) {
  for (let x = 0; x < W; x++) {
    let h = 0;
    const o = x * H;
    for (let y = H - 1; y >= 0; y--) {
      if (b[o + y] !== 0) {
        h = y + 1;
        break;
      }
    }
    hs[x] = h;
  }
}

/** Drop one blob into a column. A blob that would land above the hidden row vanishes. */
export function dropBlob(b: Board, hs: Int32Array, x: number, c: number): number {
  const h = hs[x];
  if (h < H) {
    b[x * H + h] = c;
    hs[x] = h + 1;
    return h;
  }
  return -1;
}

/** Lock a pair: axis colour ca in column x, partner cc placed by rotation. Blobs fall separately. */
export function place(b: Board, hs: Int32Array, x: number, rot: number, ca: number, cc: number) {
  if (rot === 0) {
    dropBlob(b, hs, x, ca);
    dropBlob(b, hs, x, cc);
  } else if (rot === 2) {
    dropBlob(b, hs, x, cc);
    dropBlob(b, hs, x, ca);
  } else if (rot === 1) {
    dropBlob(b, hs, x, ca);
    dropBlob(b, hs, x + 1, cc);
  } else {
    dropBlob(b, hs, x, ca);
    dropBlob(b, hs, x - 1, cc);
  }
}

/** Size of the same-colour group containing (x, y), visible rows only. grp is Int16 scratch (W*H). */
export function groupSizeAt(b: Board, x: number, y: number, grp: Int16Array): number {
  const c = b[x * H + y];
  if (c <= 0 || c === GARBAGE || y >= VIS) return 0;
  let n = 1;
  grp[0] = (x << 4) | y;
  b[x * H + y] = -c;
  let i = 0;
  while (i < n) {
    const g = grp[i];
    const cx = g >> 4;
    const cy = g & 15;
    i++;
    if (cx > 0 && b[(cx - 1) * H + cy] === c) {
      b[(cx - 1) * H + cy] = -c;
      grp[n++] = ((cx - 1) << 4) | cy;
    }
    if (cx < W - 1 && b[(cx + 1) * H + cy] === c) {
      b[(cx + 1) * H + cy] = -c;
      grp[n++] = ((cx + 1) << 4) | cy;
    }
    if (cy > 0 && b[cx * H + cy - 1] === c) {
      b[cx * H + cy - 1] = -c;
      grp[n++] = (cx << 4) | (cy - 1);
    }
    if (cy < VIS - 1 && b[cx * H + cy + 1] === c) {
      b[cx * H + cy + 1] = -c;
      grp[n++] = (cx << 4) | (cy + 1);
    }
  }
  for (let j = 0; j < n; j++) {
    const g = grp[j];
    b[(g >> 4) * H + (g & 15)] = c;
  }
  return n;
}

/** Blobs popped by the last findPopsG call (avoids allocating a tuple in the hot loop). */
export let lastPopped = 0;
const visit = new Int32Array(W * H);
let epoch = 0;
const popList = new Int16Array(W * H);

/** Mark every group of 4+ (mark=1) and the garbage next to it (mark=2) without removing them.
 * chainNo is 1 for the first step of a chain. Returns the score of this step; lastPopped = blobs popped. */
export function findPopsG(b: Board, mark: Int8Array, chainNo: number, grp: Int16Array): number {
  let total = 0;
  let cmask = 0;
  let gbonus = 0;
  mark.fill(0);
  if (++epoch > 0x3fffffff) {
    visit.fill(0);
    epoch = 1;
  }
  const ep = epoch;
  for (let x = 0; x < W; x++) {
    const o = x * H;
    for (let y = 0; y < VIS; y++) {
      const i = o + y;
      const c = b[i];
      if (c <= 0 || c === GARBAGE || visit[i] === ep) continue;
      if (
        !(
          (x > 0 && b[i - H] === c) ||
          (x < W - 1 && b[i + H] === c) ||
          (y > 0 && b[i - 1] === c) ||
          (y < VIS - 1 && b[i + 1] === c)
        )
      )
        continue;
      const n = groupSizeAt(b, x, y, grp);
      if (n >= 4) {
        for (let j = 0; j < n; j++) {
          const g = grp[j];
          const k = (g >> 4) * H + (g & 15);
          mark[k] = 1;
          visit[k] = ep;
          popList[total + j] = k;
        }
        total += n;
        cmask |= 1 << c;
        gbonus += GROUP_BONUS[n < 11 ? n : 11];
      } else {
        for (let j = 0; j < n; j++) {
          const g = grp[j];
          visit[(g >> 4) * H + (g & 15)] = ep;
        }
      }
    }
  }
  lastPopped = total;
  if (total === 0) return 0;
  for (let j = 0; j < total; j++) {
    const k = popList[j];
    const x = (k / H) | 0;
    const y = k - x * H;
    if (x > 0 && b[k - H] === GARBAGE) mark[k - H] = 2;
    if (x < W - 1 && b[k + H] === GARBAGE) mark[k + H] = 2;
    if (y > 0 && b[k - 1] === GARBAGE) mark[k - 1] = 2;
    if (y < VIS - 1 && b[k + 1] === GARBAGE) mark[k + 1] = 2;
  }
  let ncol = 0;
  for (let c = 1; c < 6; c++) if (cmask & (1 << c)) ncol++;
  let bonus = CHAIN_POWER[Math.min(chainNo - 1, 23)] + COLOR_BONUS[ncol] + gbonus;
  if (bonus < 1) bonus = 1;
  else if (bonus > 999) bonus = 999;
  return 10 * total * bonus;
}

const _grp = new Int16Array(W * H);
export function findPops(b: Board, mark: Int8Array, chainNo: number): [number, number] {
  const s = findPopsG(b, mark, chainNo, _grp);
  return [s, lastPopped];
}

export function removeMarked(b: Board, mark: Int8Array) {
  for (let i = 0; i < W * H; i++) {
    if (mark[i] !== 0) {
      b[i] = 0;
      mark[i] = 0;
    }
  }
}

/** Let everything fall. fall[i] receives how far the blob now at i fell. Returns the max. */
export function gravity(b: Board, fall: Int8Array): number {
  let mx = 0;
  for (let x = 0; x < W; x++) {
    let w = 0;
    const o = x * H;
    for (let y = 0; y < H; y++) {
      fall[o + y] = 0;
      const c = b[o + y];
      if (c !== 0) {
        if (w !== y) {
          b[o + w] = c;
          b[o + y] = 0;
          fall[o + w] = y - w;
          if (y - w > mx) mx = y - w;
        }
        w++;
      }
    }
  }
  return mx;
}

/** Allocation-free resolve for search (no per-cell fall distances). info[0]=chain reached,
 * info[1]=blobs popped, info[2]=board empty. Returns the score. */
export function resolveFast(b: Board, mark: Int8Array, grp: Int16Array, info: Int32Array, startChain: number): number {
  let chain = startChain;
  let total = 0;
  let popped = 0;
  for (;;) {
    const s = findPopsG(b, mark, chain + 1, grp);
    const n = lastPopped;
    if (n === 0) break;
    chain++;
    total += s;
    popped += n;
    for (let x = 0; x < W; x++) {
      let w = 0;
      const o = x * H;
      for (let y = 0; y < H; y++) {
        if (mark[o + y] !== 0) {
          b[o + y] = 0;
          mark[o + y] = 0;
        } else {
          const c = b[o + y];
          if (c !== 0) {
            if (w !== y) {
              b[o + w] = c;
              b[o + y] = 0;
            }
            w++;
          }
        }
      }
    }
  }
  info[0] = chain;
  info[1] = popped;
  let empty = 1;
  for (let x = 0; x < W; x++) if (b[x * H] !== 0) empty = 0;
  info[2] = empty;
  return total;
}

/** Run a whole chain (see resolveFast). startChain = steps already done this turn. */
export function resolve(b: Board, mark: Int8Array, fall: Int8Array, info: Int32Array, startChain: number): number {
  let chain = startChain;
  let total = 0;
  let popped = 0;
  for (;;) {
    const s = findPopsG(b, mark, chain + 1, _grp);
    const n = lastPopped;
    if (n === 0) break;
    chain++;
    total += s;
    popped += n;
    removeMarked(b, mark);
    gravity(b, fall);
  }
  info[0] = chain;
  info[1] = popped;
  let empty = 1;
  for (let x = 0; x < W; x++) if (b[x * H] !== 0) empty = 0;
  info[2] = empty;
  return total;
}

/** Drop n garbage: full rows first, the remainder into the columns listed first in perm. */
export function dropGarbage(b: Board, hs: Int32Array, n: number, perm: ArrayLike<number>, fall: Int8Array): number {
  const rows = Math.floor(n / W);
  const rem = n % W;
  fall.fill(0);
  for (let i = 0; i < W; i++) {
    const x = perm[i];
    const k = rows + (i < rem ? 1 : 0);
    for (let j = 0; j < k; j++) {
      const y = dropBlob(b, hs, x, GARBAGE);
      if (y >= 0) fall[x * H + y] = H - y + j;
    }
  }
  return rows + (rem > 0 ? 1 : 0);
}

export function countBlobs(b: Board): number {
  let n = 0;
  for (let i = 0; i < W * H; i++) if (b[i] !== 0) n++;
  return n;
}

/** Fill out[22] with 1 for every placement the piece can certainly reach. Returns the count.
 * Every column between the spawn column and both blobs' columns must leave the top visible row free.
 * Same-colour pairs skip the mirrored duplicates. */
export function legalMoves(hs: Int32Array, same: boolean, out: Int8Array): number {
  let lo = 2;
  while (lo > 0 && hs[lo - 1] <= 11) lo--;
  let hi = 2;
  while (hi < W - 1 && hs[hi + 1] <= 11) hi++;
  let n = 0;
  out.fill(0);
  if (hs[2] > 11) return 0;
  for (let x = lo; x <= hi; x++) {
    out[x] = 1;
    n++;
    if (!same) {
      out[11 + x] = 1;
      n++;
    }
    if (x + 1 <= hi) {
      out[6 + x] = 1;
      n++;
      if (!same) {
        out[16 + x + 1] = 1;
        n++;
      }
    }
  }
  return n;
}

export function legalList(board: Board, pair: [number, number]): number[] {
  const hs = newHeights();
  const out = new Int8Array(22);
  getHeights(board, hs);
  legalMoves(hs, pair[0] === pair[1], out);
  const r: number[] = [];
  for (let m = 0; m < 22; m++) if (out[m]) r.push(m);
  return r;
}

export function boardFromString(s: string): Board {
  const b = newBoard();
  for (let i = 0; i < W * H && i < s.length; i++) b[i] = s.charCodeAt(i) - 48;
  return b;
}

export function boardToString(b: Board): string {
  let s = "";
  for (let i = 0; i < W * H; i++) s += String.fromCharCode(b[i] + 48);
  return s;
}
