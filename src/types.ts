/** Plain data shared between the game (main thread) and the AI workers: observations, moves and decisions.
 * Everything here survives structured cloning (postMessage), so no class instances. */
import type { Board } from "./puyo/rules";
import type { TBoard } from "./tetris/core";
import type { TetrisRules } from "./tetris/rules";

export type Game = "puyo" | "tetris";

/** What a Puyo player may know when choosing a move (engine.Obs). */
export interface PuyoObs {
  kind: "puyo";
  board: Board;
  opp_board: Board;
  pairs: [number, number][];
  opp_pairs: [number, number][];
  cheat_pairs: [number, number][] | null;
  opp_cheat_pairs: [number, number][] | null;
  pending: number;
  pending_ready: number;
  opp_pending: number;
  score: number;
  opp_score: number;
  all_clear: boolean;
  opp_all_clear: boolean;
  frame: number;
  target_points: number;
  opp_eta: number;
  incoming_final: number;
  colors: number;
  solo: boolean;
  move_no: number;
  score_battle: boolean;
  score_margin: number;
  fever: boolean;
  link_frames: number;
  move_frames: number;
  opp_kind: Game | null;
  opp_room: number;
  opp_tboard: TBoard | null;
}

/** A falling-block placement: optionally hold first, then put the piece at (x, y, rot). */
export interface TMove {
  hold: boolean;
  x: number;
  y: number;
  rot: number;
  spin: number;
}

export const tmove = (hold: boolean | number, x: number, y: number, rot: number, spin = 0): TMove => ({
  hold: !!hold, x, y, rot, spin,
});
export const tmoveKey = (m: TMove) => `${m.hold ? 1 : 0},${m.x},${m.y},${m.rot},${m.spin}`;
export const tmoveEq = (a: TMove | null | undefined, b: TMove | null | undefined) =>
  !!a && !!b && a.hold === b.hold && a.x === b.x && a.y === b.y && a.rot === b.rot && a.spin === b.spin;
export const tmoveToList = (m: TMove) => [m.hold ? 1 : 0, m.x, m.y, m.rot, m.spin];
export const tmoveFromList = (v: number[]) => tmove(!!v[0], v[1], v[2], v[3], v[4] || 0);

/** What a falling-block player may know when choosing a placement (tetris.engine.TObs). */
export interface TObs {
  kind: "tetris";
  board: TBoard;
  piece: number;
  hold: number;
  can_hold: boolean;
  queue: number[];
  cheat_queue: number[] | null;
  b2b: number;
  combo: number;
  pending: number;
  incoming: number;
  score: number;
  frame: number;
  move_no: number;
  solo: boolean;
  score_battle: boolean;
  gauge: number;
  opp_kind: Game | null;
  opp_board: TBoard | Board | null;
  opp_pending: number;
  opp_height: number;
  opp_b2b: number;
  opp_combo: number;
  opp_score: number;
  opp_eta: number;
  opp_gauge: number;
  opp_threat: number;
  incoming_final: number;
  attack_mult: number;
  rules: TetrisRules;
  move_frames: number;
  link_frames: number;
  bag_left: number[] | null;
}

export type Obs = PuyoObs | TObs;

/** A Puyo AI's decision (ai.base.Decision). */
export interface Decision {
  kind: "puyo";
  move: number; // move index 0..21
  intent: string;
  chain: number;
  score: number;
  garbage: number;
  plan: number[];
  value: number;
  win: number | null;
  confidence: number | null;
  note: string;
  candidates: [number, number, string][];
  work: number;
  source: string;
  extra: Record<string, any>;
}

/** A falling-block AI's decision (tetris.search.TDecision). */
export interface TDecision {
  kind: "tetris";
  move: TMove;
  intent: string;
  lines: number;
  spin: number;
  attack: number;
  pc: boolean;
  plan: TMove[];
  value: number;
  win: number | null;
  confidence: number | null;
  note: string;
  candidates: [TMove, number, string][];
  work: number;
  source: string;
  extra: Record<string, any>;
  piece: number;
  chain: number;
  score: number;
  garbage: number;
}

export type AnyDecision = Decision | TDecision;

export function makeDecision(d: Partial<Decision> & { move: number }): Decision {
  return {
    kind: "puyo", intent: "build", chain: 0, score: 0, garbage: 0, plan: [], value: 0, win: null, confidence: null,
    note: "", candidates: [], work: 0, source: "", extra: {}, ...d,
  };
}

export function makeTDecision(d: Partial<TDecision> & { move: TMove }): TDecision {
  return {
    kind: "tetris", intent: "build", lines: 0, spin: 0, attack: 0, pc: false, plan: [], value: 0, win: null,
    confidence: null, note: "", candidates: [], work: 0, source: "", extra: {}, piece: -1, chain: 0, score: 0,
    garbage: 0, ...d,
  };
}
