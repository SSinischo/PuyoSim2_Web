/** Shared agent interface (port of chainbot/ai/base.py). An agent turns an observation into a decision;
 * thinking is incremental: start(obs) returns a session whose step() does one bounded unit of work and whose
 * best() can be read at any time. */
import { getHeights, legalList } from "../puyo/core";
import { W, MOVE_X, MOVE_ROT } from "../puyo/rules";
import type { AnyDecision, Decision, Obs, PuyoObs, Game } from "../types";
import { makeDecision } from "../types";

export interface Session {
  step(): boolean;
  best(): AnyDecision | null;
}

export interface Agent {
  name: string;
  kind: string;
  game: Game;
  think_ms: number;
  delay_frames?: number;
  fast_delay_frames?: number;
  start(obs: Obs, deep?: boolean): Session;
  set_opener?(choice: string): void;
}

export const decX = (d: Decision) => MOVE_X[d.move];
export const decRot = (d: Decision) => MOVE_ROT[d.move];

export function summary(d: AnyDecision): string {
  let s = d.intent.toUpperCase();
  if (d.kind === "tetris") {
    const c = clearTextOf(d);
    if (c) s += "  " + c;
    if (d.attack) s += `  ${d.attack} line${d.attack !== 1 ? "s" : ""}`;
  } else {
    if (d.chain) s += `  ${d.chain}-chain`;
    if (d.score) s += `  ${d.score.toLocaleString("en-US")} pts`;
    if (d.garbage) s += `  ${d.garbage} garbage`;
  }
  if (d.win !== null && d.win !== undefined) s += `  win ${Math.round(d.win * 100)}%`;
  return s;
}

let clearTextImpl: (d: any) => string = () => "";
export function setClearText(f: (d: any) => string) {
  clearTextImpl = f;
}
export const clearTextOf = (d: any) => clearTextImpl(d);

/** A safe legal move without any search: the lowest reachable column, away from the spawn column. */
export function fallbackDecision(obs: PuyoObs, note = "fallback"): Decision {
  const legal = legalList(obs.board, obs.pairs[0]);
  if (!legal.length) return makeDecision({ move: 2, intent: "fallback", note: "no legal move" });
  const hs = new Int32Array(W);
  getHeights(obs.board, hs);
  const cost = (m: number) => {
    const x = MOVE_X[m];
    const r = MOVE_ROT[m];
    const x2 = x + [0, 1, 0, -1][r];
    return Math.max(hs[x], hs[x2]) * 10 + (x === 2 || x2 === 2 ? 30 : 0) + (r === 0 || r === 2 ? 0 : 1);
  };
  let best = legal[0];
  for (const m of legal) if (cost(m) < cost(best)) best = m;
  return makeDecision({ move: best, intent: "fallback", note });
}
