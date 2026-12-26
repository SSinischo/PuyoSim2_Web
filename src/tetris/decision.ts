/** What a falling-block decision says and does, without any search: labels, the result of a placement, a safe fallback
 * (port of the helpers in chainbot/tetris/search.py). */
import * as tc from "./core";
import { tLegalMoves, heldPiece, describeClear, pieceName } from "./engine";
import { TS_NONE } from "./rules";
import type { TObs, TMove, TDecision } from "../types";
import { makeTDecision, tmove } from "../types";

export function moveLabel(o: TObs, mv: TMove): string {
  const p = heldPiece(o, mv.hold);
  const rot = ["spawn", "right", "flipped", "left"][mv.rot];
  return `${mv.hold ? "hold, " : ""}${pieceName(p)} ${rot} at column ${mv.x + 1}`;
}

export function clearText(d: TDecision): string {
  if (!d.lines && d.spin === TS_NONE) return "";
  return describeClear({ lines: d.lines, spin: d.spin, b2b: false, combo: d.chain, pc: d.pc });
}

/** [board after, lines, spin, attack, pc, b2b after, combo after] for one placement. */
export function simulate(o: TObs, mv: TMove, params?: Int32Array): [tc.TBoard, number, number, number, boolean, number, number] {
  params = params || tc.attackParams(o.rules);
  const b = o.board.slice();
  const p = heldPiece(o, mv.hold);
  const lines = tc.lock(b, p, mv.rot, mv.x, mv.y).length;
  const pc = lines > 0 && tc.isEmpty(b);
  const out = new Int32Array(6);
  tc.attack(lines, mv.spin, o.b2b, o.combo, pc, params, out);
  return [b, lines, mv.spin, out[0], pc, lines ? out[2] : o.b2b, out[3]];
}

/** A safe legal placement without search: the lowest one, flat if possible. */
export function fallbackTDecision(o: TObs, note = "fallback"): TDecision {
  const legal = tLegalMoves(o);
  if (!legal.length) return makeTDecision({ move: tmove(false, 4, 19, 0), intent: "fallback", note: "no legal move" });
  const key = (m: TMove) => [m.y + 3 * (m.rot % 2), Math.abs(m.x - 4)];
  let best = legal[0];
  for (const m of legal) {
    const a = key(m), b = key(best);
    if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) best = m;
  }
  return makeTDecision({ move: best, intent: "fallback", note, piece: heldPiece(o, best.hold) });
}

/** What the planned line does after this move ('then T-spin double, Tetris'). */
export function simulatePlanText(o: TObs, plan: TMove[], pieces?: number[]): string {
  const words: string[] = [];
  const b = o.board.slice();
  let b2b = o.b2b, combo = o.combo, hold = o.hold;
  const ps = pieces || [o.piece, ...o.queue];
  let qi = 0;
  const params = tc.attackParams(o.rules);
  const out = new Int32Array(6);
  for (let k = 0; k < plan.length; k++) {
    const mv = plan[k];
    if (qi >= ps.length) break;
    const cur = ps[qi];
    let p: number;
    if (mv.hold) {
      if (hold < 0) {
        if (qi + 1 >= ps.length) break;
        p = ps[qi + 1];
        hold = cur;
        qi += 2;
      } else {
        p = hold;
        hold = cur;
        qi++;
      }
    } else {
      p = cur;
      qi++;
    }
    const lines = tc.lock(b, p, mv.rot, mv.x, mv.y).length;
    const pc = lines > 0 && tc.isEmpty(b);
    tc.attack(lines, mv.spin, b2b, combo, pc, params, out);
    if (k > 0 && (lines || mv.spin)) words.push(describeClear({ lines, spin: mv.spin, b2b: false, combo: out[3], pc }));
    b2b = lines ? out[2] : b2b;
    combo = out[3];
  }
  return words.length ? "then " + words.join(", ") : "";
}
