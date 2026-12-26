/** The opening book: named Tetris openers as building patterns, followed the way a player follows them (port of
 * chainbot/tetris/openbook.py). Stages come precomputed from the desktop app (src/data/openbook.json). A field
 * is one BigInt: bit 10*y + x for the cell at column x, row y. */
import * as tc from "./core";
import { W, H, T, TS_NONE, TS_FULL, TS_MINI } from "./rules";
import type { TObs, TMove } from "../types";
import { tmove } from "../types";
import { Rng } from "../util/rng";
import bookData from "../data/openbook.json";

const ROW = BigInt((1 << W) - 1);
const BW = BigInt(W);
export const COMPLETE = 100;

export function boardMask(board: ArrayLike<number>): bigint {
  let m = 0n;
  for (let y = board.length - 1; y >= 0; y--) m = (m << BW) | BigInt(board[y]);
  return m;
}

export function maskBoard(m: bigint): tc.TBoard {
  const b = tc.newTBoard();
  let y = 0;
  while (m && y < H) {
    b[y] = Number(m & ROW);
    m >>= BW;
    y++;
  }
  return b;
}

export function pieceMask(p: number, rot: number, x: number, y: number): bigint {
  let m = 0n;
  for (const [cx, cy] of tc.pieceCells(p, rot, x, y)) {
    if (!(cx >= 0 && cx < W && cy >= 0 && cy < H)) return -1n;
    m |= 1n << BigInt(W * cy + cx);
  }
  return m;
}

/** The mask with the given rows (ascending row indices) taken out and everything above moved down. */
export function dropRows(m: bigint, rows: number[]): bigint {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = BigInt(rows[i]);
    const low = m & ((1n << (BW * r)) - 1n);
    m = low | ((m >> (BW * (r + 1n))) << (BW * r));
  }
  return m;
}

export function popcount(m: bigint): number {
  let n = 0;
  while (m) {
    let v = Number(m & 0xffffffffn);
    while (v) {
      v &= v - 1;
      n++;
    }
    m >>= 32n;
  }
  return n;
}

/** Rows (ascending) that are full. */
export function fullRows(m: bigint): number[] {
  const rows: number[] = [];
  let y = 0;
  while (m >> (BW * BigInt(y))) {
    if (((m >> (BW * BigInt(y))) & ROW) === ROW) rows.push(y);
    y++;
  }
  return rows;
}

const sameRows = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
export const linesWith = (bm: bigint, m: bigint) => fullRows(bm | m).length - fullRows(bm).length;
export const clearsWith = (bm: bigint, m: bigint) => !sameRows(fullRows(bm | m), fullRows(bm));

function rowsOfMask(hex: string): number[] {
  const m = BigInt("0x" + hex);
  const out: number[] = [];
  for (let r = 0; r < 64; r++) if ((m >> BigInt(r)) & 1n) out.push(r);
  return out;
}

/** Which placement (x, y, rot, spin) fills an exact set of cells, from the real move generator. */
export class Placer {
  mg = new tc.MoveGen();
  cache = new Map<string, Map<bigint, [number, number, number, number][]>>();
  constructor(public minis = true) {}

  options(b: tc.TBoard, p: number): Map<bigint, [number, number, number, number][]> {
    const key = b.join(",") + "|" + p;
    let got = this.cache.get(key);
    if (!got) {
      got = new Map();
      for (const [x, y, rot, spin] of this.mg.run(b, p, this.minis)) {
        const m = pieceMask(p, rot, x, y);
        const l = got.get(m);
        if (l) l.push([x, y, rot, spin]);
        else got.set(m, [[x, y, rot, spin]]);
      }
      if (this.cache.size > 20000) this.cache.clear();
      this.cache.set(key, got);
    }
    return got;
  }

  /** The placement filling mask m: a T that clears lines twists in when it can, any other piece plainly. */
  find(b: tc.TBoard, p: number, m: bigint, clears: boolean): [number, number, number, number] | null {
    const opts = this.options(b, p).get(m);
    if (!opts || !opts.length) return null;
    const rank: Record<number, number> = p === T && clears ? { [TS_FULL]: 0, [TS_MINI]: 1, [TS_NONE]: 2 }
      : { [TS_NONE]: 0, [TS_MINI]: 1, [TS_FULL]: 2 };
    let best = opts[0];
    for (const o of opts) if ((rank[o[3]] ?? 3) < (rank[best[3]] ?? 3)) best = o;
    return best;
  }
}

interface Variant {
  c: number[];
  exp: bigint;
  req: number[];
  opt: Map<number, bigint>;
}

export class Stage {
  private reach = 0n; // every cell some variant of the stage can hold
  constructor(
    public idx: number, public opener: string, public label: string, public fixed: bigint,
    public slots: [number, bigint][], public first: boolean, public mirrored: boolean,
    public spin: Map<number, number>, public variants: Variant[], public nxt: number[],
  ) {
    for (const v of variants) for (const m of [v.exp, ...v.opt.values()]) this.reach |= m;
  }

  get title(): string {
    const side = this.mirrored ? " (mirrored)" : "";
    const lab = this.label;
    if (lab.startsWith(this.opener)) return lab + side;
    return this.opener + (lab ? ` · ${lab}` : "") + side;
  }

  /** How the field fits this stage: [extra cells, placed slot ids, {slot id: mask now}] or null. */
  match(bm: bigint, maxExtra = 0): [number, number[], Map<number, bigint>] | null {
    if (!maxExtra && bm & ~this.reach) return null;
    let best: [number, number[], Map<number, bigint>] | null = null;
    for (const { exp, req, opt } of this.variants) {
      if ((bm & exp) !== exp) continue;
      let rest = bm & ~exp;
      const placed = [...req];
      const left = new Map<number, bigint>();
      let ok = true;
      for (const [i, m] of opt) {
        const hit = rest & m;
        if (hit === m) {
          placed.push(i);
          rest &= ~m;
        } else if (hit) {
          ok = false;
          break;
        } else left.set(i, m);
      }
      if (!ok) continue;
      const extra = popcount(rest);
      if (extra > maxExtra) continue;
      let clash = false;
      for (const m of left.values()) if (m & rest) clash = true;
      if (clash) continue;
      if (best === null || extra < best[0] || (extra === best[0] && placed.length > best[1].length))
        best = [extra, placed, left];
    }
    return best;
  }
}

export const STAGES: Stage[] = bookData.stages.map((s: any, idx: number) => new Stage(
  idx, s.opener, s.label, BigInt("0x" + s.fixed),
  s.slots.map(([p, m]: [number, string]) => [p, BigInt("0x" + m)] as [number, bigint]),
  s.first, s.mirrored,
  new Map(Object.entries(s.spin).map(([k, v]) => [Number(k), v as number])),
  s.variants.map(([c, exp, req, opt]: [string, string, number[], Record<string, string>]) => ({
    c: rowsOfMask(c), exp: BigInt("0x" + exp), req,
    opt: new Map(Object.entries(opt).map(([k, v]) => [Number(k), BigInt("0x" + v)])),
  })),
  s.nxt,
));
export const NAMES: string[] = bookData.names;
export const ABOUT: Record<string, string> = bookData.about;
export const CLASSIC: string[] = bookData.classic;

export class BookPlan {
  constructor(
    public stage: Stage, public moves: TMove[], public run: number, public placed: number, public total: number,
    public extra: number, public left: Map<number, bigint>, public complete = false, public inbook = 0,
  ) {}
  get opener() {
    return this.stage.opener;
  }
  describe(): string {
    const n = this.moves.length;
    const bits = [this.stage.title, `${this.placed}/${this.total} placed`];
    if (this.complete) bits.push(n ? "finishes it" : "done");
    else if (n) bits.push(`${n} more in the book`);
    return bits.join(", ");
  }
  /** [[piece, [[x, y]]]] for the slots still to fill, in field coordinates now. */
  targetCells(): [number, [number, number][]][] {
    const out: [number, [number, number][]][] = [];
    for (const [i, m] of this.left) {
      const cells: [number, number][] = [];
      let b = 0;
      let v = m;
      while (v) {
        if (v & 1n) cells.push([b % W, Math.floor(b / W)]);
        v >>= 1n;
        b++;
      }
      out.push([this.stage.slots[i][0], cells]);
    }
    return out;
  }
}

/** The current piece, the queue, and the bag's last piece when only one remains. */
export function knownPieces(o: TObs): number[] {
  const ps = [o.piece, ...o.queue];
  if (o.bag_left && o.bag_left.length === 1) ps.push(o.bag_left[0]);
  return ps;
}

type End = [tc.TBoard, number, number];

/** Longest run of placements that each fill a slot in `left` with the known pieces: [run, moves, end]. */
export function planStage(placer: Placer, b0: tc.TBoard, left0: Map<number, bigint>, stage: Stage, pieces: number[],
  hold0: number, canHold: boolean, useHold = true): [number, TMove[], End] {
  const memo = new Map<string, [number, TMove[], End]>();
  const go = (b: tc.TBoard, left: Map<number, bigint>, qi: number, hold: number, first: boolean): [number, TMove[], End] => {
    if (!left.size) return [COMPLETE, [], [b, qi, hold]];
    if (qi >= pieces.length) return [0, [], [b, qi, hold]];
    const key = [...left.keys()].sort((a, c) => a - c).join(",") + `|${qi}|${hold}|${first ? 1 : 0}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const cur = pieces[qi];
    const opts: [boolean, number, number, number][] = [[false, cur, qi + 1, hold]];
    if (useHold && (canHold || !first)) {
      if (hold < 0) {
        if (qi + 1 < pieces.length) opts.push([true, pieces[qi + 1], qi + 2, cur]);
      } else if (hold !== cur) opts.push([true, hold, qi + 1, cur]);
    }
    let best: [number, TMove[], End] = [0, [], [b, qi, hold]];
    const bm = boardMask(b);
    for (const [hflag, p, nqi, nhold] of opts) {
      for (const [i, m] of left) {
        if (stage.slots[i][0] !== p) continue;
        const cl = clearsWith(bm, m);
        const pl = placer.find(b, p, m, cl);
        if (pl === null) continue;
        const [x, y, rot, spin] = pl;
        const sp = stage.spin.get(i);
        if (sp !== undefined && (spin !== TS_FULL || linesWith(bm, m) < sp)) continue;
        const nb = b.slice();
        const rows = tc.lock(nb, p, rot, x, y);
        const nl = new Map<number, bigint>();
        for (const [k, v] of left) if (k !== i) nl.set(k, rows.length ? dropRows(v, rows) : v);
        const [r0, seq, end] = go(nb, nl, nqi, nhold, false);
        const r = r0 + 1;
        const mv = tmove(hflag, x, y, rot, spin);
        if (r > best[0] || (r === best[0] && best[1].length && best[1][0].hold && !hflag)) best = [r, [mv, ...seq], end];
      }
    }
    memo.set(key, best);
    return best;
  };
  return go(b0, new Map(left0), 0, hold0, true);
}

const cmpArr = (a: number[], b: number[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

/** Follows the opening book for one player. */
export class Book {
  names: Set<string> | null;
  prefer: string | null;
  placer: Placer;
  last: [string, boolean] | null = null;
  order = new Map<string, number>();
  constructor(names: string[] | null, prefer: string | null, public maxExtra = 0, public rng: Rng = new Rng(), minis = true) {
    this.names = names && names.length ? new Set(names) : null;
    this.prefer = prefer && NAMES.includes(prefer) ? prefer : null;
    this.placer = new Placer(minis);
  }

  rank(name: string): number {
    if (!this.order.has(name)) this.order.set(name, this.rng.random());
    return this.order.get(name)!;
  }

  *candidates(bm: bigint): Generator<[Stage, number, number[], Map<number, bigint>]> {
    for (const st of STAGES) {
      if (this.names !== null && !this.names.has(st.opener)) continue;
      const got = st.match(bm, this.maxExtra);
      if (got === null) continue;
      const [extra, placed, left] = got;
      if (!left.size) continue;
      yield [st, extra, placed, left];
    }
  }

  plan(o: TObs, useHold = true): BookPlan | null {
    if (o.piece === null || o.piece < 0) return null;
    const b = o.board;
    const bm = boardMask(b);
    if (bm === 0n && o.move_no === 0) {
      this.last = null;
      this.order = new Map();
    }
    const pieces = knownPieces(o);
    const hold = o.hold;
    const canHold = !!o.can_hold && useHold && (!o.rules || o.rules.hold);
    let best: BookPlan | null = null;
    let bestKey: number[] | null = null;
    for (const [st, extra, placed, left] of this.candidates(bm)) {
      const [run, moves, end] = planStage(this.placer, b, left, st, pieces, hold, canHold, useHold);
      if (run <= 0) continue;
      const complete = run >= COMPLETE;
      let inbook = moves.length;
      if (complete) inbook += this.continueRun(st, end, pieces, useHold);
      const sticky = this.last !== null && st.opener === this.last[0] && st.mirrored === this.last[1];
      const key = [+(st.opener === this.prefer), inbook, +complete, -extra, +sticky, +(st.nxt.length > 0), placed.length,
        -this.rank(st.opener)];
      if (bestKey === null || cmpArr(key, bestKey) > 0) {
        bestKey = key;
        best = new BookPlan(st, moves, run, placed.length, st.slots.length, extra, left, complete, inbook);
      }
    }
    if (best !== null) this.last = [best.stage.opener, best.stage.mirrored];
    return best;
  }

  continueRun(st: Stage, end: End, pieces: number[], useHold: boolean): number {
    const [b, qi, hold] = end;
    if (qi >= pieces.length || !st.nxt.length) return 0;
    const bm = boardMask(b);
    let best = 0;
    for (const k of st.nxt) {
      const nx = STAGES[k];
      const got = nx.match(bm, 0);
      if (got === null || !got[2].size) continue;
      const [, moves] = planStage(this.placer, b, got[2], nx, pieces.slice(qi), hold, true, useHold);
      best = Math.max(best, moves.length);
    }
    return best;
  }
}

export const AUTO = "", NONE = "none", ANY = "any";
export const MODES = ["off", "suited", "always"];

export function choiceItems(): [string, string][] {
  return [[AUTO, "Bot's choice"], [NONE, "No opener"], [ANY, "Any opener (+ four.lol)"], ...NAMES.map((n) => [n, n] as [string, string])];
}

/** How one AI uses the book (mode off / suited / always). choose() gives the book's plan, or null. */
export class Follow {
  baseMode: string;
  baseNames: string[] | null;
  choice = AUTO;
  mode = "off";
  book: Book | null = null;
  constructor(mode = "off", names: string[] | null = CLASSIC, public rng: Rng = new Rng(), public minis = true) {
    this.baseMode = MODES.includes(mode) ? mode : "off";
    this.baseNames = names && names.length ? [...names] : null;
    this.setChoice(AUTO);
  }

  setChoice(v: string) {
    v = v || AUTO;
    this.choice = v;
    let names: string[] | null, prefer: string | null;
    if (v === NONE) {
      this.mode = "off";
      names = null;
      prefer = null;
    } else if (v === ANY) {
      this.mode = this.baseMode === "off" ? "always" : this.baseMode;
      names = null;
      prefer = null;
    } else if (NAMES.includes(v)) {
      this.mode = "always";
      names = [v];
      prefer = v;
    } else {
      this.mode = this.baseMode;
      names = this.baseNames;
      prefer = null;
    }
    this.book = this.mode !== "off" ? new Book(names, prefer, 0, this.rng, this.minis) : null;
  }

  get on() {
    return this.book !== null;
  }

  /** The opener it placed pieces of last, "" if none. */
  get building(): string {
    return this.book?.last?.[0] ?? "";
  }

  choose(o: TObs, useHold = true): BookPlan | null {
    if (this.book === null) return null;
    let plan: BookPlan | null;
    try {
      plan = this.book.plan(o, useHold);
    } catch {
      return null;
    }
    if (plan === null || !plan.moves.length) return null;
    if (this.mode === "suited" && plan.placed === 0 && plan.stage.first) {
      if (!plan.complete && plan.inbook < knownPieces(o).length - 1) return null;
    }
    return plan;
  }
}
