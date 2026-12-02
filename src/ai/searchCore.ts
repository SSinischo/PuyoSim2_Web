/** Search primitives: chain potential, board evaluation, root analysis and beam search (port of
 * chainbot/ai/search_core.py). Everything simulates moves with the rules kernel; nothing is approximated. */
import { getHeights, place, resolve, resolveFast, groupSizeAt, legalMoves, dropGarbage, newBoard } from "../puyo/core";
import { W, H, VIS, GARBAGE, MOVE_X, MOVE_ROT, GROUP_BONUS, Board } from "../puyo/rules";
import { F_T, F_CELLS, F_N, F_W, F_KIND, N_KINDS, MAX_CELLS } from "./forms";

export const N_WTS = 29;
export const N_POT = 8;
export const MAX_DEPTH = 12;
export const DEAD_VAL = -60000.0;
const WH = W * H;

export function defaultWeights(): Float64Array {
  const w = new Float64Array(N_WTS);
  w[0] = 1.0; // chain potential score
  w[1] = 0.8; // potential that still needs 2 blobs
  w[2] = 150.0; // per link of the potential chain
  w[3] = 14.0; // same-colour neighbours
  w[4] = 14.0; // bumpiness
  w[5] = 1200.0; // spawn column height above 7 (squared)
  w[6] = 30.0; // garbage on the board
  w[7] = 120.0; // any column above 10
  w[8] = 25.0; // deep wells
  w[9] = 5.0; // edges higher than the centre
  w[10] = 0.0; // score banked by small pops
  w[11] = 1.0; // potential judged by what the unseen pairs can fire before the board fills
  w[12] = 0.0; // latent links
  w[13] = 30.0; // corner form (GTR), per matched template cell
  w[14] = 0.15; // decision layer: exact expected chain with the first unseen pair
  w[15] = 1.0; // decision layer: fire-readiness by what the coming pairs can really fire
  w[16] = 4.0; // cells kept in reserve when counting the room left
  w[17] = 3000.0; // potential above this counts logarithmically (0 = off)
  w[18] = 1.0; // decision layer: a sampled future counts the chain it manages to fire
  w[19] = 0.0; // stairs and sandwich templates, per matched cell
  w[20] = 0.0; // blob count at which the form bonus has faded out (0 = never)
  w[21] = 1.0; // decision layer: check a kill against what the opponent can build meanwhile
  w[22] = 1.0; // decision layer: safety factor on the opponent's expected answer
  w[23] = 1.0; // decision layer: under attack, wait only while the sampled futures promise more
  w[24] = 250.0; // per blob the potential chain pops beyond four per link
  w[25] = 0.0; // value of a line that clears the whole field (all clear); 0 = not sought
  w[26] = 0.0; // opener: value per matched cell of the chosen opener; 0 = none
  w[27] = -1.0; // opener: which one (index into forms.OPENERS)
  w[28] = 36.0; // opener: blob count at which its bonus has faded out
  return w;
}

/** Scratch buffers shared by the evaluation functions (one set per worker). */
export class Scratch {
  hs = new Int32Array(W);
  grp = new Int16Array(WH);
  wb = new Int8Array(WH);
  mark = new Int8Array(WH);
  fall = new Int8Array(WH);
  info = new Int32Array(4);
  pot = new Int32Array(N_POT);
  pc = new Int32Array(16);
  vals = new Float64Array(8);
  fo2 = new Float64Array(2);
  foAll = new Float64Array(N_KINDS);
  lc = new Int8Array(8);
}

/** Biggest chain that 1..maxExtra blobs of one colour dropped in one reachable column would start, and per
 * colour what one blob (pc[c]) or two blobs (pc[8 + c]) of that colour would fire.
 * out[0]=score, out[1]=chain, out[2]=blobs needed, out[3]=column, out[4]=colour; returns the discounted score;
 * info[3] = blobs the best chain pops. */
export function potentialByColour(b: Board, hs: Int32Array, ncolors: number, maxExtra: number, s: Scratch,
  out: Int32Array, pc: Int32Array): number {
  const { grp, wb, mark, info } = s;
  let bestV = 0;
  let bestPop = 0;
  for (let i = 0; i < 5; i++) out[i] = 0;
  pc.fill(0);
  info[3] = 0;
  let lo = 2;
  while (lo > 0 && hs[lo - 1] <= 11) lo--;
  let hi = 2;
  while (hi < W - 1 && hs[hi + 1] <= 11) hi++;
  if (hs[2] > 11) return 0;
  for (let x = lo; x <= hi; x++) {
    const h = hs[x];
    if (h >= VIS) continue;
    let adj0 = 0;
    let c0: number;
    if (h > 0) {
      c0 = b[x * H + h - 1];
      if (c0 > 0 && c0 < GARBAGE) adj0 |= 1 << c0;
    }
    if (x > 0) {
      c0 = b[(x - 1) * H + h];
      if (c0 > 0 && c0 < GARBAGE) adj0 |= 1 << c0;
    }
    if (x < W - 1) {
      c0 = b[(x + 1) * H + h];
      if (c0 > 0 && c0 < GARBAGE) adj0 |= 1 << c0;
    }
    let adj1 = 0;
    if (maxExtra >= 2 && h + 1 < VIS) {
      if (x > 0) {
        c0 = b[(x - 1) * H + h + 1];
        if (c0 > 0 && c0 < GARBAGE) adj1 |= 1 << c0;
      }
      if (x < W - 1) {
        c0 = b[(x + 1) * H + h + 1];
        if (c0 > 0 && c0 < GARBAGE) adj1 |= 1 << c0;
      }
    }
    let adj2 = 0;
    if (maxExtra >= 3 && h + 2 < VIS) {
      if (x > 0) {
        c0 = b[(x - 1) * H + h + 2];
        if (c0 > 0 && c0 < GARBAGE) adj2 |= 1 << c0;
      }
      if (x < W - 1) {
        c0 = b[(x + 1) * H + h + 2];
        if (c0 > 0 && c0 < GARBAGE) adj2 |= 1 << c0;
      }
    }
    const adjAll = adj0 | adj1 | adj2;
    if (adjAll === 0 && maxExtra < 4) continue;
    for (let c = 1; c <= ncolors; c++) {
      const bit = 1 << c;
      if (maxExtra < 4 && (adjAll & bit) === 0) continue;
      let placed = 0;
      for (let k = 1; k <= maxExtra; k++) {
        if (h + k > VIS) break;
        b[x * H + h + k - 1] = c;
        placed = k;
        if (k === 1 && (adj0 & bit) === 0) continue;
        if (k === 2 && ((adj0 | adj1) & bit) === 0) continue;
        const n = groupSizeAt(b, x, h, grp);
        if (n >= 4) {
          wb.set(b);
          let dirty = 0;
          for (let j = 0; j < n; j++) {
            const g = grp[j];
            const gx = g >> 4;
            wb[gx * H + (g & 15)] = 0;
            dirty |= 1 << gx;
          }
          for (let j = 0; j < n; j++) {
            const g = grp[j];
            const gx = g >> 4;
            const gy = g & 15;
            if (gx > 0 && wb[(gx - 1) * H + gy] === GARBAGE) {
              wb[(gx - 1) * H + gy] = 0;
              dirty |= 1 << (gx - 1);
            }
            if (gx < W - 1 && wb[(gx + 1) * H + gy] === GARBAGE) {
              wb[(gx + 1) * H + gy] = 0;
              dirty |= 1 << (gx + 1);
            }
            if (gy > 0 && wb[gx * H + gy - 1] === GARBAGE) wb[gx * H + gy - 1] = 0;
            if (gy < VIS - 1 && wb[gx * H + gy + 1] === GARBAGE) wb[gx * H + gy + 1] = 0;
          }
          let moved = false;
          for (let xx = 0; xx < W; xx++) {
            if ((dirty & (1 << xx)) === 0) continue;
            let ww = 0;
            const o = xx * H;
            for (let yy = 0; yy < H; yy++) {
              const cc = wb[o + yy];
              if (cc !== 0) {
                if (ww !== yy) {
                  wb[o + ww] = cc;
                  wb[o + yy] = 0;
                  moved = true;
                }
                ww++;
              }
            }
          }
          const gb = GROUP_BONUS[n < 11 ? n : 11];
          const s1 = 10 * n * (gb > 1 ? gb : 1);
          let sc: number, ch: number, pop: number;
          if (moved) {
            const s2 = resolveFast(wb, mark, grp, info, 1);
            sc = s1 + s2;
            ch = info[0];
            pop = n + info[1];
          } else {
            sc = s1;
            ch = 1;
            pop = n;
          }
          if (k <= 2 && sc > pc[(k - 1) * 8 + c]) pc[(k - 1) * 8 + c] = sc;
          const v = sc * (k === 1 ? 1.0 : k === 2 ? 0.8 : 0.6);
          if (v > bestV) {
            bestV = v;
            bestPop = pop;
            out[0] = sc;
            out[1] = ch;
            out[2] = k;
            out[3] = x;
            out[4] = c;
          }
          break;
        }
      }
      for (let k = 0; k < placed; k++) b[x * H + h + k] = 0;
    }
  }
  info[3] = bestPop;
  return bestV;
}

export function potential(b: Board, hs: Int32Array, ncolors: number, maxExtra: number, s: Scratch, out: Int32Array): number {
  return potentialByColour(b, hs, ncolors, maxExtra, s, out, new Int32Array(16));
}

const EXP_MAX_K = 24;
const EXP_RHO = new Float64Array(6 * (EXP_MAX_K + 1));
const EXP_W = new Float64Array(6 * (EXP_MAX_K + 1) * 6);
for (let n = 1; n < 6; n++) {
  for (let k = 1; k <= EXP_MAX_K; k++) {
    const miss = ((n - 1) / n) ** k;
    const p1 = 1 - miss;
    const p2 = p1 - k * (1 / n) * ((n - 1) / n) ** (k - 1);
    EXP_RHO[n * (EXP_MAX_K + 1) + k] = p2 > 0 ? p2 / p1 : 0;
    let prev = 1;
    for (let i = 0; i < n; i++) {
      const q = ((n - i - 1) / n) ** k;
      EXP_W[(n * (EXP_MAX_K + 1) + k) * 6 + i] = prev - q;
      prev = q;
    }
  }
}

/** Expected value of the best chain that k random blobs have the colour for. */
export function expectedFire(pc: Int32Array, ncolors: number, w2: number, k: number, vals: Float64Array): number {
  const n = ncolors;
  const ki = Math.trunc(k);
  const useTbl = n >= 1 && n <= 5 && ki >= 1 && ki <= EXP_MAX_K && k === ki;
  let rho: number;
  if (useTbl) rho = EXP_RHO[n * (EXP_MAX_K + 1) + ki];
  else {
    const miss = ((n - 1) / n) ** k;
    const p1 = 1 - miss;
    const p2 = p1 - k * (1 / n) * ((n - 1) / n) ** (k - 1);
    rho = p2 > 0 ? p2 / p1 : 0;
  }
  for (let c = 1; c <= n; c++) {
    const v1 = pc[c];
    const v2 = w2 * rho * pc[8 + c];
    vals[c - 1] = v1 > v2 ? v1 : v2;
  }
  for (let i = 1; i < n; i++) {
    const v = vals[i];
    let j = i - 1;
    while (j >= 0 && vals[j] < v) {
      vals[j + 1] = vals[j];
      j--;
    }
    vals[j + 1] = v;
  }
  let e = 0;
  if (useTbl) {
    for (let i = 0; i < n; i++) e += vals[i] * EXP_W[(n * (EXP_MAX_K + 1) + ki) * 6 + i];
  } else {
    let prev = 1;
    for (let i = 0; i < n; i++) {
      const q = ((n - i - 1) / n) ** k;
      e += vals[i] * (prev - q);
      prev = q;
    }
  }
  return e;
}

/** Chain links built but not yet connected (stairs and sandwiches). */
export function latentLinkValue(b: Board, hs: Int32Array): number {
  let tot = 0;
  for (let x = 0; x < W; x++) {
    const h = hs[x] < VIS ? hs[x] : VIS;
    const o = x * H;
    for (let y = 1; y < h; y++) {
      const k = b[o + y];
      const a = b[o + y - 1];
      if (k === a || k === GARBAGE || a === GARBAGE) continue;
      let ys = y - 1;
      while (ys > 0 && b[o + ys - 1] === a) ys--;
      if (y - ys > 3) continue;
      let ku = 1;
      while (y + ku < h && b[o + y + ku] === k) ku++;
      let n = 0;
      let yy = ys - 1;
      while (yy >= 0 && b[o + yy] === k) {
        n++;
        yy--;
      }
      const top = y < ys + ku ? y : ys + ku;
      for (let dx = -1; dx <= 1; dx += 2) {
        const nx = x + dx;
        if (nx < 0 || nx >= W) continue;
        for (let y2 = ys; y2 < top; y2++) {
          if (b[nx * H + y2] === k) {
            let lo = y2;
            while (lo > 0 && b[nx * H + lo - 1] === k) lo--;
            let hi = y2;
            while (hi + 1 < VIS && b[nx * H + hi + 1] === k) hi++;
            n += hi - lo + 1;
            break;
          }
        }
      }
      if (n === 0) continue;
      const size = ku + n;
      let v = size >= 4 ? 1.0 : size === 3 ? 0.6 : 0.3;
      let na = y - ys;
      for (let dx = -1; dx <= 1; dx += 2) {
        const nx = x + dx;
        if (nx >= 0 && nx < W) for (let y2 = ys; y2 < y; y2++) if (b[nx * H + y2] === a) na++;
      }
      if (na < 2) v *= 0.7;
      tot += v;
    }
  }
  return tot;
}

/** Best match among the form templates, per family (out[0] GTR, out[1] stairs/sandwich, out[2+k] opener k). */
export function formScore(b: Board, out: Float64Array, lc: Int8Array) {
  out.fill(0);
  const olen = out.length;
  for (let t = 0; t < F_T; t++) {
    if (F_KIND[t] >= olen) {
      if (olen <= 2 && F_KIND[t] >= 2) break;
      continue;
    }
    const n = F_N[t];
    lc.fill(0);
    let filled = 0;
    let ok = true;
    for (let i = 0; i < n; i++) {
      const base = (t * MAX_CELLS + i) * 3;
      const c = b[F_CELLS[base] * H + F_CELLS[base + 1]];
      if (c === 0) continue;
      if (c === GARBAGE) {
        ok = false;
        break;
      }
      const letter = F_CELLS[base + 2];
      if (lc[letter] === 0) {
        for (let j = 0; j < 8; j++) if (lc[j] === c) ok = false;
        if (!ok) break;
        lc[letter] = c;
      } else if (lc[letter] !== c) {
        ok = false;
        break;
      }
      filled++;
    }
    if (ok && filled > 1) {
      const sc = F_KIND[t] >= 2 ? F_W[t] * filled : (F_W[t] * filled * filled) / n;
      if (sc > out[F_KIND[t]]) out[F_KIND[t]] = sc;
    }
  }
}

/** 1.0 if one blob of some colour in some column would clear the whole field, 0.6 if two would, else 0. */
export function allClearReach(b: Board, hs: Int32Array, ncolors: number, s: Scratch): number {
  const { grp, wb, mark, info } = s;
  let best = 0;
  for (let x = 0; x < W; x++) {
    const h = hs[x];
    if (h >= VIS - 1) continue;
    for (let c = 1; c <= ncolors; c++) {
      for (let k = 1; k < 3; k++) {
        for (let j = 0; j < k; j++) b[x * H + h + j] = c;
        const n = groupSizeAt(b, x, h, grp);
        if (n >= 4) {
          wb.set(b);
          resolveFast(wb, mark, grp, info, 0);
          let empty = true;
          for (let xx = 0; xx < W; xx++) {
            if (wb[xx * H] !== 0) {
              empty = false;
              break;
            }
          }
          if (empty) {
            const v = k === 1 ? 1.0 : 0.6;
            if (v > best) best = v;
          }
        }
        for (let j = 0; j < k; j++) b[x * H + h + j] = 0;
        if (n >= 4) break;
      }
    }
  }
  return best;
}

/** Static value of a settled board, in score points. pot (N_POT) receives the potential output, then
 * pot[5] = potential after the unseen-pair discount, pot[6] = latent links x100, pot[7] = form score x100. */
export function evaluate(b: Board, hs: Int32Array, wts: Float64Array, ncolors: number, s: Scratch, pot: Int32Array): number {
  const { info, pc, vals } = s;
  potentialByColour(b, hs, ncolors, 2, s, pot, pc);
  let waste = info[3] - 4 * pot[1];
  if (waste < 0) waste = 0;
  let main = pot[0] * (pot[2] <= 1 ? 1.0 : wts[1]);
  pot[6] = 0;
  pot[7] = 0;
  if (wts[11] > 0 && pot[0] > 0) {
    let free = 0;
    let x = 2;
    while (x >= 0 && hs[x] <= 11) {
      free += 11 - hs[x];
      x--;
    }
    x = 3;
    while (x < W && hs[x] <= 11) {
      free += 11 - hs[x];
      x++;
    }
    let k = free - wts[16];
    if (k < 1) k = 1;
    if (k < 24) {
      const e = expectedFire(pc, ncolors, wts[1], k, vals);
      main = (1 - wts[11]) * main + wts[11] * e;
    }
  }
  pot[5] = Math.trunc(main);
  if (wts[17] > 0 && main > wts[17]) main = wts[17] * (1 + Math.log(main / wts[17]));
  let v = wts[0] * main + wts[2] * pot[1] - wts[24] * waste;
  if (wts[25] > 0) {
    let blobs = 0;
    for (let x = 0; x < W; x++) blobs += hs[x];
    if (blobs > 0 && blobs <= 24) v += 0.5 * wts[25] * allClearReach(b, hs, ncolors, s);
  }
  if (wts[12] > 0) {
    const ll = latentLinkValue(b, hs);
    pot[6] = Math.trunc(ll * 100);
    v += wts[12] * ll;
  }
  let ofade = 0;
  if (wts[26] > 0 && wts[27] >= 0) {
    let ob = 0;
    for (let x = 0; x < W; x++) ob += hs[x];
    ofade = wts[28] > 0 ? 1 - ob / wts[28] : 1;
  }
  if (wts[13] > 0 || wts[19] > 0 || ofade > 0) {
    const fo = ofade > 0 ? s.foAll : s.fo2;
    formScore(b, fo, s.lc);
    let fs = wts[13] * fo[0] + wts[19] * fo[1];
    if (ofade > 0) fs += wts[26] * fo[2 + Math.trunc(wts[27])] * ofade;
    if (wts[20] > 0) {
      let blobs = 0;
      for (let x = 0; x < W; x++) blobs += hs[x];
      const fade = 1 - blobs / wts[20];
      fs = fade > 0 ? fs * fade : 0;
    }
    pot[7] = Math.trunc(fo[0] * 100 + fo[1] * 100);
    v += fs;
  }
  let links = 0;
  let garb = 0;
  for (let x = 0; x < W; x++) {
    const top = hs[x] < VIS ? hs[x] : VIS;
    const o = x * H;
    for (let y = 0; y < top; y++) {
      const c = b[o + y];
      if (c === GARBAGE) {
        garb++;
        continue;
      }
      if (x + 1 < W && b[o + H + y] === c) links++;
      if (y + 1 < VIS && b[o + y + 1] === c) links++;
    }
  }
  v += wts[3] * links - wts[6] * garb;
  let bump = 0;
  let mx = 0;
  for (let x = 0; x < W; x++) {
    if (hs[x] > mx) mx = hs[x];
    if (x < W - 1) bump += Math.abs(hs[x] - hs[x + 1]);
  }
  v -= wts[4] * bump;
  const d = hs[2] - 7;
  if (d > 0) v -= wts[5] * d * d;
  if (mx > 10) v -= wts[7] * (mx - 10);
  for (let x = 0; x < W; x++) {
    const left = x > 0 ? hs[x - 1] : 99;
    const right = x < W - 1 ? hs[x + 1] : 99;
    const dep = Math.min(left, right) - hs[x];
    if (dep > 2) v -= wts[8] * (dep - 2);
  }
  v += wts[9] * (hs[0] + hs[5] - (hs[2] + hs[3]));
  return v;
}

/** Exact result of each placement of the current pair. */
export interface RootResult {
  legal: Int8Array;
  score: Int32Array;
  chain: Int32Array;
  evalv: Float64Array;
  pot: Int32Array; // [m*3 + 0..2] = potential score, chain, blobs needed after the move
  flags: Int8Array; // bit0 = tops out, bit1 = all clear
  boards: Int8Array; // [m*WH ...]
}

export function rootMoves(board: Board, ca: number, cc: number, wts: Float64Array, ncolors: number, s: Scratch): RootResult {
  const r: RootResult = {
    legal: new Int8Array(22), score: new Int32Array(22), chain: new Int32Array(22), evalv: new Float64Array(22),
    pot: new Int32Array(66), flags: new Int8Array(22), boards: new Int8Array(22 * WH),
  };
  const hs0 = new Int32Array(W);
  const hs = new Int32Array(W);
  const pot = new Int32Array(N_POT);
  getHeights(board, hs0);
  legalMoves(hs0, ca === cc, r.legal);
  for (let m = 0; m < 22; m++) {
    r.evalv[m] = -1e18;
    if (r.legal[m] === 0) continue;
    const cb = r.boards.subarray(m * WH, (m + 1) * WH);
    cb.set(board);
    hs.set(hs0);
    place(cb, hs, MOVE_X[m], MOVE_ROT[m], ca, cc);
    const sc = resolve(cb, s.mark, s.fall, s.info, 0);
    r.score[m] = sc;
    r.chain[m] = s.info[0];
    if (s.info[2] === 1) r.flags[m] |= 2;
    if (cb[2 * H + 11] !== 0) r.flags[m] |= 1;
    getHeights(cb, hs);
    r.evalv[m] = evaluate(cb, hs, wts, ncolors, s, pot);
    r.pot[m * 3] = pot[0];
    r.pot[m * 3 + 1] = pot[1];
    r.pot[m * 3 + 2] = pot[2];
  }
  return r;
}

/** Hash of a board for deduplication (53 bits, never 0). */
function boardHash(b: Int8Array, off: number): number {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9747b28c | 0;
  for (let i = 0; i < WH; i++) {
    const v = b[off + i] + 1;
    h1 = Math.imul(h1 ^ v, 0x01000193);
    h2 = Math.imul(h2 ^ (v + i * 7), 0x5bd1e995);
    h2 ^= h2 >>> 15;
  }
  const hv = (h1 >>> 0) * 2097152 + ((h2 >>> 0) >>> 11);
  return hv === 0 ? 1 : hv;
}

function boardsEqual(a: Int8Array, ao: number, b: Int8Array, bo: number): boolean {
  for (let i = 0; i < WH; i++) if (a[ao + i] !== b[bo + i]) return false;
  return true;
}

/** Output buffers of one beam search, per first move 0..21. */
export class BeamOut {
  val = new Float64Array(22);
  pot = new Int32Array(66);
  path = new Int8Array(22 * MAX_DEPTH);
  fire = new Int32Array(22);
  fchain = new Int32Array(22);
  fdepth = new Int32Array(22);
  fpath = new Int8Array(22 * MAX_DEPTH);

  reset() {
    this.val.fill(-1e18);
    this.fire.fill(0);
    this.fchain.fill(0);
    this.fdepth.fill(0);
    this.pot.fill(0);
    this.path.fill(-1);
    this.fpath.fill(-1);
  }

  copyFrom(o: BeamOut) {
    this.val.set(o.val);
    this.pot.set(o.pot);
    this.path.set(o.path);
    this.fire.set(o.fire);
    this.fchain.set(o.fchain);
    this.fdepth.set(o.fdepth);
    this.fpath.set(o.fpath);
  }

  pathOf(m: number, fire = false): number[] {
    const src = fire ? this.fpath : this.path;
    const out: number[] = [];
    for (let d = 0; d < MAX_DEPTH; d++) {
      const v = src[m * MAX_DEPTH + d];
      if (v >= 0) out.push(v);
    }
    return out;
  }

  maxFire(): number {
    let mx = 0;
    for (let m = 0; m < 22; m++) if (this.fire[m] > mx) mx = this.fire[m];
    return mx;
  }
}

/** One layer of beam nodes. */
class Layer {
  boards: Int8Array;
  first: Int8Array;
  acc: Int32Array;
  acb: Float64Array;
  path: Int8Array;
  constructor(public width: number) {
    this.boards = new Int8Array(width * WH);
    this.first = new Int8Array(width);
    this.acc = new Int32Array(width);
    this.acb = new Float64Array(width);
    this.path = new Int8Array(width * MAX_DEPTH).fill(-1);
  }
}

/** Saved beam state after the deterministic visible plies, reused across sampled futures. */
export class Frontier {
  layer: Layer;
  n = 0;
  depth = 0;
  beam: BeamOut;
  constructor(public width: number, beam?: BeamOut) {
    this.layer = new Layer(width);
    this.beam = beam || new BeamOut();
  }
}

/** Per-width scratch of the beam (allocated once per worker). */
class BeamScratch {
  cur: Layer;
  nxt: Layer;
  cand: Int8Array;
  candVal: Float64Array;
  candPar: Int32Array;
  candMove: Int8Array;
  candAcc: Int32Array;
  candAcb: Float64Array;
  candPot: Int32Array;
  candHash: Float64Array;
  order: Int32Array;
  table: Float64Array;
  eHash: Float64Array;
  eIdx: Int32Array;
  eVal: Float64Array;
  ePot0: Int32Array;
  ePot1: Int32Array;
  ePot5: Int32Array;
  hsize: number;
  ehsize: number;
  constructor(public width: number) {
    const ncand = width * 22;
    this.cur = new Layer(width);
    this.nxt = new Layer(width);
    this.cand = new Int8Array(ncand * WH);
    this.candVal = new Float64Array(ncand);
    this.candPar = new Int32Array(ncand);
    this.candMove = new Int8Array(ncand);
    this.candAcc = new Int32Array(ncand);
    this.candAcb = new Float64Array(ncand);
    this.candPot = new Int32Array(ncand * 3);
    this.candHash = new Float64Array(ncand);
    this.order = new Int32Array(ncand);
    let hsize = 64;
    while (hsize < width * 8) hsize *= 2;
    this.hsize = hsize;
    this.table = new Float64Array(hsize);
    let ehsize = 128;
    while (ehsize < ncand * 2) ehsize *= 2;
    this.ehsize = ehsize;
    this.eHash = new Float64Array(ehsize);
    this.eIdx = new Int32Array(ehsize);
    this.eVal = new Float64Array(ehsize);
    this.ePot0 = new Int32Array(ehsize);
    this.ePot1 = new Int32Array(ehsize);
    this.ePot5 = new Int32Array(ehsize);
  }
}

const scratchByWidth = new Map<number, BeamScratch>();
function beamScratch(width: number): BeamScratch {
  let s = scratchByWidth.get(width);
  if (!s) {
    s = new BeamScratch(width);
    scratchByWidth.set(width, s);
  }
  return s;
}

const evalScratch = new Scratch();
export const NO_GARBAGE = new Int32Array(MAX_DEPTH);
export const GPERM = Int8Array.from([0, 5, 1, 4, 2, 3]);

/** Beam expansion from ply startD up to endD (exclusive), from the nodes in `start` (nCur of them). */
function beamSteps(start: Layer, nCur: number, pairs: Int8Array, startD: number, endD: number, width: number,
  wts: Float64Array, ncolors: number, out: BeamOut, gdrop: Int32Array, gperm: ArrayLike<number>,
  front: Frontier | null): number {
  const S = beamScratch(width);
  const sc = evalScratch;
  const { grp, mark, fall, info } = sc;
  const pot = new Int32Array(N_POT);
  let cur = S.cur;
  let nxt = S.nxt;
  // copy the start nodes into the scratch layer
  if (start !== cur) {
    cur.boards.set(start.boards.subarray(0, nCur * WH));
    cur.first.set(start.first.subarray(0, nCur));
    cur.acc.set(start.acc.subarray(0, nCur));
    cur.acb.set(start.acb.subarray(0, nCur));
    cur.path.set(start.path.subarray(0, nCur * MAX_DEPTH));
  }
  const hs0 = new Int32Array(W);
  const hs = new Int32Array(W);
  const legal = new Int8Array(22);
  const inBeam = new Int8Array(22);
  const seen = new Int8Array(22);
  const { cand, candVal, candPar, candMove, candAcc, candAcb, candPot, candHash, order, table, eHash, eIdx, eVal,
    ePot0, ePot1, ePot5, hsize, ehsize } = S;
  let expanded = 0;
  if (endD > MAX_DEPTH) endD = MAX_DEPTH;
  for (let d = startD; d < endD; d++) {
    if (nCur === 0) break;
    const ca = pairs[2 * d];
    const cc = pairs[2 * d + 1];
    inBeam.fill(0);
    if (d > 0) for (let i = 0; i < nCur; i++) inBeam[cur.first[i]] = 1;
    eHash.fill(0);
    let nCand = 0;
    for (let i = 0; i < nCur; i++) {
      const pb = cur.boards.subarray(i * WH, (i + 1) * WH);
      getHeights(pb, hs0);
      legalMoves(hs0, ca === cc, legal);
      for (let m = 0; m < 22; m++) {
        if (legal[m] === 0) continue;
        const co = nCand * WH;
        const cb = cand.subarray(co, co + WH);
        cb.set(pb);
        hs.set(hs0);
        place(cb, hs, MOVE_X[m], MOVE_ROT[m], ca, cc);
        const mx0 = MOVE_X[m];
        const mrot = MOVE_ROT[m];
        let mayPop = false;
        if (mrot === 0 || mrot === 2) {
          const hTop = hs[mx0];
          if (hTop >= 1 && hTop - 1 < VIS && groupSizeAt(cb, mx0, hTop - 1, grp) >= 4) mayPop = true;
          else if (hTop >= 2 && hTop - 2 < VIS && groupSizeAt(cb, mx0, hTop - 2, grp) >= 4) mayPop = true;
        } else {
          const mx1 = mrot === 1 ? mx0 + 1 : mx0 - 1;
          const h0 = hs[mx0] - 1;
          const h1 = hs[mx1] - 1;
          if (h0 >= 0 && h0 < VIS && groupSizeAt(cb, mx0, h0, grp) >= 4) mayPop = true;
          else if (h1 >= 0 && h1 < VIS && groupSizeAt(cb, mx1, h1, grp) >= 4) mayPop = true;
        }
        let s = 0;
        if (mayPop) s = resolveFast(cb, mark, grp, info, 0);
        else {
          info[0] = 0;
          info[1] = 0;
          info[2] = 0;
        }
        expanded++;
        const first = d === 0 ? m : cur.first[i];
        if (info[0] >= 2) {
          if (s > out.fire[first]) {
            out.fire[first] = s;
            out.fchain[first] = info[0];
            out.fdepth[first] = d;
            for (let k = 0; k < d; k++) out.fpath[first * MAX_DEPTH + k] = cur.path[i * MAX_DEPTH + k];
            out.fpath[first * MAX_DEPTH + d] = m;
            for (let k = d + 1; k < MAX_DEPTH; k++) out.fpath[first * MAX_DEPTH + k] = -1;
          }
          continue;
        }
        if (cb[2 * H + 11] !== 0) continue;
        let cleared = false;
        const poppedChain = info[0];
        let popPen = 0;
        if (poppedChain > 0) {
          getHeights(cb, hs);
          if (wts[25] > 0) {
            cleared = true;
            for (let x = 0; x < W; x++) if (hs[x] !== 0) cleared = false;
          }
          if (wts[10] <= 0 && poppedChain === 1 && !cleared && s <= 120) {
            let gBefore = 0;
            let gAfter = 0;
            for (let x = 0; x < W; x++) {
              for (let y = 0; y < VIS; y++) {
                if (pb[x * H + y] === GARBAGE) gBefore++;
                if (cb[x * H + y] === GARBAGE) gAfter++;
              }
            }
            if (gAfter >= gBefore) popPen = -350.0;
          }
        }
        const acc = cur.acc[i] + s;
        let dead = false;
        if (gdrop[d] > 0) {
          dropGarbage(cb, hs, gdrop[d], gperm, fall);
          getHeights(cb, hs);
          dead = cb[2 * H + 11] !== 0;
        }
        if (dead) {
          candVal[nCand] = DEAD_VAL;
          candHash[nCand] = 0;
          pot[0] = 0;
          pot[1] = 0;
          pot[5] = 0;
        } else {
          const hv = boardHash(cand, co);
          candHash[nCand] = hv;
          let eslot = hv % ehsize;
          let hit = false;
          let ev = 0;
          while (eHash[eslot] !== 0) {
            if (eHash[eslot] === hv && boardsEqual(cand, eIdx[eslot] * WH, cand, co)) {
              ev = eVal[eslot];
              pot[0] = ePot0[eslot];
              pot[1] = ePot1[eslot];
              pot[5] = ePot5[eslot];
              hit = true;
              break;
            }
            eslot = (eslot + 1) & (ehsize - 1);
          }
          if (!hit) {
            ev = evaluate(cb, hs, wts, ncolors, sc, pot);
            eHash[eslot] = hv;
            eIdx[eslot] = nCand;
            eVal[eslot] = ev;
            ePot0[eslot] = pot[0];
            ePot1[eslot] = pot[1];
            ePot5[eslot] = pot[5];
          }
          candVal[nCand] = ev + wts[10] * acc;
        }
        const acb = cur.acb[i] + (cleared ? wts[25] : 0) + popPen;
        if (!dead) candVal[nCand] += acb;
        candAcb[nCand] = acb;
        candPar[nCand] = i;
        candMove[nCand] = m;
        candAcc[nCand] = acc;
        candPot[nCand * 3] = pot[0];
        candPot[nCand * 3 + 1] = pot[1];
        candPot[nCand * 3 + 2] = pot[5];
        nCand++;
      }
    }
    if (nCand === 0) {
      if (d > 0) for (let fm = 0; fm < 22; fm++) if (inBeam[fm] !== 0) out.val[fm] = DEAD_VAL;
      nCur = 0;
      break;
    }
    const ord = order.subarray(0, nCand);
    for (let k = 0; k < nCand; k++) ord[k] = k;
    ord.sort((a, b) => candVal[b] - candVal[a]);
    table.fill(0);
    seen.fill(0);
    let worstSurv = 1e18;
    let nNew = 0;
    for (let oi = 0; oi < nCand; oi++) {
      const ci = ord[oi];
      const par = candPar[ci];
      const m = candMove[ci];
      const first = d === 0 ? m : cur.first[par];
      if (seen[first] === 0) {
        seen[first] = 1;
        out.val[first] = candVal[ci];
        if (candVal[ci] < worstSurv) worstSurv = candVal[ci];
        out.pot[first * 3] = candPot[ci * 3];
        out.pot[first * 3 + 1] = candPot[ci * 3 + 1];
        out.pot[first * 3 + 2] = candPot[ci * 3 + 2];
        for (let k = 0; k < d; k++) out.path[first * MAX_DEPTH + k] = cur.path[par * MAX_DEPTH + k];
        out.path[first * MAX_DEPTH + d] = m;
      }
      if (nNew >= width || candVal[ci] <= DEAD_VAL) continue;
      const hv = candHash[ci];
      let slot = hv % hsize;
      let dup = false;
      while (table[slot] !== 0) {
        if (table[slot] === hv) {
          dup = true;
          break;
        }
        slot = (slot + 1) & (hsize - 1);
      }
      if (dup) continue;
      table[slot] = hv;
      nxt.boards.set(cand.subarray(ci * WH, (ci + 1) * WH), nNew * WH);
      nxt.first[nNew] = first;
      nxt.acc[nNew] = candAcc[ci];
      nxt.acb[nNew] = candAcb[ci];
      for (let k = 0; k < d; k++) nxt.path[nNew * MAX_DEPTH + k] = cur.path[par * MAX_DEPTH + k];
      nxt.path[nNew * MAX_DEPTH + d] = m;
      for (let k = d + 1; k < MAX_DEPTH; k++) nxt.path[nNew * MAX_DEPTH + k] = -1;
      nNew++;
    }
    if (d > 0) {
      for (let fm = 0; fm < 22; fm++) {
        if (seen[fm] === 0) {
          if (inBeam[fm] !== 0) out.val[fm] = DEAD_VAL;
          else if (worstSurv < 1e17 && out.val[fm] > DEAD_VAL && out.val[fm] >= worstSurv) out.val[fm] = worstSurv - 1;
        }
      }
    }
    const t = cur;
    cur = nxt;
    nxt = t;
    nCur = nNew;
  }
  // keep the scratch layers in a consistent order for the next call
  S.cur = cur;
  S.nxt = nxt;
  if (front !== null) {
    const L = front.layer;
    L.boards.set(cur.boards.subarray(0, nCur * WH));
    L.first.set(cur.first.subarray(0, nCur));
    L.acc.set(cur.acc.subarray(0, nCur));
    L.acb.set(cur.acb.subarray(0, nCur));
    L.path.set(cur.path.subarray(0, nCur * MAX_DEPTH));
    front.n = nCur;
  }
  return expanded;
}

function rootLayer(width: number, board: Board): Layer {
  const S = beamScratch(width);
  const L = S.cur;
  L.boards.set(board, 0);
  L.first[0] = 0;
  L.acc[0] = 0;
  L.acb[0] = 0;
  L.path.subarray(0, MAX_DEPTH).fill(-1);
  return L;
}

/** Beam search over a pair sequence (pairs = flat [a0, c0, a1, c1, ...]), results per first move. A path ends
 * when it fires a chain of 2+; single pops are banked. gdrop[d] garbage falls after ply d (see search_core.py). */
export function beamSearch(board: Board, pairs: Int8Array, depth: number, width: number, wts: Float64Array,
  ncolors: number, out: BeamOut, gdrop: Int32Array = NO_GARBAGE, gperm: ArrayLike<number> = GPERM): number {
  out.reset();
  const L = rootLayer(width, board);
  return beamSteps(L, 1, pairs, 0, depth, width, wts, ncolors, out, gdrop, gperm, null);
}

/** beamSearch for `depth` visible plies, exporting the frontier for beamResume. */
export function beamPrefix(board: Board, pairs: Int8Array, depth: number, wts: Float64Array, ncolors: number,
  front: Frontier, gdrop: Int32Array = NO_GARBAGE, gperm: ArrayLike<number> = GPERM): number {
  front.beam.reset();
  front.depth = depth;
  const L = rootLayer(front.width, board);
  return beamSteps(L, 1, pairs, 0, depth, front.width, wts, ncolors, front.beam, gdrop, gperm, front);
}

/** Resume a beam search from a prefix frontier at ply startD through endD. */
export function beamResume(front: Frontier, pairs: Int8Array, startD: number, endD: number, width: number,
  wts: Float64Array, ncolors: number, out: BeamOut, gdrop: Int32Array = NO_GARBAGE,
  gperm: ArrayLike<number> = GPERM): number {
  out.copyFrom(front.beam);
  return beamSteps(front.layer, front.n, pairs, startD, endD, width, wts, ncolors, out, gdrop, gperm, null);
}

/** Play a sequence of moves (path[d] for pair d, -1 ends it) and write the settled board. */
export function replayPath(board: Board, pairs: Int8Array, path: ArrayLike<number>, out: Board): number {
  const hs = new Int32Array(W);
  const s = evalScratch;
  out.set(board);
  let n = 0;
  const np = pairs.length / 2;
  for (let d = 0; d < np; d++) {
    const m = path[d];
    if (m === undefined || m < 0) break;
    getHeights(out, hs);
    place(out, hs, MOVE_X[m], MOVE_ROT[m], pairs[2 * d], pairs[2 * d + 1]);
    resolve(out, s.mark, s.fall, s.info, 0);
    n++;
  }
  return n;
}

/** For every pair type (a <= c), the best chain any legal placement of that pair fires: outScore[a*6+c],
 * outChain[a*6+c]. */
export function pairFires(board: Board, ncolors: number, outScore: Int32Array, outChain: Int32Array) {
  const hs0 = new Int32Array(W);
  const hs = new Int32Array(W);
  const wb = newBoard();
  const legal = new Int8Array(22);
  const s = evalScratch;
  getHeights(board, hs0);
  for (let a = 1; a <= ncolors; a++) {
    for (let c = a; c <= ncolors; c++) {
      let best = 0;
      let bc = 0;
      legalMoves(hs0, a === c, legal);
      for (let m = 0; m < 22; m++) {
        if (legal[m] === 0) continue;
        hs.set(hs0);
        wb.set(board);
        place(wb, hs, MOVE_X[m], MOVE_ROT[m], a, c);
        const sc = resolve(wb, s.mark, s.fall, s.info, 0);
        if (sc > best) {
          best = sc;
          bc = s.info[0];
        }
      }
      outScore[a * 6 + c] = best;
      outChain[a * 6 + c] = bc;
    }
  }
}

/** Garbage falling after each of the next placements (array for beamSearch). */
export function garbageSchedule(ready: number, incoming: number, etaFrames: number, moveFrames: number, maxDrop: number,
  depth = MAX_DEPTH): Int32Array {
  const g = new Int32Array(MAX_DEPTH);
  ready = Math.max(0, Math.trunc(ready));
  let rest = Math.max(0, Math.trunc(incoming) - ready);
  const land = rest > 0 ? Math.floor(Math.trunc(etaFrames) / Math.max(1, Math.trunc(moveFrames))) : 0;
  for (let d = 0; d < Math.min(depth, MAX_DEPTH); d++) {
    if (d >= land && rest > 0) {
      ready += rest;
      rest = 0;
    }
    const n = Math.min(ready, maxDrop);
    g[d] = n;
    ready -= n;
  }
  return g;
}
