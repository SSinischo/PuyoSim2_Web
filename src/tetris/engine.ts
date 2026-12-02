/** Falling-block player for the shared match engine (port of chainbot/tetris/engine.py). */
import * as tc from "./core";
import { W, H, VIS, T, SPAWN_X, TS_NONE, TS_MINI, TS_FULL, GARBAGE_COLOR, PIECE_NAMES, clearFrames, tMoveFrames } from "./rules";
import { Rng } from "../util/rng";
import type { TObs, TMove } from "../types";
import { tmove } from "../types";
import type { Match } from "../puyo/engine";
import { Inputs, PH_SPAWN, PH_FALL, PH_DEAD, PH_CLEAR, FAR } from "../puyo/phases";
import * as pcore from "../puyo/core";
import { linkFrames } from "../puyo/rules";

export class TPiece {
  rot = 0;
  lock_t = 0;
  resets = 0;
  lowest: number;
  g_acc = 0;
  rotated = false;
  kick = 0;
  constructor(public type: number, public x: number, public y: number) {
    this.lowest = y;
  }
  cells() {
    return tc.pieceCells(this.type, this.rot, this.x, this.y);
  }
}

const _mg = new tc.MoveGen();

/** Every placement available (current piece and, if allowed, the hold swap). */
export function tLegalMoves(o: TObs, mg: tc.MoveGen = _mg): TMove[] {
  const minis = o.rules ? !!o.rules.tspin_minis : true;
  const out = mg.run(o.board, o.piece, minis).map(([x, y, r, s]) => tmove(false, x, y, r, s));
  if (o.can_hold && (!o.rules || o.rules.hold)) {
    const hp = o.hold >= 0 ? o.hold : o.queue.length ? o.queue[0] : -1;
    if (hp >= 0 && hp !== o.piece) for (const [x, y, r, s] of mg.run(o.board, hp, minis)) out.push(tmove(true, x, y, r, s));
  }
  return out;
}

/** The piece a move places. */
export function heldPiece(o: TObs, hold: boolean): number {
  if (!hold) return o.piece;
  return o.hold >= 0 ? o.hold : o.queue[0];
}

type PState = [number, number, number, number]; // x, y, rot, flag
const pkey = (s: PState) => `${s[0]},${s[1]},${s[2]},${s[3]}`;

/** Shortest input sequence ('L','R','B' cw,'A' ccw,'D' soft drop to the floor) from a piece state to a
 * placement (x, y, rot, spin). Prefers a direct hard-drop path when the target is reachable that way. */
export function planPath(board: tc.TBoard, ptype: number, x: number, y: number, rot: number,
  target: [number, number, number, number], minis = true, flag = 0): string[] | null {
  const [tx, ty, tr, tspin] = target;
  const rb = new Int32Array(4);
  const start: PState = [x, y, rot, ptype === T ? flag : 0];
  const rebuild = (prev: Map<string, [string, string] | null>, k: string) => {
    const path: string[] = [];
    let cur = k;
    while (prev.get(cur)) {
      const [p, a] = prev.get(cur)!;
      path.push(a);
      cur = p;
    }
    return path.reverse();
  };

  if (tspin === TS_NONE) {
    const prev = new Map<string, [string, string] | null>([[pkey(start), null]]);
    const q: PState[] = [start];
    let qi = 0;
    while (qi < q.length) {
      const s = q[qi++];
      const [sx, sy, sr, sf] = s;
      if (sx === tx && sr === tr) {
        const ny = tc.dropY(board, ptype, sr, sx, sy);
        if (ny === ty) {
          let ok = true;
          if (ny === sy && ptype === T && sf > 0) {
            if (tc.tspinKind(board, ptype, sr, sx, sy, true, sf === 2 ? 4 : 0, minis) !== TS_NONE) ok = false;
          }
          if (ok) {
            const path = rebuild(prev, pkey(s));
            if (ny < sy) path.push("D");
            return path;
          }
        }
      }
      for (const a of ["L", "R", "B", "A"]) {
        let n: PState;
        if (a === "L" || a === "R") {
          const nx = sx + (a === "L" ? -1 : 1);
          if (!tc.fits(board, ptype, sr, nx, sy)) continue;
          n = [nx, sy, sr, 0];
        } else {
          if (!tc.rotate(board, ptype, sr, sx, sy, a === "B" ? 0 : 1, rb)) continue;
          const nf = ptype === T ? (rb[3] === 4 ? 2 : 1) : 0;
          n = [rb[0], rb[1], rb[2], nf];
        }
        const k = pkey(n);
        if (prev.has(k) || n[1] > H + 2) continue;
        prev.set(k, [pkey(s), a]);
        q.push(n);
      }
    }
  }

  const prev = new Map<string, [string, string] | null>([[pkey(start), null]]);
  const q: PState[] = [start];
  let qi = 0;
  while (qi < q.length) {
    const s = q[qi++];
    const [sx, sy, sr, sf] = s;
    if (sx === tx && sy === ty && sr === tr && !tc.fits(board, ptype, sr, sx, sy - 1)) {
      let spin = TS_NONE;
      if (ptype === T && sf > 0) spin = tc.tspinKind(board, ptype, sr, sx, sy, true, sf === 2 ? 4 : 0, minis);
      if (spin === tspin || (tspin === TS_NONE && ptype !== T)) return rebuild(prev, pkey(s));
    }
    for (const a of ["L", "R", "B", "A", "D"]) {
      let n: PState;
      if (a === "L" || a === "R") {
        const nx = sx + (a === "L" ? -1 : 1);
        if (!tc.fits(board, ptype, sr, nx, sy)) continue;
        n = [nx, sy, sr, 0];
      } else if (a === "B" || a === "A") {
        if (!tc.rotate(board, ptype, sr, sx, sy, a === "B" ? 0 : 1, rb)) continue;
        const nf = ptype === T ? (rb[3] === 4 ? 2 : 1) : 0;
        n = [rb[0], rb[1], rb[2], nf];
      } else {
        const ny = tc.dropY(board, ptype, sr, sx, sy);
        if (ny === sy) continue;
        n = [sx, ny, sr, 0];
      }
      const k = pkey(n);
      if (prev.has(k) || n[1] > H + 2) continue;
      prev.set(k, [pkey(s), a]);
      q.push(n);
    }
  }
  return null;
}

export class TetrisPlayer {
  readonly kind = "tetris" as const;
  rules: import("./rules").TetrisRules;
  board = tc.newTBoard();
  colors = new Int8Array(W * H);
  clear_colors_before: Int8Array | null = null;
  score = 0;
  piece_idx = 0;
  hold_piece = -1;
  can_hold = true;
  b2b = 0;
  combo = -1;
  gauge = 0;
  garbage: [number, number, boolean][] = []; // [lines, attack id, ready], oldest first
  frac = 0;
  hole: number;
  last_attack = -1;
  grng: Rng;
  phase = PH_SPAWN;
  phase_start = 0;
  phase_end = 0;
  piece: TPiece | null = null;
  inp = new Inputs();
  planned: TMove | null = null;
  alive = true;
  gravity = true;
  turn_id = 0;
  turn_held = false;
  turn_obs: TObs | null = null;
  spawn_frame = 0;
  ihs = false;
  irs = 0;
  leftover = 0;
  all_clear = false;
  clear_rows: number[] = [];
  clear_info: any = null;
  last_lock_cells: [number, number][] = [];
  moves = 0;
  lines = 0;
  max_chain = 0;
  chains: number[] = [];
  sent = 0;
  received = 0;
  tspins = 0;
  tsts = 0;
  b2b_clears = 0;
  tetrises = 0;
  pcs = 0;
  max_attack = 0;
  last_chain = 0;
  last_chain_frame = -1e9;
  chain = 0;
  mark = new Int8Array(0);

  constructor(public m: Match, public idx: number) {
    this.rules = m.trules;
    this.hole = m.rng.integers(W);
    this.grng = new Rng(m.seed * 31 + 17 + idx);
  }

  get pending() {
    let n = 0;
    for (const g of this.garbage) if (g[2]) n += g[0];
    return n;
  }

  get incoming() {
    let n = 0;
    for (const g of this.garbage) if (!g[2]) n += g[0];
    return n;
  }

  queued() {
    let n = 0;
    for (const g of this.garbage) n += g[0];
    return n;
  }

  receive(lines: number, attackId: number, ready: boolean) {
    if (lines > 0) this.garbage.push([Math.trunc(lines), attackId, ready]);
  }

  makeReady() {
    for (const g of this.garbage) g[2] = true;
  }

  /** Offset queued garbage with n lines of attack (ready garbage first). Returns lines used. */
  cancel(n: number): number {
    let used = 0;
    for (const wantReady of [true, false]) {
      for (const g of this.garbage) {
        if (n <= 0) break;
        if (g[2] !== wantReady || g[0] <= 0) continue;
        const d = Math.min(n, g[0]);
        g[0] -= d;
        n -= d;
        used += d;
      }
    }
    this.garbage = this.garbage.filter((g) => g[0] > 0);
    return used;
  }

  setPhase(phase: number, dur: number) {
    this.phase = phase;
    this.phase_start = this.m.frame;
    this.phase_end = Math.trunc(this.m.frame + dur);
  }

  waiting() {
    return this.phase === PH_FALL && this.planned === null;
  }

  queue(n?: number): number[] {
    const k = n === undefined ? this.rules.next_count : n;
    return Array.from({ length: k }, (_, i) => this.m.piece(this.piece_idx + i));
  }

  die(why: string) {
    this.alive = false;
    this.piece = null;
    this.setPhase(PH_DEAD, FAR);
    this.m.events.push([this.m.frame, this.idx, "dead", why]);
  }

  newPiece(ptype: number): boolean {
    const sp = new Int32Array(2);
    if (!tc.spawnState(this.board, ptype, sp)) {
      this.die("block out");
      return false;
    }
    this.piece = new TPiece(ptype, sp[0], sp[1]);
    return true;
  }

  /** Presses during a line clear or the entry delay are applied as the next piece appears (IHS / IRS). */
  buffer_inputs() {
    const inp = this.inp;
    if (inp.hold) this.ihs = true;
    if (inp.cw) this.irs++;
    if (inp.ccw) this.irs--;
    inp.clear();
  }

  spawn() {
    const ptype = this.m.piece(this.piece_idx);
    this.piece_idx++;
    if (!this.newPiece(ptype)) return;
    this.can_hold = true;
    this.planned = null;
    this.turn_id++;
    this.turn_held = false;
    this.spawn_frame = this.m.frame;
    this.setPhase(PH_FALL, FAR);
    const ihs = this.ihs;
    const irs = ((this.irs % 4) + 4) % 4;
    this.ihs = false;
    this.irs = 0;
    if (ihs) {
      this.doHold();
      if (!this.alive || this.piece === null) return;
    }
    if (irs === 3) this.rotate(-1);
    else for (let i = 0; i < irs; i++) this.rotate(1);
    this.turn_obs = this.m.record_locks ? this.observe() : null;
    this.m.events.push([this.m.frame, this.idx, "spawn", null]);
  }

  doHold(): boolean {
    if (!(this.rules.hold && this.can_hold && this.piece !== null)) return false;
    const cur = this.piece.type;
    let nxt: number;
    if (this.hold_piece >= 0) nxt = this.hold_piece;
    else {
      nxt = this.m.piece(this.piece_idx);
      this.piece_idx++;
    }
    this.hold_piece = cur;
    this.can_hold = false;
    this.turn_held = true;
    this.newPiece(nxt);
    this.m.events.push([this.m.frame, this.idx, "hold", cur]);
    return true;
  }

  grounded() {
    const p = this.piece!;
    return !tc.fits(this.board, p.type, p.rot, p.x, p.y - 1);
  }

  movedOnGround() {
    const p = this.piece!;
    if (this.grounded() && p.resets < this.m.ttiming.move_resets) {
      p.resets++;
      p.lock_t = 0;
    }
  }

  shift(dx: number): boolean {
    const p = this.piece!;
    if (tc.fits(this.board, p.type, p.rot, p.x + dx, p.y)) {
      p.x += dx;
      p.rotated = false;
      this.movedOnGround();
      return true;
    }
    return false;
  }

  rotate(d: number): boolean {
    const p = this.piece!;
    const out = new Int32Array(4);
    if (tc.rotate(this.board, p.type, p.rot, p.x, p.y, d > 0 ? 0 : 1, out)) {
      p.x = out[0];
      p.y = out[1];
      p.rot = out[2];
      p.kick = out[3];
      p.rotated = true;
      this.movedOnGround();
      return true;
    }
    return false;
  }

  tickPiece() {
    const inp = this.inp;
    const t = this.m.ttiming;
    if (inp.hold) {
      this.doHold();
      if (!this.alive || this.piece === null) return;
    }
    const p = this.piece!;
    if (inp.ccw) this.rotate(-1);
    if (inp.cw) this.rotate(1);
    if (inp.left) this.shift(-1);
    if (inp.right) this.shift(1);
    if (inp.hard && this.rules.hard_drop) {
      const ny = tc.dropY(this.board, p.type, p.rot, p.x, p.y);
      if (ny < p.y) {
        this.score += 2 * (p.y - ny);
        p.rotated = false;
        p.y = ny;
      }
      this.lock();
      return;
    }
    if (this.gravity || inp.down) {
      let g = 1.0 / Math.max(0.01, t.gravity);
      if (inp.down) g *= Math.max(1.0, t.soft_drop);
      p.g_acc += g;
      while (p.g_acc >= 1.0) {
        if (tc.fits(this.board, p.type, p.rot, p.x, p.y - 1)) {
          p.y--;
          p.g_acc -= 1.0;
          p.rotated = false;
          if (inp.down) this.score++;
          if (p.y < p.lowest) {
            p.lowest = p.y;
            p.lock_t = 0;
            p.resets = 0;
          }
        } else {
          p.g_acc = 0;
          break;
        }
      }
    }
    if (this.gravity && this.grounded()) {
      p.lock_t++;
      if (p.lock_t >= t.lock_delay || p.resets >= t.move_resets) this.lock();
    }
  }

  lock(spinOverride: number | null = null) {
    const m = this.m;
    const p = this.piece!;
    let ev: any = null;
    if (m.record_locks) {
      const mv = tmove(this.turn_held, p.x, p.y, p.rot, TS_NONE);
      const obs = this.turn_obs !== null ? this.turn_obs : this.observe();
      ev = [m.frame, this.idx, "lock", [mv, obs]];
      m.events.push(ev);
    }
    const spin = spinOverride !== null ? spinOverride
      : tc.tspinKind(this.board, p.type, p.rot, p.x, p.y, p.rotated, p.kick, this.rules.tspin_minis);
    if (ev) ev[3][0].spin = spin;
    const cells = p.cells();
    this.last_lock_cells = cells;
    const lockOut = cells.every(([, cy]) => cy >= VIS);
    for (const [cx, cy] of cells) if (cy >= 0 && cy < H) this.colors[cx * H + cy] = p.type + 1;
    const rows = tc.lock(this.board, p.type, p.rot, p.x, p.y);
    this.clear_rows = rows;
    const lines = rows.length;
    this.piece = null;
    this.planned = null;
    this.moves++;
    if (lines) {
      this.clear_colors_before = this.colors.slice();
      tc.clearColors(this.colors, rows);
    }
    if (this.rules.lock_out && lockOut && lines === 0) {
      this.die("lock out");
      return;
    }
    const pc = lines > 0 && tc.isEmpty(this.board);
    const out = new Int32Array(6);
    tc.attack(lines, spin, this.b2b, this.combo, pc, m.tparams, out);
    const [att, gauge, b2bAfter, comboAfter, pts, difficult] = Array.from(out);
    const b2bKept = !!(difficult && this.b2b);
    this.b2b = lines ? b2bAfter : this.b2b;
    this.combo = comboAfter;
    this.score += pts * Math.max(1, this.rules.score_level);
    this.lines += lines;
    if (lines) {
      this.max_chain = Math.max(this.max_chain, comboAfter + 1);
      if (spin === TS_FULL) {
        this.tspins++;
        if (lines === 3) this.tsts++;
      }
      if (b2bKept) this.b2b_clears++;
      if (lines === 4) this.tetrises++;
      if (pc) this.pcs++;
      this.chains.push(att);
      this.max_attack = Math.max(this.max_attack, att);
      this.last_chain = comboAfter + 1;
      this.last_chain_frame = m.frame;
    }
    this.clear_info = { lines, spin, b2b: b2bKept, combo: comboAfter, pc, attack: att, piece: p.type, frame: m.frame };
    if (lines || spin !== TS_NONE) m.events.push([m.frame, this.idx, "clear", this.clear_info]);
    m.onTetrisLock(this, lines, att, gauge);
    if (lines) this.setPhase(PH_CLEAR, clearFrames(m.ttiming, lines, pc));
    else this.afterClear();
  }

  /** After the clear animation (or a lock that cleared nothing): ready garbage rises, then the entry delay. */
  afterClear() {
    const m = this.m;
    const r = this.rules;
    const cap = r.garbage_cap > 0 ? r.garbage_cap : 1e6;
    let nTotal = 0;
    let over = false;
    while (this.garbage.length && this.garbage[0][2] && nTotal < cap) {
      const g = this.garbage[0];
      const n = Math.min(g[0], cap - nTotal);
      for (let k = 0; k < n; k++) {
        if (g[1] !== this.last_attack) {
          if (this.last_attack !== -1 && this.grng.random() < r.hole_change_attack) this.hole = this.otherHole();
          this.last_attack = g[1];
        } else if (this.grng.random() < r.hole_change_line) this.hole = this.otherHole();
        over = tc.addGarbage(this.board, 1, this.hole) || over;
        for (let x = 0; x < W; x++) {
          for (let y = H - 1; y >= 1; y--) this.colors[x * H + y] = this.colors[x * H + y - 1];
          this.colors[x * H] = GARBAGE_COLOR;
        }
        this.colors[this.hole * H] = 0;
      }
      g[0] -= n;
      nTotal += n;
      if (g[0] <= 0) this.garbage.shift();
    }
    if (nTotal) {
      this.received += nTotal;
      m.events.push([m.frame, this.idx, "garbage", nTotal]);
    }
    if (over) {
      this.die("garbage out");
      return;
    }
    this.setPhase(PH_SPAWN, m.ttiming.are);
  }

  otherHole(): number {
    const k = this.grng.integers(W - 1);
    return k < this.hole ? k : k + 1;
  }

  advance() {
    const ph = this.phase;
    if (ph === PH_SPAWN) this.spawn();
    else if (ph === PH_CLEAR) this.afterClear();
    else if (ph === PH_FALL && this.planned !== null) {
      const mv = this.planned;
      if (mv.hold) {
        this.doHold();
        if (!this.alive) return;
      }
      const p = this.piece;
      if (p === null) return;
      p.x = mv.x;
      p.y = mv.y;
      p.rot = mv.rot;
      this.lock(mv.spin);
    }
  }

  /** Frames an input-driven player needs to steer and drop a piece to a placement. */
  placeFrames(mv: TMove, delay = 0): number {
    const t = this.m.ttiming;
    const n = Math.abs(mv.x - SPAWN_X) + [0, 1, 2, 1][mv.rot] + (mv.hold ? 1 : 0);
    let f = 1 + t.ai_input_interval * n + Math.trunc(delay) + Math.trunc(t.ai_delay);
    if (mv.spin !== TS_NONE) f += Math.trunc(1.8 * Math.max(0, 19 - mv.y)) + 2 * t.ai_input_interval;
    return f;
  }

  observe(): TObs {
    const m = this.m;
    const qoff = this.piece !== null ? 0 : 1;
    const o: TObs = {
      kind: "tetris",
      board: this.board.slice(),
      piece: this.piece !== null ? this.piece.type : m.piece(this.piece_idx),
      queue: Array.from({ length: this.rules.next_count }, (_, k) => m.piece(this.piece_idx + qoff + k)),
      cheat_queue: Array.from({ length: 15 }, (_, k) => m.piece(this.piece_idx + qoff + k)),
      hold: this.hold_piece,
      can_hold: this.can_hold && this.rules.hold,
      b2b: this.b2b,
      combo: this.combo,
      pending: this.pending,
      incoming: this.incoming,
      score: this.score,
      frame: m.frame,
      move_no: this.moves,
      gauge: this.gauge,
      rules: this.rules,
      move_frames: tMoveFrames(m.ttiming),
      link_frames: linkFrames(m.timing),
      score_battle: !!m.rules.score_battle,
      attack_mult: m.tetrisAttackMult(),
      bag_left: null,
      solo: true,
      opp_eta: 0,
      opp_gauge: 0,
      opp_threat: 0,
      incoming_final: 0,
      opp_kind: null,
      opp_board: null,
      opp_pending: 0,
      opp_height: 0,
      opp_b2b: 0,
      opp_combo: -1,
      opp_score: 0,
    };
    if (this.rules.randomizer === "bag") {
      const last = this.piece_idx + qoff + this.rules.next_count - 1;
      const start = last - (last % 7);
      const shown = new Set<number>();
      for (let k = start; k <= last; k++) shown.add(m.piece(k));
      o.bag_left = [0, 1, 2, 3, 4, 5, 6].filter((k) => !shown.has(k));
    }
    const opp = m.opponent(this);
    o.solo = opp === null;
    o.incoming_final = o.pending + o.incoming;
    if (opp === null) return o;
    if (opp.kind === "tetris") {
      o.opp_kind = "tetris";
      o.opp_board = opp.board.slice();
      o.opp_pending = opp.queued();
      const hs = new Int32Array(W);
      tc.heights(opp.board, hs);
      o.opp_height = Math.max(...hs);
      o.opp_b2b = opp.b2b;
      o.opp_combo = opp.combo;
      o.opp_score = opp.score;
      o.opp_gauge = opp.gauge;
    } else {
      o.opp_kind = "puyo";
      o.opp_board = opp.board.slice();
      o.opp_pending = opp.pending + opp.incoming;
      const hs = new Int32Array(6);
      pcore.getHeights(opp.board, hs);
      o.opp_height = Math.max(...hs);
      o.opp_score = opp.score;
      const [eta, extra] = m.chainProjection(opp);
      o.opp_eta = eta;
      if (!m.rules.score_battle && extra) {
        const nuis = Math.floor((extra + opp.leftover) / Math.max(1, m.targetPoints()));
        o.opp_threat = m.nuisanceToLines(this, nuis, true);
        o.incoming_final += o.opp_threat;
      }
    }
    return o;
  }
}

export const pieceName = (p: number) => (p >= 0 && p < 7 ? PIECE_NAMES[p] : "-");

/** 'T-spin double', 'Tetris', 'B2B T-spin triple', 'perfect clear' ... */
export function describeClear(info: any): string {
  if (!info) return "";
  const lines = info.lines, spin = info.spin;
  const words = ["", "single", "double", "triple", "Tetris"];
  let s: string;
  if (spin === TS_FULL) s = "T-spin " + ["zero", "single", "double", "triple"][Math.min(lines, 3)];
  else if (spin === TS_MINI) s = "mini T-spin" + (lines ? " " + words[lines] : "");
  else s = lines < 4 ? words[lines] : "Tetris";
  if (info.b2b) s = "B2B " + s;
  if (info.pc) s += " + perfect clear";
  if ((info.combo ?? -1) >= 1) s += `, ${info.combo} combo`;
  return s.trim();
}
