// @ts-nocheck (AssemblyScript, not TypeScript)
/** Puyo search kernel (AssemblyScript, compiled to WebAssembly by tools/build_kernel.mjs): chains, the evaluation and
 * the beam search. Port of the desktop's chainbot/ai/bits.py and search_core.py; the rules in src/puyo/rules.ts stay
 * the reference and the tests compare the two.
 *
 * A field is three 128-bit words, one per bit of the cells' values (0 empty, 1-5 the colours, 6 garbage): lane x holds
 * column x, 16 bits per column, row 0 in the lowest bit. So one operation works on the whole field: one row up is a
 * shift by 1 (it cannot leave the column), one column to the right moves every lane by one. */

const W: i32 = 6;
const H: i32 = 13;
const VIS: i32 = 12;
export const MAX_DEPTH: i32 = 24;
const DEAD_VAL: f64 = -60000.0;

// ----------------------------------------------------------------------------- tables
const MOVE_X: usize = memory.data<i8>([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 0, 1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
const MOVE_ROT: usize = memory.data<i8>([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3]);
const CHAIN_POWER: usize = memory.data<i32>([
  0, 8, 16, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 480, 512, 544, 576, 608, 640, 672,
]);
const COLOR_BONUS: usize = memory.data<i32>([0, 0, 3, 6, 12, 24]);
const GROUP_BONUS: usize = memory.data<i32>([0, 0, 0, 0, 0, 2, 3, 4, 5, 6, 7, 10]);
/** One blob in column x, row y (16 rows per column, the ones above the field are empty): 16 bytes each. */
const CELL: usize = memory.data(6 * 16 * 16, 16);
/** The cells next to one / two blobs dropped at row y of column x: 32 bytes each. */
const AROUND: usize = memory.data(6 * 16 * 32, 16);
/** All ones for every set bit k of colour c: 3 masks of 16 bytes per colour. */
const COLOUR_BITS: usize = memory.data(8 * 48, 16);
const MAX_K: i32 = 24;
const EXP_RHO: usize = memory.data(6 * (MAX_K + 1) * 8, 16);
const EXP_W: usize = memory.data(6 * (MAX_K + 1) * 6 * 8, 16);

// ----------------------------------------------------------------------------- what the caller fills in and reads
export const WTS: usize = memory.data(37 * 8, 16);
export const BOARD: usize = memory.data(80, 16); // int8 [6][13]
export const PAIRS: usize = memory.data(64, 16); // int8 [24][2]
export const GDROP: usize = memory.data(24 * 4, 16); // int32
export const GPERM: usize = memory.data(16, 16); // int8 [6]
export const POT: usize = memory.data(8 * 4, 16); // int32: score, chain, blobs needed, column, colour, judged, links, forms
/** Results of a search per first move: val f64[22], fire, fchain, fdepth i32[22], pot i32[22][3], path, fpath i8[22][24]. */
const OUT_SIZE: usize = 1760;
export const OUT: usize = memory.data(1760, 16);
const PRE: usize = memory.data(1760, 16);
const O_VAL: usize = 0;
const O_FIRE: usize = 176;
const O_FCHAIN: usize = 264;
const O_FDEPTH: usize = 352;
const O_POT: usize = 440;
const O_PATH: usize = 704;
const O_FPATH: usize = 1232;
/** root(): legal i8[22], flags i8[22], score i32[22], chain i32[22], eval f64[22], pot i32[22][3], boards i8[22][78]. */
export const R_LEGAL: usize = memory.data(32, 16);
export const R_FLAGS: usize = memory.data(32, 16);
export const R_SCORE: usize = memory.data(88, 16);
export const R_CHAIN: usize = memory.data(88, 16);
export const R_EVAL: usize = memory.data(176, 16);
export const R_POT: usize = memory.data(264, 16);
export const R_BOARDS: usize = memory.data(22 * 78, 16);
/** pairFires(): best score and chain length per pair of colours, i32[6][6] each. */
export const FIRE_SCORE: usize = memory.data(144, 16);
export const FIRE_CHAIN: usize = memory.data(144, 16);

// scratch
const HS: usize = memory.data(16, 16); // heights, u16 [8]
const HS0: usize = memory.data(16, 16);
const LEGAL: usize = memory.data(32, 16);
const PC: usize = memory.data(64, 16); // what one / two blobs of each colour would fire, i32 [16]
const VALS: usize = memory.data(64, 16);
const CELLS: usize = memory.data(8 * 16, 16); // visible cells of each colour
const IB: usize = memory.data(80, 16); // int8 [6][13]
const IN_BEAM: usize = memory.data(32, 16);
const BEST: usize = memory.data(88, 16);
const TMP: usize = memory.data(48, 16); // a field
const TMP2: usize = memory.data(48, 16);

let gChain: i32 = 0; // second and third result of run()
let gPopped: i32 = 0;
let gBestPop: i32 = 0;
let gLines: usize = 0;

// form templates: kind, letters, cells i32, weight f64 (24 bytes), then all cells and 8 letters (16 bytes each)
const FORM_SIZE: usize = 24 + 8 + 9 * 16;
let forms: usize = 0;
let nForms: i32 = 0;
const FORM_FROM: usize = memory.data(4 * 64, 16); // first template of each kind

// ----------------------------------------------------------------------------- one field
@inline
function zero(): v128 {
  return i64x2(0, 0);
}

/** Every column takes the cells of the column to its left / right. */
@inline
function fromLeft(a: v128): v128 {
  return v128.shuffle<u16>(zero(), a, 7, 8, 9, 10, 11, 12, 13, 14);
}

@inline
function fromRight(a: v128): v128 {
  return v128.shuffle<u16>(a, zero(), 1, 2, 3, 4, 5, 6, 7, 8);
}

@inline
function up(a: v128): v128 {
  return i16x8.shl(a, 1);
}

@inline
function down(a: v128): v128 {
  return i16x8.shr_u(a, 1);
}

@inline
function or3(a: v128, b: v128, c: v128): v128 {
  return v128.or(v128.or(a, b), c);
}

@inline
function neighbours(a: v128): v128 {
  return v128.or(v128.or(up(a), down(a)), v128.or(fromLeft(a), fromRight(a)));
}

@inline
function count(a: v128): i32 {
  return <i32>(popcnt<u64>(i64x2.extract_lane(a, 0)) + popcnt<u64>(i64x2.extract_lane(a, 1)));
}

@inline
function visible(): v128 {
  return i64x2(0x0fff0fff0fff0fff, 0x0fff0fff);
}

/** Column heights of a settled field (its occupied cells), u16 lanes. */
@inline
function heights(occ: v128): v128 {
  return i16x8.extadd_pairwise_i8x16_u(i8x16.popcnt(occ));
}

/** The cells of colour c. */
function colour(a0: v128, a1: v128, a2: v128, c: i32): v128 {
  if (c == 1) return v128.andnot(a0, v128.or(a1, a2));
  if (c == 2) return v128.andnot(a1, v128.or(a0, a2));
  if (c == 3) return v128.andnot(v128.and(a0, a1), a2);
  if (c == 4) return v128.andnot(a2, v128.or(a0, a1));
  return v128.andnot(v128.and(a0, a2), a1);
}

/** Group bonus of popping cells of one colour that may hold several groups. */
function splitBonus(s: v128): i32 {
  let gb = 0;
  while (v128.any_true(s)) {
    let lo = i64x2.extract_lane(s, 0);
    let g: v128;
    if (lo != 0) g = i64x2(lo & -lo, 0);
    else {
      lo = i64x2.extract_lane(s, 1);
      g = i64x2(0, lo & -lo);
    }
    while (true) {
      const n = v128.or(g, v128.and(neighbours(g), s));
      if (!v128.any_true(v128.xor(n, g))) break;
      g = n;
    }
    const n = count(g);
    gb += load<i32>(GROUP_BONUS + ((n < 11 ? n : 11) << 2));
    s = v128.andnot(s, g);
  }
  return gb;
}

/** Take the cells q off the field, let everything above them fall and run the chain from link `start` on. Returns the
 * score; gChain is the chain length reached, gPopped the blobs popped. The settled field goes to dst unless that is 0. */
function run(a0: v128, a1: v128, a2: v128, q: v128, start: i32, dst: usize): i32 {
  const one = i16x8.splat(1);
  const vis = visible();
  let n = start;
  let total = 0;
  let popped = 0;
  while (true) {
    // the lowest cell to go in every column at once: keep what lies below it, shift the rest down by one
    while (v128.any_true(q)) {
      const keep = i16x8.sub(v128.and(q, i16x8.neg(q)), one);
      a0 = v128.bitselect(a0, down(a0), keep);
      a1 = v128.bitselect(a1, down(a1), keep);
      a2 = v128.bitselect(a2, down(a2), keep);
      q = v128.andnot(down(q), keep);
    }
    // which visible blobs have their own colour below (u), above (d), to the left (r), to the right (l)
    const ca = v128.and(v128.andnot(or3(a0, a1, a2), v128.and(a1, a2)), vis);
    const u = v128.andnot(v128.and(ca, up(ca)), or3(v128.xor(a0, up(a0)), v128.xor(a1, up(a1)), v128.xor(a2, up(a2))));
    const r = v128.andnot(
      v128.and(ca, fromLeft(ca)),
      or3(v128.xor(a0, fromLeft(a0)), v128.xor(a1, fromLeft(a1)), v128.xor(a2, fromLeft(a2))),
    );
    const d = down(u);
    const l = fromRight(r);
    // In a group of four or more either a blob has three neighbours or two neighbouring blobs have two each; every other
    // blob of the group touches one of those. So three passes find all popping blobs, without a flood fill
    const va = v128.and(u, d);
    const vo = v128.or(u, d);
    const ha = v128.and(r, l);
    const ho = v128.or(r, l);
    const two = or3(va, ha, v128.and(vo, ho));
    if (!v128.any_true(two)) break;
    q = v128.or(v128.and(va, ho), v128.and(ha, vo));
    q = v128.or(q, v128.and(two, linked(two, u, d, r, l)));
    if (!v128.any_true(q)) break;
    q = v128.or(q, linked(q, u, d, r, l));
    const cnt = count(q);
    let bonus: i32;
    if (cnt < 8) bonus = load<i32>(GROUP_BONUS + (<usize>cnt << 2)); // a single group
    else {
      bonus = 0;
      let ncol = 0;
      for (let c = 1; c < 6; c++) {
        const s = v128.and(q, colour(a0, a1, a2, c));
        const k = count(s);
        if (k) {
          ncol++;
          bonus += k < 8 ? load<i32>(GROUP_BONUS + (<usize>k << 2)) : splitBonus(s);
        }
      }
      bonus += load<i32>(COLOR_BONUS + (<usize>ncol << 2));
    }
    n++;
    popped += cnt;
    bonus += load<i32>(CHAIN_POWER + ((n < 25 ? n - 1 : 23) << 2));
    if (bonus < 1) bonus = 1;
    else if (bonus > 999) bonus = 999;
    total += 10 * cnt * bonus;
    const g = v128.and(v128.and(a1, a2), vis);
    if (v128.any_true(g)) q = v128.or(q, v128.and(neighbours(q), g));
  }
  if (dst) {
    v128.store(dst, a0);
    v128.store(dst, a1, 16);
    v128.store(dst, a2, 32);
  }
  gChain = n;
  gPopped = popped;
  return total;
}

/** The blobs linked to one of the cells t. */
@inline
function linked(t: v128, u: v128, d: v128, r: v128, l: v128): v128 {
  return v128.or(
    v128.or(v128.and(up(t), u), v128.and(down(t), d)),
    v128.or(v128.and(fromLeft(t), r), v128.and(fromRight(t), l)),
  );
}

/** int8 [6][13] field -> planes at p. */
function fromBoard(b: usize, p: usize): void {
  memory.fill(p, 0, 48);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      const c = <i32>load<i8>(b + x * H + y);
      for (let k = 0; k < 3; k++) {
        if ((c >> k) & 1) {
          const a = p + k * 16 + x * 2;
          store<u16>(a, load<u16>(a) | <u16>(<u32>1 << y));
        }
      }
    }
  }
}

function toBoard(p: usize, b: usize): void {
  for (let x = 0; x < W; x++) {
    const c0 = <i32>load<u16>(p + x * 2);
    const c1 = <i32>load<u16>(p + x * 2, 16);
    const c2 = <i32>load<u16>(p + x * 2, 32);
    for (let y = 0; y < H; y++) {
      store<i8>(b + x * H + y, <i8>(((c0 >> y) & 1) | (((c1 >> y) & 1) << 1) | (((c2 >> y) & 1) << 2)));
    }
  }
}

/** Fill LEGAL[22] with 1 for every placement the pair can certainly reach (heights at hs). Returns the count. */
function legalMoves(hs: usize, same: bool): i32 {
  v128.store(LEGAL, zero());
  v128.store(LEGAL, zero(), 16);
  if (load<u16>(hs, 4) > 11) return 0;
  let lo = 2;
  while (lo > 0 && load<u16>(hs + (lo - 1) * 2) <= 11) lo--;
  let hi = 2;
  while (hi < W - 1 && load<u16>(hs + (hi + 1) * 2) <= 11) hi++;
  let n = 0;
  for (let x = lo; x <= hi; x++) {
    store<u8>(LEGAL + x, 1);
    n++;
    if (!same) {
      store<u8>(LEGAL + x, 1, 11);
      n++;
    }
    if (x + 1 <= hi) {
      store<u8>(LEGAL + x, 1, 6);
      n++;
      if (!same) {
        store<u8>(LEGAL + x, 1, 17); // partner left of axis column x + 1
        n++;
      }
    }
  }
  return n;
}

/** Where the two blobs of a placement land: v128 cells of the axis blob and of its partner. */
@inline
function axisCell(hs: usize, m: i32): v128 {
  const x = <i32>load<i8>(MOVE_X + m);
  const h = <i32>load<u16>(hs + x * 2) + (<i32>load<i8>(MOVE_ROT + m) == 2 ? 1 : 0);
  return v128.load(CELL + ((x * 16 + h) << 4));
}

@inline
function partnerCell(hs: usize, m: i32): v128 {
  let x = <i32>load<i8>(MOVE_X + m);
  const rot = <i32>load<i8>(MOVE_ROT + m);
  let up = 0;
  if (rot == 0) up = 1;
  else if (rot == 1) x++;
  else if (rot == 3) x--;
  return v128.load(CELL + ((x * 16 + <i32>load<u16>(hs + x * 2) + up) << 4));
}

/** n garbage falls on the field at p: full rows, then the rest into the columns listed first in GPERM. */
function putGarbage(p: usize, n: i32): void {
  const hs = heights(or3(v128.load(p), v128.load(p, 16), v128.load(p, 32)));
  v128.store(HS, hs);
  const rows = n / W;
  const rem = n % W;
  for (let i = 0; i < W; i++) {
    const x = <i32>load<i8>(GPERM + i);
    const h = <i32>load<u16>(HS + x * 2);
    let t = h + rows + (i < rem ? 1 : 0);
    if (t > H) t = H;
    if (t > h) {
      const cells = <u16>((<i32>1 << t) - (<i32>1 << h));
      store<u16>(p + x * 2, load<u16>(p + x * 2, 16) | cells, 16); // garbage is 6: the second and the third bit
      store<u16>(p + x * 2, load<u16>(p + x * 2, 32) | cells, 32);
    }
  }
}

// ----------------------------------------------------------------------------- the evaluation
/** The groups of one colour (cells va) that the cells s belong to. No larger group than three stands on a settled
 * field, so two steps reach all of it. */
@inline
function joined(s: v128, va: v128): v128 {
  s = v128.or(s, v128.and(neighbours(s), va));
  return v128.or(s, v128.and(neighbours(s), va));
}

/** The biggest chain that one or two blobs of one colour dropped into a reachable column would start; heights in HS.
 * Fills POT[0..4] and PC, returns the score discounted by the blobs still missing; gBestPop = the blobs it pops. */
function potential(a0: v128, a1: v128, a2: v128, nc: i32): f64 {
  const z = zero();
  v128.store(POT, z);
  store<i32>(POT, 0, 16);
  v128.store(PC, z);
  v128.store(PC, z, 16);
  v128.store(PC, z, 32);
  v128.store(PC, z, 48);
  gBestPop = 0;
  if (load<u16>(HS, 4) > 11) return 0.0;
  let bestV = 0.0;
  let bestPop = 0;
  let lo = 2;
  while (lo > 0 && load<u16>(HS + (lo - 1) * 2) <= 11) lo--;
  let hi = 2;
  while (hi < W - 1 && load<u16>(HS + (hi + 1) * 2) <= 11) hi++;
  const vis = visible();
  for (let c = 1; c <= nc; c++) v128.store(CELLS + (<usize>c << 4), v128.and(colour(a0, a1, a2, c), vis));
  const g = v128.and(v128.and(a1, a2), vis);
  const hasG = v128.any_true(g);
  for (let x = lo; x <= hi; x++) {
    const h = <i32>load<u16>(HS + x * 2);
    const at = AROUND + ((x * 16 + h) << 5);
    const n1 = v128.load(at);
    const n2 = v128.load(at, 16);
    for (let c = 1; c <= nc; c++) {
      const va = v128.load(CELLS + (<usize>c << 4));
      let s = v128.and(n2, va);
      if (!v128.any_true(s)) continue;
      let k = 1;
      const t = joined(v128.and(n1, va), va);
      let n = count(t) + 1;
      if (n < 4) {
        if (h + 1 >= VIS) continue;
        k = 2;
        s = joined(s, va);
        n = count(s) + 2;
        if (n < 4) continue;
      } else s = t;
      // the first link is known: take its blobs off the field (the dropped ones were never put there)
      if (hasG) s = v128.or(s, v128.and(v128.or(neighbours(s), k == 1 ? n1 : n2), g));
      let pts = run(a0, a1, a2, s, 1, 0);
      const gb = load<i32>(GROUP_BONUS + ((n < 11 ? n : 11) << 2));
      pts += 10 * n * (gb > 1 ? gb : 1);
      const at = PC + (((k - 1) * 8 + c) << 2);
      if (pts > load<i32>(at)) store<i32>(at, pts);
      const v = k == 1 ? <f64>pts : <f64>pts * 0.8;
      if (v > bestV) {
        bestV = v;
        bestPop = gPopped + n;
        store<i32>(POT, pts);
        store<i32>(POT, gChain, 4);
        store<i32>(POT, k, 8);
        store<i32>(POT, x, 12);
        store<i32>(POT, c, 16);
      }
    }
  }
  gBestPop = bestPop;
  return bestV;
}

/** Expected value of the best chain that k random blobs (the unseen pairs still to come before the field is full) have
 * the colour for. */
function expectedFire(n: i32, w2: f64, k: f64): f64 {
  const ki = <i32>k;
  const tbl = n >= 1 && n <= 5 && ki >= 1 && ki <= MAX_K && k == <f64>ki;
  let rho: f64;
  if (tbl) rho = load<f64>(EXP_RHO + ((n * (MAX_K + 1) + ki) << 3));
  else {
    const fn = <f64>n;
    const miss = Math.pow((fn - 1.0) / fn, k);
    const p1 = 1.0 - miss;
    const p2 = p1 - k * (1.0 / fn) * Math.pow((fn - 1.0) / fn, k - 1.0);
    rho = p2 > 0.0 ? p2 / p1 : 0.0;
  }
  for (let c = 1; c <= n; c++) {
    const v1 = <f64>load<i32>(PC + (c << 2));
    const v2 = w2 * rho * <f64>load<i32>(PC + (c << 2), 32);
    let v = v1 > v2 ? v1 : v2;
    let j = c - 2; // insertion sort, largest first
    while (j >= 0 && load<f64>(VALS + (j << 3)) < v) {
      store<f64>(VALS + (j << 3), load<f64>(VALS + (j << 3)), 8);
      j--;
    }
    store<f64>(VALS + (j << 3), v, 8);
  }
  let e = 0.0;
  if (tbl) {
    const w = EXP_W + (((n * (MAX_K + 1) + ki) * 6) << 3);
    for (let i = 0; i < n; i++) e += load<f64>(VALS + (i << 3)) * load<f64>(w + (i << 3));
  } else {
    let prev = 1.0;
    for (let i = 0; i < n; i++) {
      const q = Math.pow((<f64>n - <f64>i - 1.0) / <f64>n, k);
      e += load<f64>(VALS + (i << 3)) * (prev - q);
      prev = q;
    }
  }
  return e;
}

/** Best score of the templates of one kind: 0 corner form (GTR), 1 stairs and sandwiches, 2 + k opener k. */
function formScore(a0: v128, a1: v128, a2: v128, kind: i32): f64 {
  const g = v128.and(a1, a2);
  const occ = or3(a0, a1, a2);
  let best = 0.0;
  const to = load<i32>(FORM_FROM + (kind << 2), 4);
  for (let t = load<i32>(FORM_FROM + (kind << 2)); t < to; t++) {
    const f = forms + <usize>t * FORM_SIZE;
    if (v128.any_true(v128.and(g, v128.load(f, 32)))) continue;
    let used = 0;
    let filled = 0;
    let ok = true;
    const letters = load<i32>(f, 4);
    for (let i = 0; i < letters; i++) {
      const la = v128.and(occ, v128.load(f + (<usize>i << 4), 48));
      if (!v128.any_true(la)) continue;
      // one colour: every bit of the value is set in all cells or in none
      let col = 0;
      const x0 = v128.and(a0, la);
      if (v128.any_true(x0)) {
        if (v128.any_true(v128.xor(x0, la))) ok = false;
        col = 1;
      }
      const x1 = v128.and(a1, la);
      if (v128.any_true(x1)) {
        if (v128.any_true(v128.xor(x1, la))) ok = false;
        col |= 2;
      }
      const x2 = v128.and(a2, la);
      if (v128.any_true(x2)) {
        if (v128.any_true(v128.xor(x2, la))) ok = false;
        col |= 4;
      }
      if (!ok || (used >> col) & 1) {
        ok = false;
        break;
      }
      used |= 1 << col;
      filled += count(la);
    }
    if (ok && filled > 1) {
      // openers: every right cell counts, from the first ones
      const w = load<f64>(f, 16);
      const s = kind >= 2 ? w * <f64>filled : (w * <f64>filled * <f64>filled) / <f64>load<i32>(f, 8);
      if (s > best) best = s;
    }
  }
  return best;
}

/** 1.0 if one blob dropped somewhere would clear the whole field, 0.6 if two of a colour would, else 0. */
function allClearReach(a0: v128, a1: v128, a2: v128, nc: i32): f64 {
  let best = 0.0;
  for (let x = 0; x < W; x++) {
    const h = <i32>load<u16>(HS + x * 2);
    if (h >= VIS - 1) continue;
    const at = CELL + ((x * 16 + h) << 4);
    const c1 = v128.load(at);
    const c2 = v128.or(c1, v128.load(at, 16));
    for (let c = 1; c <= nc; c++) {
      const cb = COLOUR_BITS + c * 48;
      for (let k = 1; k < 3; k++) {
        const cells = k == 1 ? c1 : c2;
        run(
          v128.or(a0, v128.and(cells, v128.load(cb))),
          v128.or(a1, v128.and(cells, v128.load(cb, 16))),
          v128.or(a2, v128.and(cells, v128.load(cb, 32))),
          zero(), 0, TMP,
        );
        if (gChain == 0) continue;
        if (!v128.any_true(or3(v128.load(TMP), v128.load(TMP, 16), v128.load(TMP, 32)))) {
          const v = k == 1 ? 1.0 : 0.6;
          if (v > best) best = v;
        }
        break;
      }
    }
  }
  return best;
}
/** Chain links that are built but not yet connected: a blob on a short run of another colour that would land beside or
 * on its own colour once that run pops (stairs, sandwiches). Field in IB, heights in HS. */
function latentLinks(): f64 {
  let tot = 0.0;
  for (let x = 0; x < W; x++) {
    let h = <i32>load<u16>(HS + x * 2);
    if (h > VIS) h = VIS;
    const col = IB + x * H;
    for (let y = 1; y < h; y++) {
      const k = load<i8>(col + y);
      const a = load<i8>(col + y - 1);
      if (k == a || k == 6 || a == 6) continue;
      let ys = y - 1;
      while (ys > 0 && load<i8>(col + ys - 1) == a) ys--;
      if (y - ys > 3) continue;
      let ku = 1;
      while (y + ku < h && load<i8>(col + y + ku) == k) ku++;
      let n = 0;
      let yy = ys - 1;
      while (yy >= 0 && load<i8>(col + yy) == k) { // lands on its own colour: sandwich
        n++;
        yy--;
      }
      const top = y < ys + ku ? y : ys + ku;
      for (let dx = -1; dx < 2; dx += 2) { // lands beside its own colour: stairs
        const nx = x + dx;
        if (nx < 0 || nx >= W) continue;
        const nb = IB + nx * H;
        for (yy = ys; yy < top; yy++) {
          if (load<i8>(nb + yy) == k) {
            let lo = yy;
            while (lo > 0 && load<i8>(nb + lo - 1) == k) lo--;
            let hi = yy;
            while (hi + 1 < VIS && load<i8>(nb + hi + 1) == k) hi++;
            n += hi - lo + 1;
            break;
          }
        }
      }
      if (n == 0) continue;
      const size = ku + n;
      let v = size >= 4 ? 1.0 : size == 3 ? 0.6 : 0.3;
      let na = y - ys; // the run that has to pop first
      for (let dx = -1; dx < 2; dx += 2) {
        const nx = x + dx;
        if (nx < 0 || nx >= W) continue;
        for (yy = ys; yy < y; yy++) if (load<i8>(IB + nx * H + yy) == a) na++;
      }
      if (na < 2) v *= 0.7;
      tot += v;
    }
  }
  return tot;
}

@inline
function w(i: i32): f64 {
  return load<f64>(WTS + (i << 3));
}

@inline
function absi(a: i32): i32 {
  return a < 0 ? -a : a;
}

/** Static value of a settled field, in score points: a weighted sum of features, the chain waiting on the field first.
 * What each weight is for: chainbot/ai/search_core.py, default_weights (desktop app). */
function evaluate(a0: v128, a1: v128, a2: v128, nc: i32): f64 {
  v128.store(HS, heights(or3(a0, a1, a2)));
  const h0 = <i32>load<u16>(HS);
  const h1 = <i32>load<u16>(HS, 2);
  const h2 = <i32>load<u16>(HS, 4);
  const h3 = <i32>load<u16>(HS, 6);
  const h4 = <i32>load<u16>(HS, 8);
  const h5 = <i32>load<u16>(HS, 10);
  potential(a0, a1, a2, nc);
  const bestPop = gBestPop;
  const p0 = load<i32>(POT);
  const p1 = load<i32>(POT, 4);
  // blobs the potential chain pops beyond four per link: fat links and double pops spend blobs that could have been
  // further links
  let waste = bestPop - 4 * p1;
  if (waste < 0) waste = 0;
  let main = <f64>p0 * (load<i32>(POT, 8) <= 1 ? 1.0 : w(1));
  store<i32>(POT, 0, 24);
  store<i32>(POT, 0, 28);
  if (w(11) > 0.0 && p0 > 0) {
    // How many more pairs fit before the field is full decides how much a trigger that waits for particular colours is
    // worth: with room to spare the right pair will come, on a full field only chains that many random pairs can start
    // are safe
    let free = 0;
    if (h2 <= 11) {
      free += 11 - h2;
      if (h1 <= 11) {
        free += 11 - h1;
        if (h0 <= 11) free += 11 - h0;
      }
    }
    if (h3 <= 11) {
      free += 11 - h3;
      if (h4 <= 11) {
        free += 11 - h4;
        if (h5 <= 11) free += 11 - h5;
      }
    }
    let k = <f64>free - w(16);
    if (k < 1.0) k = 1.0;
    if (k < 24.0) main = (1.0 - w(11)) * main + w(11) * expectedFire(nc, w(1), k);
  }
  store<i32>(POT, <i32>main, 20);
  const knee = w(17);
  if (knee > 0.0 && main > knee) main = knee * (1.0 + Math.log(main / knee));
  let v = w(0) * main + w(2) * <f64>p1 - w(24) * <f64>waste;
  const blobs = h0 + h1 + h2 + h3 + h4 + h5;
  const g = v128.and(a1, a2);
  if (p1 > 0) {
    if (w(30) != 0.0) v += w(30) * <f64>load<u16>(HS + load<i32>(POT, 12) * 2);
    if (w(36) != 0.0) v -= w(36) * <f64>(blobs - count(g) + load<i32>(POT, 8) - bestPop);
    if (w(33) != 0.0) {
      let s2 = 0.0;
      const own = load<i32>(POT, 16);
      for (let c = 1; c <= nc; c++) {
        if (c != own) {
          const e1 = <f64>load<i32>(PC + (c << 2));
          const e2 = w(1) * <f64>load<i32>(PC + (c << 2), 32);
          const e = e1 > e2 ? e1 : e2;
          if (e > s2) s2 = e;
        }
      }
      if (knee > 0.0 && s2 > knee) s2 = knee * (1.0 + Math.log(s2 / knee));
      v += w(33) * s2;
    }
  }
  // a small field that one trigger would clear completely: an all clear within reach
  if (w(25) > 0.0 && blobs > 0 && blobs <= 24) v += 0.5 * w(25) * allClearReach(a0, a1, a2, nc);
  if (w(12) > 0.0) {
    v128.store(TMP, a0);
    v128.store(TMP, a1, 16);
    v128.store(TMP, a2, 32);
    toBoard(TMP, IB);
    const ll = latentLinks();
    store<i32>(POT, <i32>(ll * 100.0), 24);
    v += w(12) * ll;
  }
  let ofade = 0.0;
  if (w(26) > 0.0 && w(27) >= 0.0) ofade = w(28) > 0.0 ? 1.0 - <f64>blobs / w(28) : 1.0;
  if (w(13) > 0.0 || w(19) > 0.0 || ofade > 0.0) {
    // templates of a family are scored only while its weight is on (they cost time)
    const f0 = w(13) > 0.0 ? formScore(a0, a1, a2, 0) : 0.0;
    const f1 = w(19) > 0.0 ? formScore(a0, a1, a2, 1) : 0.0;
    let fs = w(13) * f0 + w(19) * f1;
    if (ofade > 0.0) fs += w(26) * formScore(a0, a1, a2, 2 + <i32>w(27)) * ofade;
    if (w(20) > 0.0) { // forms matter most while the field is young
      const fade = 1.0 - <f64>blobs / w(20);
      fs = fade > 0.0 ? fs * fade : 0.0;
    }
    store<i32>(POT, <i32>(f0 * 100.0 + f1 * 100.0), 28);
    v += fs;
  }
  const vis = visible();
  const ca = v128.and(v128.andnot(or3(a0, a1, a2), g), vis);
  const u = v128.andnot(v128.and(ca, up(ca)), or3(v128.xor(a0, up(a0)), v128.xor(a1, up(a1)), v128.xor(a2, up(a2))));
  const r = v128.andnot(
    v128.and(ca, fromLeft(ca)),
    or3(v128.xor(a0, fromLeft(a0)), v128.xor(a1, fromLeft(a1)), v128.xor(a2, fromLeft(a2))),
  );
  if (w(29) != 0.0) {
    // a cell with two neighbours is the middle of a group of three (no larger group is standing)
    const d = down(u);
    const l = fromRight(r);
    v += w(29) * <f64>count(or3(v128.and(u, d), v128.and(r, l), v128.and(v128.or(u, d), v128.or(r, l))));
  }
  v += w(3) * <f64>(count(u) + count(r)) - w(6) * <f64>count(v128.and(g, vis));
  let mx = h0 > h1 ? h0 : h1;
  if (h2 > mx) mx = h2;
  if (h3 > mx) mx = h3;
  if (h4 > mx) mx = h4;
  if (h5 > mx) mx = h5;
  v -= w(4) * <f64>(absi(h0 - h1) + absi(h1 - h2) + absi(h2 - h3) + absi(h3 - h4) + absi(h4 - h5));
  const over = h2 - 7;
  if (over > 0) v -= w(5) * <f64>over * <f64>over;
  if (mx > 10) v -= w(7) * <f64>(mx - 10);
  const w8 = w(8);
  if (h1 - h0 > 2) v -= w8 * <f64>(h1 - h0 - 2);
  let dep = (h0 < h2 ? h0 : h2) - h1;
  if (dep > 2) v -= w8 * <f64>(dep - 2);
  dep = (h1 < h3 ? h1 : h3) - h2;
  if (dep > 2) v -= w8 * <f64>(dep - 2);
  dep = (h2 < h4 ? h2 : h4) - h3;
  if (dep > 2) v -= w8 * <f64>(dep - 2);
  dep = (h3 < h5 ? h3 : h5) - h4;
  if (dep > 2) v -= w8 * <f64>(dep - 2);
  if (h4 - h5 > 2) v -= w8 * <f64>(h4 - h5 - 2);
  v += w(9) * <f64>(h0 + h5 - (h2 + h3));
  if (w(34) != 0.0) {
    const avg = <f64>blobs / 6.0;
    v -= w(34) * (Math.abs(<f64>h0 - avg - 1.0) + Math.abs(<f64>h1 - avg) + Math.abs(<f64>h2 - avg + 1.0)
      + Math.abs(<f64>h3 - avg + 1.0) + Math.abs(<f64>h4 - avg) + Math.abs(<f64>h5 - avg - 1.0));
  }
  return v;
}

// ----------------------------------------------------------------------------- the beam
// A line: planes 48, acb f64 @48, acc i32 @56, first i32 @60, path i8[24] @64
const LINE: usize = 96;
// A candidate: planes 48, hash u64 @48, ev f64 @56, acb f64 @64, acc i32 @72, parent i32 @76, pot i32 @80, @84, @88, move i32 @92
const CAND: usize = 96;
let room: i32 = 0; // the width the memory below is for
let front: usize = 0; // where a search over the visible pairs ended
let nFront: i32 = 0;
let lines0: usize = 0;
let lines1: usize = 0;
let cands: usize = 0;
let vals: usize = 0; // f64 per candidate
let sortv: usize = 0; // scratch copy of them
let order: usize = 0; // i32
let table: usize = 0; // u64: upper half of the hash and the candidate's number + 1
let tableSize: i32 = 0;

/** Room for beams of this width (memory only ever grows; the kept lines move along). */
function reserve(width: i32): void {
  if (width <= room) return;
  room = width;
  const n = <usize>width * 22;
  tableSize = 128;
  while (tableSize < 2 * <i32>n) tableSize <<= 1;
  const kept = front;
  front = heap.alloc(<usize>width * LINE);
  memory.copy(front, kept, <usize>nFront * LINE);
  lines0 = heap.alloc(<usize>width * LINE);
  lines1 = heap.alloc(<usize>width * LINE);
  cands = heap.alloc(n * CAND);
  vals = heap.alloc(n << 3);
  sortv = heap.alloc(n << 3);
  order = heap.alloc(n << 2);
  table = heap.alloc(<usize>tableSize << 3);
}

/** A threshold that at least min(n, k) of vals[:n] reach (quickselect on a copy). */
export function kthLargest(vals: usize, n: i32, k: i32, tmp: usize): f64 {
  if (n <= k) return -1e300;
  memory.copy(tmp, vals, <usize>n << 3);
  let lo = 0;
  let hi = n - 1;
  const kk = k - 1; // position in descending order
  while (lo < hi) {
    const a = load<f64>(tmp + (lo << 3));
    const b = load<f64>(tmp + (((lo + hi) >> 1) << 3));
    const c = load<f64>(tmp + (hi << 3));
    const piv = max(min(a, b), min(max(a, b), c));
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (load<f64>(tmp + (i << 3)) > piv) i++;
      while (load<f64>(tmp + (j << 3)) < piv) j--;
      if (i <= j) {
        const t = load<f64>(tmp + (i << 3));
        store<f64>(tmp + (i << 3), load<f64>(tmp + (j << 3)));
        store<f64>(tmp + (j << 3), t);
        i++;
        j--;
      }
    }
    if (kk <= j) hi = j;
    else if (kk >= i) lo = i;
    else break;
  }
  return load<f64>(tmp + (kk << 3));
}

/** Order the indices idx[:n] by their values, largest first; equal values keep the order of the indices. */
export function sortBestFirst(idx: usize, n: i32, vals: usize): void {
  let gap = 1;
  while (gap < n / 3) gap = 3 * gap + 1;
  while (gap > 0) {
    for (let i = gap; i < n; i++) {
      const a = load<i32>(idx + (i << 2));
      const v = load<f64>(vals + (<usize>a << 3));
      let j = i;
      while (j >= gap) {
        const c = load<i32>(idx + ((j - gap) << 2));
        const vc = load<f64>(vals + (<usize>c << 3));
        if (vc > v || (vc == v && c < a)) break;
        store<i32>(idx + (j << 2), c);
        j -= gap;
      }
      store<i32>(idx + (j << 2), a);
    }
    gap /= 3;
  }
}

/** Hash of a field. Fields are compared when their hashes agree, so it only has to spread them well. */
@inline
function hashField(a0: v128, a1: v128, a2: v128): u64 {
  let h: u64 = <u64>i64x2.extract_lane(a0, 0) * 0x9e3779b97f4a7c15;
  h ^= rotl<u64>(<u64>i64x2.extract_lane(a1, 0) * 0xe7037ed1a0b428db, 21);
  h ^= rotl<u64>(<u64>i64x2.extract_lane(a2, 0) * 0x8ebc6af09c88c6e3, 43);
  h ^= (<u64>i64x2.extract_lane(a0, 1) | (<u64>i64x2.extract_lane(a1, 1) << 32)) * 0x589965cc75374cc3;
  h ^= rotl<u64>(<u64>i64x2.extract_lane(a2, 1) * 0x1d8e4e27c47d124f, 32);
  h ^= h >> 32;
  h *= 0xeb44accab455d165;
  return h ^ (h >> 29);
}

@inline
function sameField(p: usize, a0: v128, a1: v128, a2: v128): bool {
  return !v128.any_true(
    or3(v128.xor(a0, v128.load(p)), v128.xor(a1, v128.load(p, 16)), v128.xor(a2, v128.load(p, 32))),
  );
}

/** Beam expansion from ply startD up to endD (exclusive) on the first nCur lines of cur; results go to `out`. Returns
 * the number of lines left, which are in lines0 or lines1 (gLines).
 *
 * A path ends when it fires a chain of 2+ (recorded in fire / fchain / fdepth / fpath, best score per first move);
 * single pops are allowed and banked. For paths that keep building, val[m] is the best evaluation at the deepest ply
 * reached, pot[m] its potential and path[m] the moves that lead there. GDROP[d] garbage falls after the placement of
 * ply d on a path that has not fired: a chain fired before it lands offsets it, one fired later has to survive it. A
 * line the garbage buries scores DEAD_VAL and is not expanded further. */
function beam(cur: usize, nCur: i32, startD: i32, endD: i32, width: i32, nc: i32, out: usize): i32 {
  const w10 = w(10);
  const w25 = w(25);
  const w31 = w(31);
  const vis = visible();
  const hmask = <u64>(tableSize - 1);
  const tableBytes = <usize>tableSize << 3;
  let nxt = cur == lines0 ? lines1 : lines0;
  if (endD > MAX_DEPTH) endD = MAX_DEPTH;
  for (let d = startD; d < endD; d++) {
    if (nCur == 0) break;
    const ca = <i32>load<i8>(PAIRS + d * 2);
    const cc = <i32>load<i8>(PAIRS + d * 2, 1);
    const ma = COLOUR_BITS + ca * 48;
    const mc = COLOUR_BITS + cc * 48;
    const drop = load<i32>(GDROP + (d << 2));
    memory.fill(IN_BEAM, 0, 22);
    if (d > 0) for (let i = 0; i < nCur; i++) store<u8>(IN_BEAM + load<i32>(cur + <usize>i * LINE, 60), 1);
    memory.fill(table, 0, tableBytes);
    let nCand = 0;
    for (let i = 0; i < nCur; i++) {
      const line = cur + <usize>i * LINE;
      const b0 = v128.load(line);
      const b1 = v128.load(line, 16);
      const b2 = v128.load(line, 32);
      v128.store(HS0, heights(or3(b0, b1, b2)));
      legalMoves(HS0, ca == cc);
      let pgarb = -1;
      for (let m = 0; m < 22; m++) {
        if (load<u8>(LEGAL + m) == 0) continue;
        const rec = cands + <usize>nCand * CAND;
        const pa = axisCell(HS0, m);
        const pc = partnerCell(HS0, m);
        const s = run(
          or3(b0, v128.and(pa, v128.load(ma)), v128.and(pc, v128.load(mc))),
          or3(b1, v128.and(pa, v128.load(ma, 16)), v128.and(pc, v128.load(mc, 16))),
          or3(b2, v128.and(pa, v128.load(ma, 32)), v128.and(pc, v128.load(mc, 32))),
          zero(), 0, rec,
        );
        const nch = gChain;
        const first = d == 0 ? m : load<i32>(line, 60);
        if (nch >= 2) {
          if (s > load<i32>(out + (first << 2), O_FIRE)) {
            store<i32>(out + (first << 2), s, O_FIRE);
            store<i32>(out + (first << 2), nch, O_FCHAIN);
            store<i32>(out + (first << 2), d, O_FDEPTH);
            const fp = out + O_FPATH + first * MAX_DEPTH;
            memory.fill(fp, 0xff, MAX_DEPTH);
            memory.copy(fp, line + 64, d);
            store<i8>(fp + d, <i8>m);
          }
          if (w25 <= 0.0) continue;
        }
        let c0 = v128.load(rec);
        let c1 = v128.load(rec, 16);
        let c2 = v128.load(rec, 32);
        let occ = or3(c0, c1, c2);
        if (i64x2.extract_lane(occ, 0) & ((<i64>1) << 43)) continue; // the spawn cell: column 2, row 11
        let cleared = false;
        let popPen = 0.0;
        if (nch > 0) {
          if (w25 > 0.0) {
            cleared = !v128.any_true(occ);
            if (nch >= 2 && !cleared) continue; // a chain ends the line, unless it is the all clear being sought
          }
          // unproductive single pops that clear no garbage and do not clear the field cost something
          if (w10 <= 0.0 && nch == 1 && !cleared && s <= 120) {
            if (pgarb < 0) pgarb = count(v128.and(v128.and(b1, b2), vis));
            if (count(v128.and(v128.and(c1, c2), vis)) >= pgarb) popPen = -w(35);
          }
        }
        if (w31 != 0.0 && load<i8>(MOVE_ROT + m) & 1) {
          const x = <i32>load<i8>(MOVE_X + m);
          const x2 = x + (load<i8>(MOVE_ROT + m) == 1 ? 1 : -1);
          const split = absi(<i32>load<u16>(HS0 + x * 2) - <i32>load<u16>(HS0 + x2 * 2));
          if (split > 0) popPen -= w31 * <f64>(split + 2);
        }
        const acc = load<i32>(line, 56) + s;
        let dead = false;
        if (drop > 0) {
          putGarbage(rec, drop);
          c0 = v128.load(rec);
          c1 = v128.load(rec, 16);
          c2 = v128.load(rec, 32);
          occ = or3(c0, c1, c2);
          dead = (i64x2.extract_lane(occ, 0) & ((<i64>1) << 43)) != 0;
        }
        const acb = load<f64>(line, 48) + (cleared ? w25 : 0.0) + popPen;
        if (dead) {
          store<f64>(vals + (<usize>nCand << 3), DEAD_VAL);
          store<i32>(rec, 0, 80);
          store<i32>(rec, 0, 84);
          store<i32>(rec, 0, 88);
        } else {
          const hv = hashField(c0, c1, c2);
          store<u64>(rec, hv, 48);
          let slot = hv & hmask;
          let same: usize = 0;
          while (true) {
            const e = load<u64>(table + (<usize>slot << 3));
            if (e == 0) break;
            if ((e ^ hv) >> 32 == 0) {
              const other = cands + (<usize>(e & 0xffffffff) - 1) * CAND;
              if (sameField(other, c0, c1, c2)) {
                same = other;
                break;
              }
            }
            slot = (slot + 1) & hmask;
          }
          let ev: f64;
          if (same) { // the same field by another way
            ev = load<f64>(same, 56);
            store<i32>(rec, load<i32>(same, 80), 80);
            store<i32>(rec, load<i32>(same, 84), 84);
            store<i32>(rec, load<i32>(same, 88), 88);
          } else {
            ev = evaluate(c0, c1, c2, nc);
            store<u64>(table + (<usize>slot << 3), (hv & 0xffffffff00000000) | <u64>(nCand + 1));
            store<i32>(rec, load<i32>(POT), 80);
            store<i32>(rec, load<i32>(POT, 4), 84);
            store<i32>(rec, load<i32>(POT, 20), 88);
          }
          store<f64>(rec, ev, 56); // before the extras of this path
          store<f64>(vals + (<usize>nCand << 3), ev + w10 * <f64>acc + acb);
        }
        store<f64>(rec, acb, 64);
        store<i32>(rec, acc, 72);
        store<i32>(rec, i, 76);
        store<i32>(rec, m, 92);
        nCand++;
      }
    }
    if (nCand == 0) {
      if (d > 0) {
        for (let fm = 0; fm < 22; fm++) if (load<u8>(IN_BEAM + fm)) store<f64>(out + (fm << 3), DEAD_VAL, O_VAL);
      }
      nCur = 0;
      break;
    }
    // the best continuation of each first move at this ply
    memory.fill(BEST, 0xff, 88);
    for (let ci = 0; ci < nCand; ci++) {
      const rec = cands + <usize>ci * CAND;
      const first = d == 0 ? load<i32>(rec, 92) : load<i32>(cur + <usize>load<i32>(rec, 76) * LINE, 60);
      const b = load<i32>(BEST + (first << 2));
      if (b < 0 || load<f64>(vals + (<usize>ci << 3)) > load<f64>(vals + (<usize>b << 3))) {
        store<i32>(BEST + (first << 2), ci);
      }
    }
    let worst = 1e18;
    for (let fm = 0; fm < 22; fm++) {
      const ci = load<i32>(BEST + (fm << 2));
      if (ci < 0) continue;
      const v = load<f64>(vals + (<usize>ci << 3));
      const rec = cands + <usize>ci * CAND;
      if (v < worst) worst = v;
      store<f64>(out + (fm << 3), v, O_VAL);
      const op = out + O_POT + fm * 12;
      store<i32>(op, load<i32>(rec, 80));
      store<i32>(op, load<i32>(rec, 84), 4);
      store<i32>(op, load<i32>(rec, 88), 8);
      const path = out + O_PATH + fm * MAX_DEPTH;
      memory.copy(path, cur + <usize>load<i32>(rec, 76) * LINE + 64, d);
      store<i8>(path + d, <i8>load<i32>(rec, 92));
    }
    if (d > 0) {
      for (let fm = 0; fm < 22; fm++) {
        if (load<i32>(BEST + (fm << 2)) >= 0) continue;
        const v = load<f64>(out + (fm << 3), O_VAL);
        // every continuation of this first move topped out or fired at ply d
        if (load<u8>(IN_BEAM + fm)) store<f64>(out + (fm << 3), DEAD_VAL, O_VAL);
        // pruned at an earlier ply: never outrank a move that survived to ply d
        else if (v > DEAD_VAL && v >= worst) store<f64>(out + (fm << 3), worst - 1.0, O_VAL);
      }
    }
    // the best `width` different fields go on
    let want = 2 * width;
    let nNew = 0;
    while (true) {
      const thr = kthLargest(vals, nCand, want, sortv);
      let n = 0;
      for (let ci = 0; ci < nCand; ci++) {
        const v = load<f64>(vals + (<usize>ci << 3));
        if (v >= thr && v > DEAD_VAL) {
          store<i32>(order + (<usize>n << 2), ci);
          n++;
        }
      }
      sortBestFirst(order, n, vals);
      memory.fill(table, 0, tableBytes);
      nNew = 0;
      for (let oi = 0; oi < n; oi++) {
        const ci = load<i32>(order + (<usize>oi << 2));
        const rec = cands + <usize>ci * CAND;
        const c0 = v128.load(rec);
        const c1 = v128.load(rec, 16);
        const c2 = v128.load(rec, 32);
        const hv = load<u64>(rec, 48);
        let slot = hv & hmask;
        let seen = false;
        while (true) {
          const e = load<u64>(table + (<usize>slot << 3));
          if (e == 0) break;
          if ((e ^ hv) >> 32 == 0 && sameField(cands + (<usize>(e & 0xffffffff) - 1) * CAND, c0, c1, c2)) {
            seen = true;
            break;
          }
          slot = (slot + 1) & hmask;
        }
        if (seen) continue;
        store<u64>(table + (<usize>slot << 3), (hv & 0xffffffff00000000) | <u64>(ci + 1));
        const par = cur + <usize>load<i32>(rec, 76) * LINE;
        const to = nxt + <usize>nNew * LINE;
        v128.store(to, c0);
        v128.store(to, c1, 16);
        v128.store(to, c2, 32);
        store<f64>(to, load<f64>(rec, 64), 48);
        store<i32>(to, load<i32>(rec, 72), 56);
        store<i32>(to, d == 0 ? load<i32>(rec, 92) : load<i32>(par, 60), 60);
        v128.store(to, v128.load(par, 64), 64);
        store<u64>(to, load<u64>(par, 80), 80);
        store<i8>(to + d, <i8>load<i32>(rec, 92), 64);
        nNew++;
        if (nNew >= width) break;
      }
      if (nNew >= width || want >= nCand) break;
      want *= 3;
    }
    const t = cur;
    cur = nxt;
    nxt = t;
    nCur = nNew;
  }
  gLines = cur;
  return nCur;
}

function clearOut(out: usize): void {
  memory.fill(out, 0, O_PATH);
  memory.fill(out + O_PATH, 0xff, OUT_SIZE - O_PATH);
  for (let m = 0; m < 22; m++) store<f64>(out + (m << 3), -1e18, O_VAL);
}

/** Beam search over the first `depth` pairs of PAIRS from BOARD; results in OUT. keep: also remember the lines left, for
 * puyoResume (other searches do not disturb them). Returns their number. */
export function puyoSearch(depth: i32, width: i32, nc: i32, keep: bool): i32 {
  reserve(width);
  clearOut(OUT);
  memory.fill(lines0, 0, LINE);
  memory.fill(lines0 + 64, 0xff, 24);
  fromBoard(BOARD, lines0);
  const n = beam(lines0, 1, 0, depth, width, nc, OUT);
  if (keep) {
    nFront = n;
    memory.copy(front, gLines, <usize>n * LINE);
    memory.copy(PRE, OUT, OUT_SIZE);
  }
  return n;
}

/** Go on from where the last search with `keep` ended, from ply startD through endD. */
export function puyoResume(startD: i32, endD: i32, width: i32, nc: i32): i32 {
  reserve(width);
  memory.copy(OUT, PRE, OUT_SIZE);
  const n = nFront < width ? nFront : width;
  memory.copy(lines0, front, <usize>n * LINE);
  return beam(lines0, n, startD, endD, width, nc, OUT);
}

/** Value of the field in BOARD; its potential in POT. */
export function puyoEvaluate(nc: i32): f64 {
  fromBoard(BOARD, TMP2);
  return evaluate(v128.load(TMP2), v128.load(TMP2, 16), v128.load(TMP2, 32), nc);
}
/** Exact result of each placement of the pair (ca, cc) on BOARD. R_FLAGS bit 0 = tops out, bit 1 = all clear. */
export function puyoRoot(ca: i32, cc: i32, nc: i32): i32 {
  fromBoard(BOARD, TMP2);
  const b0 = v128.load(TMP2);
  const b1 = v128.load(TMP2, 16);
  const b2 = v128.load(TMP2, 32);
  v128.store(HS0, heights(or3(b0, b1, b2)));
  const n = legalMoves(HS0, ca == cc);
  memory.copy(R_LEGAL, LEGAL, 22);
  memory.fill(R_FLAGS, 0, 22);
  memory.fill(R_SCORE, 0, 88);
  memory.fill(R_CHAIN, 0, 88);
  memory.fill(R_POT, 0, 264);
  const ma = COLOUR_BITS + ca * 48;
  const mc = COLOUR_BITS + cc * 48;
  for (let m = 0; m < 22; m++) {
    store<f64>(R_EVAL + (m << 3), -1e18);
    if (load<u8>(R_LEGAL + m) == 0) continue;
    const pa = axisCell(HS0, m);
    const pc = partnerCell(HS0, m);
    const s = run(
      or3(b0, v128.and(pa, v128.load(ma)), v128.and(pc, v128.load(mc))),
      or3(b1, v128.and(pa, v128.load(ma, 16)), v128.and(pc, v128.load(mc, 16))),
      or3(b2, v128.and(pa, v128.load(ma, 32)), v128.and(pc, v128.load(mc, 32))),
      zero(), 0, TMP2,
    );
    store<i32>(R_SCORE + (m << 2), s);
    store<i32>(R_CHAIN + (m << 2), gChain);
    const c0 = v128.load(TMP2);
    const c1 = v128.load(TMP2, 16);
    const c2 = v128.load(TMP2, 32);
    const occ = or3(c0, c1, c2);
    let flags = 0;
    if (!v128.any_true(occ)) flags |= 2;
    if (i64x2.extract_lane(occ, 0) & ((<i64>1) << 43)) flags |= 1;
    store<u8>(R_FLAGS + m, <u8>flags);
    toBoard(TMP2, R_BOARDS + m * 78);
    store<f64>(R_EVAL + (m << 3), evaluate(c0, c1, c2, nc));
    const rp = R_POT + m * 12;
    store<i32>(rp, load<i32>(POT));
    store<i32>(rp, load<i32>(POT, 4), 4);
    store<i32>(rp, load<i32>(POT, 8), 8);
  }
  return n;
}

/** For every pair of colours (a <= c), the best chain any placement of it fires on BOARD: FIRE_SCORE and FIRE_CHAIN. */
export function puyoPairFires(nc: i32): void {
  memory.fill(FIRE_SCORE, 0, 144);
  memory.fill(FIRE_CHAIN, 0, 144);
  fromBoard(BOARD, TMP2);
  const b0 = v128.load(TMP2);
  const b1 = v128.load(TMP2, 16);
  const b2 = v128.load(TMP2, 32);
  v128.store(HS0, heights(or3(b0, b1, b2)));
  for (let a = 1; a <= nc; a++) {
    for (let c = a; c <= nc; c++) {
      const ma = COLOUR_BITS + a * 48;
      const mc = COLOUR_BITS + c * 48;
      let best = 0;
      let bc = 0;
      legalMoves(HS0, a == c);
      for (let m = 0; m < 22; m++) {
        if (load<u8>(LEGAL + m) == 0) continue;
        const pa = axisCell(HS0, m);
        const pc = partnerCell(HS0, m);
        const s = run(
          or3(b0, v128.and(pa, v128.load(ma)), v128.and(pc, v128.load(mc))),
          or3(b1, v128.and(pa, v128.load(ma, 16)), v128.and(pc, v128.load(mc, 16))),
          or3(b2, v128.and(pa, v128.load(ma, 32)), v128.and(pc, v128.load(mc, 32))),
          zero(), 0, 0,
        );
        if (s > best) {
          best = s;
          bc = gChain;
        }
      }
      store<i32>(FIRE_SCORE + ((a * 6 + c) << 2), best);
      store<i32>(FIRE_CHAIN + ((a * 6 + c) << 2), bc);
    }
  }
}

/** Room for n form templates; returns where they start (176 bytes each: kind, letters, cells i32, weight f64 @16, then
 * the masks of all cells @32 and of each of the 8 letters @48, u16 per column). Templates are sorted by kind. */
export function formRoom(n: i32): usize {
  nForms = n;
  forms = heap.alloc(<usize>n * FORM_SIZE);
  memory.fill(forms, 0, <usize>n * FORM_SIZE);
  return forms;
}

/** Call once the templates are filled in. */
export function formsReady(): void {
  let t = 0;
  for (let kind = 0; kind < 63; kind++) {
    store<i32>(FORM_FROM + (kind << 2), t);
    while (t < nForms && load<i32>(forms + <usize>t * FORM_SIZE) == kind) t++;
    store<i32>(FORM_FROM + (kind << 2), t, 4);
  }
}

export function puyoInit(): void {
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) store<u16>(CELL + ((x * 16 + y) << 4) + x * 2, <u16>(<u32>1 << y));
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < VIS; y++) {
      const one = v128.load(CELL + ((x * 16 + y) << 4));
      const two = y + 1 < VIS ? v128.or(one, v128.load(CELL + ((x * 16 + y + 1) << 4))) : one;
      v128.store(AROUND + ((x * 16 + y) << 5), neighbours(one));
      v128.store(AROUND + ((x * 16 + y) << 5), neighbours(two), 16);
    }
  }
  for (let c = 0; c < 8; c++) {
    for (let k = 0; k < 3; k++) v128.store(COLOUR_BITS + c * 48 + k * 16, (c >> k) & 1 ? i64x2(-1, -1) : zero());
  }
  for (let n = 1; n < 6; n++) {
    const fn = <f64>n;
    for (let k = 1; k <= MAX_K; k++) {
      const fk = <f64>k;
      const p1 = 1.0 - Math.pow((fn - 1.0) / fn, fk);
      const p2 = p1 - fk * (1.0 / fn) * Math.pow((fn - 1.0) / fn, fk - 1.0);
      store<f64>(EXP_RHO + ((n * (MAX_K + 1) + k) << 3), p2 > 0.0 ? p2 / p1 : 0.0);
      let prev = 1.0;
      for (let i = 0; i < n; i++) {
        const q = Math.pow((fn - <f64>i - 1.0) / fn, fk);
        store<f64>(EXP_W + (((n * (MAX_K + 1) + k) * 6 + i) << 3), prev - q);
        prev = q;
      }
    }
  }
}
