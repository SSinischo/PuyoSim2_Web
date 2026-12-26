/** Named openers as boards: which cells each one may hold and which it needs, so that a field can be recognised as one of
 * them (port of chainbot/tetris/openers.py; the templates are exported from there). */
import { H } from "./rules";
import { countBits, TBoard } from "./core";
import openersData from "../data/openers.json";

export const OP_NAMES: string[] = openersData.names;
export const OPH: number = openersData.oph;
export const N_TEMPLATES = openersData.ids.length;
export const OP_ALLOW = new Uint16Array(N_TEMPLATES * OPH);
export const OP_REQ = new Uint16Array(N_TEMPLATES * OPH);
export const OP_IDS = Int32Array.from(openersData.ids);
const OP_REQ_ANY = new Uint8Array(N_TEMPLATES);
for (let t = 0; t < N_TEMPLATES; t++) {
  for (let y = 0; y < OPH; y++) {
    OP_ALLOW[t * OPH + y] = openersData.allow[t][y];
    OP_REQ[t * OPH + y] = openersData.req[t][y];
    if (openersData.req[t][y]) OP_REQ_ANY[t] = 1;
  }
}

/** The "opener_set" weight for a repertoire: 0 = every opener, else a bit per opener index. */
export function openerSetMask(names: string[]): number {
  let m = 0;
  for (const nm of names) {
    const k = OP_NAMES.indexOf(nm);
    if (k >= 0) m += 2 ** k;
  }
  return m;
}

/** The openers an "opener_set" weight stands for. */
export const openerNames = (opset: number): string[] => OP_NAMES.filter((_, k) => opset === 0 || Math.floor(opset / 2 ** k) % 2 === 1);

/** No line cleared and no garbage risen yet: every cell on the field is one of the pieces placed. */
export function freshField(board: TBoard, moveNo: number): boolean {
  let cells = 0;
  for (let r = 0; r < H; r++) cells += countBits(board[r]);
  return cells === 4 * moveNo;
}

/** Openers whose templates the field fits, in name order ([] for an empty field). */
export function openerFits(board: TBoard, names: string[] | null = null, fresh = true): string[] {
  let anyCell = false;
  for (let r = 0; r < H; r++) {
    if (board[r]) anyCell = true;
    if (r >= OPH && board[r]) return [];
  }
  if (!anyCell) return [];
  const found = new Set<number>();
  for (let t = 0; t < N_TEMPLATES; t++) {
    const k = OP_IDS[t];
    if (found.has(k) || (names && names.length && !names.includes(OP_NAMES[k]))) continue;
    if (!fresh && !OP_REQ_ANY[t]) continue;
    let ok = true;
    for (let y = 0; y < OPH; y++) {
      const a = OP_ALLOW[t * OPH + y], rq = OP_REQ[t * OPH + y];
      if ((board[y] & ~a) !== 0 || (board[y] & rq) !== rq) {
        ok = false;
        break;
      }
    }
    if (ok) found.add(k);
  }
  return [...found].sort((a, b) => a - b).map((k) => OP_NAMES[k]);
}

export function describeOpeners(board: TBoard, names: string[] | null = null, limit = 3, fresh = true): string {
  const f = openerFits(board, names, fresh);
  if (!f.length) return "";
  return f.slice(0, limit).join(", ") + (f.length > limit ? ` (+${f.length - limit} more)` : "");
}
