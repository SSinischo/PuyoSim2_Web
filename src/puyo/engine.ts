/** Game engine: piece control, the per-player turn state machine and the two-player match
 * (port of chainbot/engine.py). One Match class is driven in real time (tick) and headless (advance /
 * applyMove); both share every rule transition. */
import * as core from "./core";
import {
  W, H, SPAWN_X, SPAWN_Y, Rules, Timing, defaultRules, defaultTiming, makeSequence, moveIndex, targetAt,
  settleFrames, dropFrames, garbageFrames, linkFrames, moveFrames,
} from "./rules";
import { Rng, randomSeed } from "../util/rng";
import type { PuyoObs, Obs, TMove, Game } from "../types";
import { tmoveEq } from "../types";
import {
  TetrisRules, TetrisTiming, defaultTetrisRules, defaultTetrisTiming, makePieces, gaugeNuisance, VIS as TVIS,
  W as TW,
} from "../tetris/rules";
import * as tcore from "../tetris/core";
import { TetrisPlayer, tLegalMoves } from "../tetris/engine";

import { PH_SPAWN, PH_FALL, PH_SETTLE, PH_POP, PH_DROP, PH_GARBAGE, PH_DEAD, FAR, Inputs } from "./phases";
export * from "./phases";
export const DX = [0, 1, 0, -1];
export const DY = [1, 0, -1, 0];

export type GameEvent = [number, number, string, any];

// ----------------------------------------------------------------------------- piece mechanics
export function cellFree(b: Int8Array, x: number, y: number): boolean {
  return x >= 0 && x < W && y >= 0 && y <= H && (y >= H || b[x * H + y] === 0);
}

export function fits(b: Int8Array, x: number, y: number, rot: number): boolean {
  return cellFree(b, x, y) && cellFree(b, x + DX[rot], y + DY[rot]);
}

export function tryShift(b: Int8Array, x: number, y: number, rot: number, dx: number): number | null {
  return fits(b, x + dx, y, rot) ? x + dx : null;
}

/** Rotate by d (+1 clockwise). Returns [x, y, rot, armed] or null if nothing changes. Handles wall kicks,
 * floor kicks and quick turns (a second press flips a pair boxed in on both sides). */
export function tryRotate(b: Int8Array, x: number, y: number, rot: number, d: number, armed: boolean):
  [number, number, number, boolean] | null {
  const nr = (((rot + d) % 4) + 4) % 4;
  if (fits(b, x, y, nr)) return [x, y, nr, false];
  if (nr === 1 || nr === 3) {
    const kx = x - DX[nr];
    if (fits(b, kx, y, nr)) return [kx, y, nr, false];
    if (armed) {
      const fr = (rot + 2) % 4;
      if (fits(b, x, y, fr)) return [x, y, fr, false];
      if (fr === 2 && y + 1 <= H - 1 && fits(b, x, y + 1, fr)) return [x, y + 1, fr, false];
      return null;
    }
    return [x, y, rot, true];
  }
  if (nr === 2 && y + 1 <= H - 1 && fits(b, x, y + 1, nr)) return [x, y + 1, nr, false];
  return null;
}

/** Shortest input sequence ('L','R','A' ccw,'B' cw) to a target column and rotation, ignoring gravity. */
export function planInputs(b: Int8Array, x: number, y: number, rot: number, tx: number, trot: number,
  armed = false): string[] | null {
  if (x === tx && rot === trot) return [];
  const key = (s: [number, number, number, boolean]) => `${s[0]},${s[1]},${s[2]},${s[3] ? 1 : 0}`;
  const start: [number, number, number, boolean] = [x, y, rot, armed];
  const prev = new Map<string, [string, string] | null>();
  const states = new Map<string, [number, number, number, boolean]>();
  prev.set(key(start), null);
  states.set(key(start), start);
  const queue = [start];
  let i = 0;
  while (i < queue.length) {
    const s = queue[i++];
    const [sx, sy, sr, sa] = s;
    for (const act of ["L", "R", "B", "A"]) {
      let n: [number, number, number, boolean];
      if (act === "L" || act === "R") {
        const nx = tryShift(b, sx, sy, sr, act === "L" ? -1 : 1);
        if (nx === null) continue;
        n = [nx, sy, sr, false];
      } else {
        const r = tryRotate(b, sx, sy, sr, act === "B" ? 1 : -1, sa);
        if (r === null) continue;
        n = r;
      }
      const k = key(n);
      if (prev.has(k)) continue;
      prev.set(k, [key(s), act]);
      states.set(k, n);
      if (n[0] === tx && n[2] === trot) {
        const path: string[] = [];
        let cur = k;
        while (prev.get(cur)) {
          const [p, a] = prev.get(cur)!;
          path.push(a);
          cur = p;
        }
        return path.reverse();
      }
      queue.push(n);
    }
  }
  return null;
}

export class Piece {
  x = SPAWN_X;
  y = SPAWN_Y;
  rot = 0;
  fall_t = 0;
  lock_t = 0;
  armed = false;
  constructor(public ca: number, public cc: number) {}
  cells(): [number, number, number][] {
    return [
      [this.x, this.y, this.ca],
      [this.x + DX[this.rot], this.y + DY[this.rot], this.cc],
    ];
  }
}

// ----------------------------------------------------------------------------- player
export class Player {
  readonly kind = "puyo" as const;
  board = core.newBoard();
  mark = new Int8Array(W * H);
  fall = new Int8Array(W * H);
  hs = new Int32Array(W);
  score = 0;
  pair_idx = 0;
  pending = 0; // garbage ready to fall on this player
  incoming = 0; // garbage from an opponent chain that is still running
  leftover = 0; // nuisance points carried to the next pop
  all_clear = false;
  phase = PH_SPAWN;
  phase_start = 0;
  phase_end = 0;
  chain = 0;
  chain_score = 0;
  chain_sent = 0;
  piece: Piece | null = null;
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
  last_chain = 0;
  last_chain_frame = -1e9;

  constructor(public m: Match, public idx: number) {}

  setPhase(phase: number, dur: number) {
    this.phase = phase;
    this.phase_start = this.m.frame;
    this.phase_end = Math.trunc(this.m.frame + dur);
  }

  waiting() {
    return this.phase === PH_FALL && this.planned === null;
  }

  spawn() {
    const m = this.m;
    if (this.board[SPAWN_X * H + SPAWN_Y] !== 0) {
      this.alive = false;
      this.piece = null;
      this.setPhase(PH_DEAD, FAR);
      m.events.push([m.frame, this.idx, "dead", null]);
      return;
    }
    const [a, c] = m.pair(this.pair_idx);
    this.piece = new Piece(a, c);
    this.planned = null;
    this.turn_id++;
    this.setPhase(PH_FALL, FAR);
    m.events.push([m.frame, this.idx, "spawn", null]);
  }

  shift(dx: number) {
    const p = this.piece!;
    const nx = tryShift(this.board, p.x, p.y, p.rot, dx);
    if (nx !== null) {
      p.x = nx;
      p.armed = false;
    }
  }

  rotate(d: number) {
    const p = this.piece!;
    const r = tryRotate(this.board, p.x, p.y, p.rot, d, p.armed);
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
      while (fits(b, p.x, p.y - 1, p.rot)) {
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
        if (fits(b, p.x, p.y - 1, p.rot)) {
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
        if (fits(b, p.x, p.y - 1, p.rot)) p.y--;
      }
      if (!fits(b, p.x, p.y - 1, p.rot)) {
        p.lock_t++;
        if (p.lock_t >= t.lock_delay) this.lock();
      }
    }
  }

  lock() {
    const m = this.m;
    const p = this.piece!;
    if (m.record_locks) m.events.push([m.frame, this.idx, "lock", [p.x, p.rot, m.observe(this.idx)]]);
    core.getHeights(this.board, this.hs);
    this.fall.fill(0);
    let mx = 0;
    const cells = p.cells().sort((a, b) => a[1] - b[1]);
    for (const [cx, cy, col] of cells) {
      const ly = core.dropBlob(this.board, this.hs, cx, col);
      if (ly >= 0) {
        this.fall[cx * H + ly] = Math.max(0, cy - ly);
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
    const [score, n] = core.findPops(this.board, this.mark, this.chain + 1);
    if (n > 0) {
      this.chain++;
      this.score += score;
      this.chain_score += score;
      m.onPop(this, score);
      m.events.push([m.frame, this.idx, "chain", [this.chain, score]]);
      this.setPhase(PH_POP, t.pop);
      return;
    }
    if (this.chain > 0) {
      this.max_chain = Math.max(this.max_chain, this.chain);
      this.chains.push(this.chain);
      this.last_chain = this.chain;
      this.last_chain_frame = m.frame;
      m.onChainEnd(this);
      m.events.push([m.frame, this.idx, "chain_end", [this.chain, this.chain_score, this.chain_sent]]);
      let any = false;
      for (let x = 0; x < W; x++) if (this.board[x * H] !== 0) any = true;
      if (!any) {
        this.all_clear = true;
        this.all_clears++;
        m.events.push([m.frame, this.idx, "all_clear", null]);
      }
    }
    m.landAttacks();
    if (this.pending > 0 && !(this.chain > 0 && m.rules.fever_garbage)) {
      const n2 = Math.min(this.pending, m.rules.max_garbage_drop);
      this.pending -= n2;
      this.received += n2;
      core.getHeights(this.board, this.hs);
      const perm = Int8Array.from(m.rng.permutation(W));
      core.dropGarbage(this.board, this.hs, n2, perm, this.fall);
      m.events.push([m.frame, this.idx, "garbage", n2]);
      const falls: [number, number][] = [];
      for (let x = 0; x < W; x++) {
        let mxf = 0;
        for (let y = 0; y < H; y++) mxf = Math.max(mxf, this.fall[x * H + y]);
        if (mxf > 0) falls.push([x, mxf]);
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
      core.removeMarked(this.board, this.mark);
      const mx = core.gravity(this.board, this.fall);
      this.setPhase(PH_DROP, dropFrames(this.m.timing, mx));
    } else if (ph === PH_GARBAGE) this.setPhase(PH_SPAWN, this.m.timing.next_delay);
    else if (ph === PH_FALL && this.planned !== null) {
      const [x, rot] = this.planned;
      const p = this.piece!;
      p.x = x;
      p.rot = rot;
      core.getHeights(this.board, this.hs);
      const land = Math.max(this.hs[x], this.hs[x + DX[rot]]) + (rot === 2 ? 1 : 0);
      p.y = land;
      this.score += Math.max(0, SPAWN_Y - p.y);
      this.lock();
    }
  }

  buffer_inputs() {}
}

export type AnyPlayer = Player | TetrisPlayer;

// ----------------------------------------------------------------------------- match
export interface MatchOptions {
  rules?: Rules;
  timing?: Timing;
  seed?: number | null;
  record_locks?: boolean;
  kinds?: Game[];
  trules?: TetrisRules;
  ttiming?: TetrisTiming;
}

export class Match {
  rules: Rules;
  timing: Timing;
  trules: TetrisRules;
  ttiming: TetrisTiming;
  tparams: Int32Array;
  kinds: Game[];
  seed: number;
  seq: Int8Array;
  pieces: Int8Array;
  rng: Rng;
  attack_id = 0;
  frame = 0;
  winner: number | null = null; // null while running; 0/1 = that player won; -1 = draw / solo over
  over = false;
  events: GameEvent[] = [];
  record_locks: boolean;
  max_frames = 0;
  players: AnyPlayer[];
  /** Falling-block attacks on their way: [frame it lands, Puyo player, nuisance]. */
  private transit: [number, number, number][] = [];
  private _mark = new Int8Array(W * H);
  private _fall = new Int8Array(W * H);
  private _info = new Int32Array(4);

  constructor(o: MatchOptions = {}) {
    this.rules = o.rules || defaultRules();
    this.timing = o.timing || defaultTiming();
    this.trules = o.trules || defaultTetrisRules();
    this.ttiming = o.ttiming || defaultTetrisTiming();
    this.tparams = tcore.attackParams(this.trules);
    this.kinds = o.kinds && o.kinds.length ? [...o.kinds] : ["puyo", "puyo"];
    this.seed = o.seed === undefined || o.seed === null ? randomSeed() : Math.trunc(o.seed);
    this.seq = makeSequence(this.seed, this.rules.colors, 128, this.rules.first_pairs_3_colors);
    this.pieces = makePieces(this.seed, 1400, this.trules.randomizer);
    this.rng = new Rng(this.seed + 7919);
    this.record_locks = !!o.record_locks;
    this.players = this.kinds.map((k, i) => (k === "tetris" ? new TetrisPlayer(this, i) : new Player(this, i)));
  }

  pair(idx: number): [number, number] {
    const n = this.seq.length / 2;
    const k = idx % n;
    return [this.seq[2 * k], this.seq[2 * k + 1]];
  }

  /** Falling-block piece type at a position of the shared sequence (extended as needed). */
  piece(idx: number): number {
    while (idx >= this.pieces.length) {
      const more = makePieces(this.seed + this.pieces.length, this.pieces.length, this.trules.randomizer);
      const n = new Int8Array(this.pieces.length + more.length);
      n.set(this.pieces);
      n.set(more, this.pieces.length);
      this.pieces = n;
    }
    return this.pieces[idx];
  }

  opponent(p: { idx: number }): AnyPlayer | null {
    return this.players.length === 2 ? this.players[1 - p.idx] : null;
  }

  targetPoints() {
    return targetAt(this.rules, this.frame);
  }

  // -- garbage exchange
  onPop(p: Player, score: number) {
    const r = this.rules;
    let pts = score + p.leftover;
    if (p.all_clear) {
      p.all_clear = false;
      p.score += r.all_clear_bonus;
      p.chain_score += r.all_clear_bonus;
      pts += r.all_clear_bonus;
    }
    const opp = this.opponent(p);
    if (r.score_battle) {
      if (opp !== null && p.score - opp.score >= r.score_battle_margin && this.winner === null) this.winner = p.idx;
      return;
    }
    const tp = this.targetPoints();
    let n = Math.floor(pts / tp);
    p.leftover = pts % tp;
    p.chain_sent += n;
    if (n && p.pending) {
      const d = Math.min(n, p.pending);
      p.pending -= d;
      n -= d;
    }
    if (n && p.incoming) {
      const d = Math.min(n, p.incoming);
      p.incoming -= d;
      n -= d;
    }
    if (n) {
      p.sent += n;
      if (opp !== null) {
        if (opp.kind === "tetris") {
          this.attack_id++;
          opp.receive(this.nuisanceToLines(opp, n), this.attack_id, false);
        } else {
          opp.incoming += n;
        }
      }
    }
  }

  onChainEnd(p: Player) {
    const opp = this.opponent(p);
    if (opp === null) return;
    if (opp.kind === "tetris") opp.makeReady();
    else if (opp.incoming) {
      opp.pending += opp.incoming;
      opp.incoming = 0;
    }
  }

  /** Nuisance puyo -> garbage lines for a falling-block player (fractions carry over). */
  nuisanceToLines(tp: TetrisPlayer, n: number, peek = false): number {
    const per = Math.max(1, Math.trunc(this.trules.nuisance_per_line));
    const total = tp.frac + n / per;
    const lines = Math.trunc(total + 1e-9);
    if (!peek) tp.frac = total - lines;
    return lines;
  }

  tetrisAttackMult(): number {
    if (!this.trules.pvt_margin) return 1.0;
    return this.rules.target_points / Math.max(1, this.targetPoints());
  }

  /** Nuisance a falling-block opponent has charged in its gauge against Puyo player p (sent when its combo ends); 0
   * against anyone else. */
  storedAttack(p: AnyPlayer): number {
    const opp = this.opponent(p);
    if (opp === null || opp.kind !== "tetris" || p.kind === "tetris" || !opp.gauge) return 0;
    return Math.trunc(gaugeNuisance(opp.gauge) * this.tetrisAttackMult());
  }

  /** Falling-block attacks on a Puyo player that have reached its tray become garbage that can fall (less whatever the
   * Puyo player offset while they were on their way). */
  landAttacks() {
    this.transit = this.transit.filter(([due, idx, n]) => {
      if (this.frame < due) return true;
      const p = this.players[idx] as Player;
      const d = Math.min(n, p.incoming);
      p.incoming -= d;
      p.pending += d;
      return false;
    });
  }

  /** A falling-block piece locked: its attack offsets its own queued garbage, then goes to the opponent. */
  onTetrisLock(p: TetrisPlayer, lines: number, att: number, gauge: number) {
    const opp = this.opponent(p);
    if (this.rules.score_battle) {
      if (opp !== null && p.score - opp.score >= this.rules.score_battle_margin && this.winner === null)
        this.winner = p.idx;
      return;
    }
    const used = lines && att > 0 ? p.cancel(att) : 0;
    const rest = att - used;
    if (opp === null) return;
    if (opp.kind === "tetris") {
      if (rest > 0) {
        this.attack_id++;
        opp.receive(rest, this.attack_id, true);
        p.sent += rest;
        this.events.push([this.frame, p.idx, "attack", rest]);
      }
      return;
    }
    if (lines && this.trules.pvt_gauge) {
      p.gauge += Math.max(0, gauge - used);
      return;
    }
    let send: number;
    if (!this.trules.pvt_gauge) send = lines ? Math.max(0, gauge - used) : 0;
    else {
      send = p.gauge;
      p.gauge = 0;
    }
    if (send > 0) {
      const nuis = Math.trunc(gaugeNuisance(send) * this.tetrisAttackMult());
      p.sent += nuis;
      // on its way (it can be offset meanwhile) until it lands in the tray, as in Puyo Puyo Tetris 2
      opp.incoming += nuis;
      this.transit.push([this.frame + this.ttiming.attack_travel, opp.idx, nuis]);
      this.events.push([this.frame, p.idx, "attack", nuis]);
    }
  }

  /** [frames until p's running chain ends, score it will still make]. Exact simulation. */
  chainProjection(p: Player): [number, number] {
    if (p.phase !== PH_SETTLE && p.phase !== PH_POP && p.phase !== PH_DROP) return [0, 0];
    const b = p.board.slice();
    if (p.phase === PH_POP) {
      core.removeMarked(b, p.mark.slice());
      core.gravity(b, this._fall);
    }
    const score = core.resolve(b, this._mark, this._fall, this._info, p.chain);
    const steps = this._info[0] - p.chain;
    if (p.chain === 0 && steps === 0) return [0, 0];
    const frames = Math.max(0, p.phase_end - this.frame) + steps * linkFrames(this.timing, 2);
    return [frames, score];
  }

  observe(idx: number): Obs {
    const p = this.players[idx];
    if (p.kind === "tetris") return p.observe();
    const opp = this.opponent(p);
    const pairs: [number, number][] = [0, 1, 2].map((i) => this.pair(p.pair_idx + i));
    const o: PuyoObs = {
      kind: "puyo",
      opp_kind: opp === null ? null : opp.kind,
      opp_room: 0,
      opp_tboard: opp !== null && opp.kind === "tetris" ? opp.board.slice() : null,
      board: p.board.slice(),
      pairs,
      cheat_pairs: Array.from({ length: 12 }, (_, i) => this.pair(p.pair_idx + i)),
      opp_cheat_pairs: null,
      pending_ready: p.pending,
      pending: p.pending + p.incoming,
      score: p.score,
      all_clear: p.all_clear,
      frame: this.frame,
      target_points: this.targetPoints(),
      colors: this.rules.colors,
      move_no: p.moves,
      score_battle: this.rules.score_battle,
      score_margin: this.rules.score_battle_margin,
      fever: !!this.rules.fever_garbage,
      link_frames: linkFrames(this.timing),
      move_frames: moveFrames(this.timing),
      solo: opp === null,
      opp_board: core.newBoard(),
      opp_pairs: pairs,
      opp_pending: 0,
      opp_score: 0,
      opp_all_clear: false,
      opp_eta: 0,
      incoming_final: 0,
    };
    if (opp === null) return o;
    if (opp.kind === "tetris") {
      const per = Math.max(1, Math.trunc(this.trules.nuisance_per_line));
      const hs0 = new Int32Array(TW);
      tcore.heights(opp.board, hs0);
      let mh = 0;
      for (let i = 0; i < TW; i++) mh = Math.max(mh, hs0[i]);
      const rows = Math.min(12, Math.round((mh * 12) / TVIS));
      for (let x = 0; x < W; x++) for (let y = 0; y < rows; y++) o.opp_board[x * H + y] = 6;
      o.opp_pending = opp.queued() * per;
      o.opp_score = opp.score;
      o.opp_room = Math.max(0, TVIS - mh - opp.queued()) * per;
      o.incoming_final = o.pending + this.storedAttack(p);
      return o;
    }
    o.opp_board = opp.board.slice();
    if (opp.phase === PH_POP) for (let i = 0; i < W * H; i++) if (opp.mark[i] !== 0) o.opp_board[i] = 0;
    o.opp_pairs = [0, 1, 2].map((i) => this.pair(opp.pair_idx + i));
    o.opp_cheat_pairs = Array.from({ length: 12 }, (_, i) => this.pair(opp.pair_idx + i));
    o.opp_pending = opp.pending + opp.incoming;
    o.opp_score = opp.score;
    o.opp_all_clear = opp.all_clear;
    const [eta, extra] = this.chainProjection(opp);
    o.opp_eta = eta;
    const sent = this.rules.score_battle ? 0 : Math.floor((extra + opp.leftover) / o.target_points);
    o.incoming_final = o.pending + Math.max(0, sent - opp.pending - opp.incoming);
    return o;
  }

  checkOver() {
    if (this.over) return;
    const ps = this.players;
    if (ps.length === 1) {
      if (!ps[0].alive) this.winner = -1;
    } else {
      const d0 = !ps[0].alive, d1 = !ps[1].alive;
      if (d0 && d1) this.winner = -1;
      else if (d0) this.winner = 1;
      else if (d1) this.winner = 0;
    }
    if (this.winner === null && this.max_frames && this.frame >= this.max_frames) {
      if (ps.length === 2 && ps[0].score !== ps[1].score) this.winner = ps[0].score > ps[1].score ? 0 : 1;
      else this.winner = -1;
    }
    if (this.winner !== null) {
      this.over = true;
      this.events.push([this.frame, -1, "over", this.winner]);
    }
  }

  /** Advance one frame. */
  tick() {
    if (this.over) return;
    this.frame++;
    this.landAttacks();
    for (const p of this.players) {
      if (!p.alive) continue;
      if (p.phase === PH_FALL) p.tickPiece();
      else {
        if (p.kind === "tetris") p.buffer_inputs();
        if (this.frame >= p.phase_end) p.advance();
      }
      // no animations: the whole chain or clear, the garbage and the next piece, all in this frame
      if ((p.kind === "tetris" ? this.ttiming : this.timing).instant)
        while (p.alive && (p.phase as number) !== PH_FALL && this.frame >= p.phase_end) p.advance();
    }
    this.checkOver();
  }

  /** Untimed mode: apply a player's sideways/rotation presses without advancing the clock. */
  idleInputs(idx: number) {
    const p = this.players[idx];
    if (this.over || p.phase !== PH_FALL || p.piece === null) return;
    const inp = p.inp;
    if (p.kind === "tetris" && inp.hold) {
      p.doHold();
      if (p.piece === null) return;
    }
    if (inp.ccw) p.rotate(-1);
    if (inp.cw) p.rotate(1);
    if (inp.left) p.shift(-1);
    if (inp.right) p.shift(1);
  }

  /** Run until a player must choose a move. Returns that player's index, or null when over. */
  advance(): number | null {
    const ps = this.players;
    while (!this.over) {
      for (const p of ps) if (p.alive && p.waiting()) return p.idx;
      let t = Infinity;
      for (const p of ps) if (p.alive) t = Math.min(t, p.phase_end);
      this.frame = Math.trunc(Math.max(this.frame, t));
      for (const p of ps) if (p.alive && p.phase_end <= this.frame && !p.waiting()) p.advance();
      this.checkOver();
    }
    return null;
  }

  legalMask(idx: number): Int8Array {
    const p = this.players[idx] as Player;
    core.getHeights(p.board, p.hs);
    const out = new Int8Array(22);
    const pc = p.piece;
    core.legalMoves(p.hs, pc !== null && pc.ca === pc.cc, out);
    return out;
  }

  placeFrames(p: Player, x: number, rot: number): number {
    const t = this.timing;
    core.getHeights(p.board, p.hs);
    const land = Math.max(p.hs[x], p.hs[x + DX[rot]]);
    const nIn = Math.abs(x - SPAWN_X) + [0, 1, 2, 1][rot];
    return 2 + t.ai_input_interval * nIn + t.soft_drop_interval * Math.max(0, SPAWN_Y - land);
  }

  applyTMove(idx: number, mv: TMove, delay = 0) {
    const p = this.players[idx] as TetrisPlayer;
    if (!p.waiting()) throw new Error("player is not waiting for a move");
    const legal = tLegalMoves(p.observe());
    if (!legal.some((m) => tmoveEq(m, mv))) {
      const twins = legal.filter((m) => m.hold === mv.hold && m.x === mv.x && m.y === mv.y && m.rot === mv.rot);
      if (!twins.length) throw new Error(`illegal placement ${JSON.stringify(mv)}`);
      twins.sort((a, b) => a.spin - b.spin);
      mv = mv.spin ? twins[twins.length - 1] : twins[0];
    }
    p.planned = mv;
    p.phase_end = this.frame + p.placeFrames(mv, delay);
  }

  applyMove(idx: number, x: number, rot: number) {
    const p = this.players[idx];
    if (p.kind === "tetris") throw new Error("use applyTMove");
    if (!p.waiting()) throw new Error("player is not waiting for a move");
    const mi = moveIndex(x, rot);
    const mask = this.legalMask(idx);
    if (mi < 0 || !mask[mi]) {
      const pc = p.piece!;
      let alt = -1;
      if (pc.ca === pc.cc && mi >= 0) {
        if (rot === 2) alt = moveIndex(x, 0);
        else if (rot === 3) alt = moveIndex(x - 1, 1);
      }
      if (alt < 0 || !mask[alt]) throw new Error(`illegal move x=${x} rot=${rot}`);
    }
    p.planned = [x, rot];
    p.phase_end = this.frame + this.placeFrames(p, x, rot);
  }
}
