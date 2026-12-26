/** The Tetris half of the compiled search kernel (src/ai/kernel.ts, kernel/tetris.ts). */
import { Kernel } from "../ai/kernel";
import { CELLS, KICKS, CLEAR_ATTACK, TSPIN_ATTACK, MINI_ATTACK, GAUGE_CLEAR, GAUGE_TSPIN, GAUGE_MINI, COMBO_GAUGE, GAUGE_PC,
  GAUGE_NUISANCE } from "./rules";
import { attackParams, P_LEN, TBoard } from "./core";
import { N_TEMPLATES, OPH, OP_ALLOW, OP_IDS, OP_REQ, freshField } from "./openers";
import type { TMove, TObs } from "../types";
import { tmove } from "../types";

const NODE = 240, N_FIRST = 132, N_PATH = 136; // bytes of a node of the beam, where its first move and its path are
const NONE = 0xffffffff;

/** A packed placement: x + 2, y, rotation, spin, (direct drop,) hold. */
const unpack = (m: number): TMove => tmove((m >> 15) & 1, (m & 15) - 2, (m >> 4) & 63, (m >> 10) & 3, (m >> 12) & 3);

export interface TBeamSpec {
  o: TObs;
  pieces: number[]; // the known ones, the current one first
  depth: number;
  width: number;
  weights: Float64Array;
  useHold: boolean;
  noise: number;
  seed: number;
}

/** The first placements of a beam, with their values. gap: how far each was behind when its last line fell out of the
 * beam, -1 if it still has one. */
export interface TBeamResult {
  moves: TMove[];
  val: Float64Array;
  gap: Float64Array;
}

export class TetrisKernel extends Kernel {
  private spec!: TBeamSpec;
  private depth = 0;
  private nFirst = 0;

  constructor() {
    super();
    const ex = this.ex;
    this.i32("T_CELLS", CELLS.length).set(CELLS);
    this.i32("T_KICKS", KICKS.length).set(KICKS);
    const tables = [...CLEAR_ATTACK, ...TSPIN_ATTACK, ...MINI_ATTACK, ...GAUGE_CLEAR, ...GAUGE_TSPIN, ...GAUGE_MINI,
      ...COMBO_GAUGE, GAUGE_PC, ...GAUGE_NUISANCE];
    this.i32("T_TABLES", tables.length).set(tables);
    ex.tetrisInit();
    const at = ex.openerRoom(N_TEMPLATES, OPH), n = N_TEMPLATES * OPH;
    new Uint16Array(ex.memory.buffer, at, 2 * n).set([...OP_ALLOW, ...OP_REQ]);
    new Int32Array(ex.memory.buffer, at + 4 * n, N_TEMPLATES).set(OP_IDS);
  }

  /** The beam over the known pieces; `extend` continues it into sampled futures. */
  run(s: TBeamSpec, owner: unknown): TBeamResult {
    const { o } = s;
    this.spec = s;
    this.owner = owner;
    const holdOk = s.useHold && o.rules.hold;
    const vsTetris = !o.solo && o.opp_kind === "tetris";
    const vsPuyo = !o.solo && o.opp_kind === "puyo" && o.rules.pvt_gauge;
    const unready = vsPuyo ? o.incoming + o.opp_threat : 0; // garbage on its way that has not landed yet
    this.u16("T_ROWS", o.board.length).set(o.board);
    this.f64("T_WTS", s.weights.length).set(s.weights);
    this.i32("T_PARAMS", P_LEN).set(attackParams(o.rules));
    this.i32("T_PIECES", s.pieces.length).set(s.pieces);
    this.i32("T_SET", 14).set([o.hold, o.b2b, o.combo, o.solo ? 0 : Math.max(0, o.pending), vsPuyo ? o.gauge : 0, unready,
      +o.can_hold, +holdOk, +freshField(o.board, o.move_no), vsTetris ? o.opp_height + o.opp_pending : 0, +vsPuyo,
      unready > 0 ? Math.max(1, Math.floor(o.opp_eta / Math.max(1, o.move_frames || 24))) : 0,
      vsPuyo ? o.opp_height : 0, vsPuyo ? o.opp_pending : 0]);
    this.f64("T_SETF", 2).set([vsPuyo ? o.attack_mult || 1 : 1, s.noise]);
    if (s.noise > 0) this.ex.tetrisSeed(s.seed);
    const n = s.pieces.length;
    this.depth = Math.min(s.depth, n);
    // the first hold takes two pieces: keep every line comparable
    if (o.hold < 0 && holdOk && n >= 2 && this.depth >= n) this.depth = n - 1;
    this.nFirst = this.ex.tetrisRun(this.depth, n, s.width);
    return { moves: Array.from(this.i32("T_FIRST", this.nFirst), unpack), val: this.f64("T_VAL", this.nFirst).slice(),
      gap: this.f64("T_GAP", this.nFirst).slice() };
  }

  /** The values of the first placements after the known pieces and then `ext`. */
  extend(ext: number[]): Float64Array {
    const n = this.spec.pieces.length;
    this.i32("T_PIECES", n + ext.length).set(ext, n);
    this.ex.tetrisExtend(this.depth + ext.length, n + ext.length, this.spec.width);
    return this.f64("T_EXT", this.nFirst).slice();
  }

  /** Pieces the beam placed in the last run. */
  get reached(): number {
    return this.ex.tetrisDepth(0);
  }

  /** The best line under each first placement that is still in the beam: after the known pieces, or after the last
   * extension. */
  bestLines(extended: boolean): Map<number, TMove[]> {
    const which = +extended;
    const v = new DataView(this.ex.memory.buffer, this.ex.tetrisNodesAt(which));
    const depth = this.ex.tetrisDepth(which);
    const out = new Map<number, TMove[]>();
    for (let k = 0; k < this.ex.tetrisNodes(which); k++) { // (sorted by value)
      const first = v.getInt32(k * NODE + N_FIRST, true);
      if (out.has(first)) continue;
      const path = Array.from({ length: depth }, (_, d) => v.getUint32(k * NODE + N_PATH + 4 * d, true));
      out.set(first, path.filter((m) => m !== NONE).map(unpack));
    }
    return out;
  }

  /** A line of exactly k known pieces that clears the lowest `rows` rows of a field with nothing above them, or null.
   * maxNodes: move generations it may spend. */
  perfect(o: TObs, useHold: boolean, rows: number, k: number, maxNodes: number): TMove[] | null {
    const pieces = [o.piece, ...o.queue];
    this.owner = null;
    this.u16("T_ROWS", o.board.length).set(o.board);
    this.i32("T_PARAMS", P_LEN).set(attackParams(o.rules));
    this.i32("T_PIECES", pieces.length).set(pieces);
    this.i32("T_SET", 8).set([o.hold, 0, 0, 0, 0, 0, +o.can_hold, +(useHold && o.rules.hold)]);
    return this.ex.tetrisPerfect(rows, k, pieces.length, maxNodes) === 1 ? Array.from(this.i32("T_LINE", k), unpack) : null;
  }

  /** Lines of the best T-spin slot a field holds (0 = none). (Leaves a running search as it is.) */
  tspinSlot(board: TBoard): number {
    this.u16("T_ROWS", board.length).set(board);
    return this.ex.tetrisSlot();
  }
}
