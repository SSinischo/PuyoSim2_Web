/** The chain that is ready on a field, for the chain trigger view (port of find_trigger in chainbot/ai/search.py). Runs
 * on the main thread, so it uses the plain rules instead of the search kernel. */
import { getHeights, groupSizeAt, legalList, place, resolve } from "../puyo/core";
import { W, H, VIS, MOVE_X, MOVE_ROT, Board } from "../puyo/rules";

export interface Trigger {
  score: number;
  chain: number;
  need: number; // blobs missing
  x: number;
  color: number;
  cells: [number, number][]; // the blobs of the trigger group that are there
  outs: number; // how many of the equally likely pairs would fire (most of) it if they came next
  pair_types: number;
}

const MISSING = [0, 1.0, 0.8, 0.6]; // what a chain counts that still needs 1, 2 or 3 blobs
const mark = new Int8Array(W * H), fall = new Int8Array(W * H), grp = new Int16Array(W * H);
const info = new Int32Array(4);

/** The group that would start the biggest chain with up to three more blobs in one reachable column, or null. */
export function findTrigger(board: Board, colors = 4): Trigger | null {
  const hs = new Int32Array(W);
  getHeights(board, hs);
  if (hs[2] > 11) return null;
  let lo = 2, hi = 2;
  while (lo > 0 && hs[lo - 1] <= 11) lo--;
  while (hi < W - 1 && hs[hi + 1] <= 11) hi++;
  let best: Trigger | null = null;
  let bestV = 0;
  for (let x = lo; x <= hi; x++) {
    for (let color = 1; color <= colors; color++) {
      const b = board.slice();
      for (let need = 1; need <= 3 && hs[x] + need <= VIS; need++) {
        b[x * H + hs[x] + need - 1] = color;
        const n = groupSizeAt(b, x, hs[x], grp);
        if (n < 4) continue;
        const cells = Array.from(grp.subarray(0, n), (g) => [g >> 4, g & 15] as [number, number])
          .filter(([cx, cy]) => cx !== x || cy < hs[x]);
        const score = resolve(b.slice(), mark, fall, info, 0);
        if (score * MISSING[need] > bestV) {
          bestV = score * MISSING[need];
          best = { score, chain: info[0], need, x, color, cells, outs: 0, pair_types: colors * colors };
        }
        break; // fires already: more blobs would only pad the trigger
      }
    }
  }
  if (best === null) return null;
  for (let a = 1; a <= colors; a++)
    for (let c = a; c <= colors; c++) if (bestFire(board, hs, a, c) >= 0.7 * best.score) best.outs += a === c ? 1 : 2;
  return best;
}

/** The points of the best chain any placement of the pair (a, c) fires. */
function bestFire(board: Board, hs: Int32Array, a: number, c: number): number {
  let best = 0;
  for (const m of legalList(board, [a, c])) {
    const b = board.slice();
    place(b, hs.slice(), MOVE_X[m], MOVE_ROT[m], a, c);
    best = Math.max(best, resolve(b, mark, fall, info, 0));
  }
  return best;
}
