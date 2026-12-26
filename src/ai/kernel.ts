/** The compiled search kernel (kernel/*.ts, WebAssembly): one instance, with its own memory, per AI. This file wraps the
 * Puyo half; the Tetris half is wrapped in src/tetris/kernel.ts. */
import { KERNEL } from "./kernelData";
import { PLACEMENTS, FORM_KINDS } from "./forms";
import { W, H, Board } from "../puyo/rules";

export const MAX_DEPTH = 24;

let compiled: WebAssembly.Module | null = null;

export class Kernel {
  protected ex: any;
  /** The session whose lines are kept for its next step. */
  owner: unknown = null;

  constructor() {
    compiled ??= new WebAssembly.Module(Uint8Array.from(atob(KERNEL), (c) => c.charCodeAt(0)));
    this.ex = new WebAssembly.Instance(compiled).exports;
  }

  // Views of the areas the kernel exports. The memory moves when it grows, so they are made anew for every use.
  protected i8(area: string, n: number) { return new Int8Array(this.ex.memory.buffer, this.ex[area].value, n); }
  protected u16(area: string, n: number) { return new Uint16Array(this.ex.memory.buffer, this.ex[area].value, n); }
  protected i32(area: string, n: number) { return new Int32Array(this.ex.memory.buffer, this.ex[area].value, n); }
  protected f64(area: string, n: number) { return new Float64Array(this.ex.memory.buffer, this.ex[area].value, n); }
}

/** Results of a beam search per first move (0-21). */
export class BeamOut {
  val: Float64Array; // value of the best line
  fire: Int32Array; // the best chain a line fires on the way: points, links and at which placement (0 = the first)
  fchain: Int32Array;
  fdepth: Int32Array;
  pot: Int32Array; // [m * 3 + 0..2]: potential of the best line's last field: points, links, judged points
  path: Int8Array; // [m * MAX_DEPTH + d]: moves of the best line, and of the line that fires
  fpath: Int8Array;

  constructor(b: ArrayBuffer) {
    this.val = new Float64Array(b, 0, 22);
    this.fire = new Int32Array(b, 176, 22);
    this.fchain = new Int32Array(b, 264, 22);
    this.fdepth = new Int32Array(b, 352, 22);
    this.pot = new Int32Array(b, 440, 66);
    this.path = new Int8Array(b, 704, 22 * MAX_DEPTH);
    this.fpath = new Int8Array(b, 1232, 22 * MAX_DEPTH);
  }

  pathOf(m: number, fire = false): number[] {
    return Array.from((fire ? this.fpath : this.path).subarray(m * MAX_DEPTH, (m + 1) * MAX_DEPTH)).filter((v) => v >= 0);
  }

  maxFire(): number {
    return Math.max(...this.fire);
  }
}

/** The exact result of every placement of a pair. */
export interface RootResult {
  legal: Int8Array;
  flags: Int8Array; // bit 0 = tops out, bit 1 = all clear
  score: Int32Array;
  chain: Int32Array;
  evalv: Float64Array;
  pot: Int32Array; // [m * 3 + 0..2]: potential points, links, blobs needed
  boards: Int8Array; // [m * W * H ...]
}

const NO_GARBAGE = new Int32Array(MAX_DEPTH);
const SPREAD = [0, 5, 1, 4, 2, 3]; // columns a partial row falls into when it is not drawn at random

export class PuyoKernel extends Kernel {
  constructor() {
    super();
    const ex = this.ex;
    ex.puyoInit();
    // the form templates: per template kind, letters, cells, weight and the cells of all and of each letter as bits
    const at = ex.formRoom(PLACEMENTS.length);
    const v = new DataView(ex.memory.buffer, at);
    PLACEMENTS.forEach(([name, cells, weight], t) => {
      const f = t * 176;
      v.setInt32(f, FORM_KINDS.get(name)!, true);
      v.setInt32(f + 4, Math.max(...cells.map((c) => c[2])) + 1, true);
      v.setInt32(f + 8, cells.length, true);
      v.setFloat64(f + 16, weight, true);
      for (const [x, y, letter] of cells)
        for (const m of [f + 32 + 2 * x, f + 48 + 16 * letter + 2 * x]) v.setUint16(m, v.getUint16(m, true) | (1 << y), true);
    });
    ex.formsReady();
  }

  private position(board: Board, wts: Float64Array) {
    this.i8("BOARD", W * H).set(board);
    this.f64("WTS", wts.length).set(wts);
  }

  private ahead(pairs: Int8Array, gdrop: Int32Array | null, gperm: ArrayLike<number> | null) {
    this.i8("PAIRS", pairs.length).set(pairs);
    this.i32("GDROP", MAX_DEPTH).set(gdrop || NO_GARBAGE);
    this.i8("GPERM", W).set(gperm || SPREAD);
  }

  private out(): BeamOut {
    const at = this.ex.OUT.value;
    return new BeamOut(this.ex.memory.buffer.slice(at, at + 1760));
  }

  /** Beam search over the first `depth` pairs. gdrop: garbage falling after each placement; gperm: the columns a partial
   * row falls into. owner: a session that will go on from where this ends (resume). */
  search(board: Board, pairs: Int8Array, depth: number, width: number, wts: Float64Array, colors: number,
    gdrop: Int32Array | null = null, gperm: ArrayLike<number> | null = null, owner: unknown = null): BeamOut {
    this.position(board, wts);
    this.ahead(pairs, gdrop, gperm);
    this.ex.puyoSearch(depth, width, colors, owner !== null);
    if (owner !== null) this.owner = owner;
    return this.out();
  }

  /** Go on from the lines the last search with an owner kept, from placement `from` to `depth`. */
  resume(pairs: Int8Array, from: number, depth: number, width: number, wts: Float64Array, colors: number,
    gdrop: Int32Array | null, gperm: ArrayLike<number> | null): BeamOut {
    this.f64("WTS", wts.length).set(wts);
    this.ahead(pairs, gdrop, gperm);
    this.ex.puyoResume(from, depth, width, colors);
    return this.out();
  }

  root(board: Board, a: number, c: number, wts: Float64Array, colors: number): RootResult {
    this.position(board, wts);
    this.ex.puyoRoot(a, c, colors);
    return {
      legal: this.i8("R_LEGAL", 22).slice(), flags: this.i8("R_FLAGS", 22).slice(), score: this.i32("R_SCORE", 22).slice(),
      chain: this.i32("R_CHAIN", 22).slice(), evalv: this.f64("R_EVAL", 22).slice(), pot: this.i32("R_POT", 66).slice(),
      boards: this.i8("R_BOARDS", 22 * W * H).slice(),
    };
  }

  /** The value of a field, and its potential: points, links, blobs needed. */
  evaluate(board: Board, wts: Float64Array, colors: number): [number, Int32Array] {
    this.position(board, wts);
    return [this.ex.puyoEvaluate(colors), this.i32("POT", 3).slice()];
  }

  /** The best chain any placement of each pair of colours fires: [points, links] at [a * 6 + c] for a <= c. */
  pairFires(board: Board, colors: number): [Int32Array, Int32Array] {
    this.i8("BOARD", W * H).set(board);
    this.ex.puyoPairFires(colors);
    return [this.i32("FIRE_SCORE", 36).slice(), this.i32("FIRE_CHAIN", 36).slice()];
  }
}
