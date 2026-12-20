/** Chain analysis for the mobile sim: resolves a board link by link and reports each link's groups, bonuses,
 * score and the garbage the chain has generated so far. Uses the same tables as the rules kernel (puyo/core.ts),
 * and the tests check that the totals agree with core.resolve. Also encodes positions for links and saves. */
import { W, H, VIS, GARBAGE, CHAIN_POWER, COLOR_BONUS, GROUP_BONUS, Board } from "../puyo/rules";
import * as core from "../puyo/core";

export interface Group {
  color: number;
  size: number;
}

export interface Link {
  n: number; // link number, 1 = trigger
  groups: Group[];
  popped: number; // coloured blobs popped
  garbageCleared: number; // garbage blobs cleared next to them
  colors: number; // distinct colours
  cp: number; // chain power
  cb: number; // colour bonus
  gb: number; // group bonus
  bonus: number; // cp + cb + gb, clamped to 1..999
  score: number; // 10 x popped x bonus
  total: number; // chain score so far
  garbage: number; // garbage generated so far (with leftover and all-clear bonus)
  cells: number[]; // board indexes popped (coloured and garbage)
}

export interface ChainResult {
  links: Link[];
  chain: number;
  score: number; // without the all-clear bonus
  garbage: number;
  leftover: number; // points carried to the next chain
  leftoverBefore: number;
  acBonus: number; // all-clear bonus added to this chain's first link (0 when none)
  target: number;
  allClear: boolean; // the board is empty afterwards
  board: Board; // the board after the chain
}

/** Resolve a board (floating blobs fall first) and describe every link. */
export function analyzeChain(input: Board, target = 70, leftoverBefore = 0, acBonus = 0): ChainResult {
  const b = input.slice();
  const fall = new Int8Array(W * H);
  core.gravity(b, fall);
  const links: Link[] = [];
  const seen = new Uint8Array(W * H);
  const stack: number[] = [];
  let total = 0;
  const tp = Math.max(1, target);
  for (let n = 1; n <= 60; n++) {
    seen.fill(0);
    const groups: Group[] = [];
    const cells: number[] = [];
    let cmask = 0;
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < VIS; y++) {
        const i = x * H + y;
        const c = b[i];
        if (c < 1 || c > 5 || seen[i]) continue;
        const grp: number[] = [];
        stack.length = 0;
        stack.push(i);
        seen[i] = 1;
        while (stack.length) {
          const k = stack.pop()!;
          grp.push(k);
          const kx = (k / H) | 0, ky = k - kx * H;
          const nb = [kx > 0 ? k - H : -1, kx < W - 1 ? k + H : -1, ky > 0 ? k - 1 : -1, ky < VIS - 1 ? k + 1 : -1];
          for (const j of nb) {
            if (j >= 0 && !seen[j] && b[j] === c) {
              seen[j] = 1;
              stack.push(j);
            }
          }
        }
        if (grp.length >= 4) {
          groups.push({ color: c, size: grp.length });
          cells.push(...grp);
          cmask |= 1 << c;
        }
      }
    }
    if (!groups.length) break;
    const popped = cells.length;
    const garb = new Set<number>();
    for (const k of cells) {
      const kx = (k / H) | 0, ky = k - kx * H;
      if (kx > 0 && b[k - H] === GARBAGE) garb.add(k - H);
      if (kx < W - 1 && b[k + H] === GARBAGE) garb.add(k + H);
      if (ky > 0 && b[k - 1] === GARBAGE) garb.add(k - 1);
      if (ky < VIS - 1 && b[k + 1] === GARBAGE) garb.add(k + 1);
    }
    let colors = 0;
    for (let c = 1; c <= 5; c++) if (cmask & (1 << c)) colors++;
    const cp = CHAIN_POWER[Math.min(n - 1, CHAIN_POWER.length - 1)];
    const cb = COLOR_BONUS[colors];
    let gb = 0;
    for (const g of groups) gb += GROUP_BONUS[Math.min(g.size, 11)];
    const bonus = Math.max(1, Math.min(999, cp + cb + gb));
    const score = 10 * popped * bonus;
    total += score;
    const garbage = Math.floor((total + leftoverBefore + acBonus) / tp);
    for (const k of cells) b[k] = 0;
    for (const k of garb) b[k] = 0;
    links.push({ n, groups, popped, garbageCleared: garb.size, colors, cp, cb, gb, bonus, score, total, garbage,
      cells: [...cells, ...garb] });
    core.gravity(b, fall);
  }
  let empty = true;
  for (let x = 0; x < W; x++) if (b[x * H] !== 0) empty = false;
  const pts = total + leftoverBefore + (links.length ? acBonus : 0);
  return {
    links, chain: links.length, score: total, garbage: links.length ? Math.floor(pts / tp) : 0,
    leftover: links.length ? pts % tp : leftoverBefore, leftoverBefore, acBonus: links.length ? acBonus : 0, target: tp,
    allClear: links.length > 0 && empty, board: b,
  };
}

/** Cells of the groups that pop first (1 = pops), or null when nothing pops. */
export function firstPops(board: Board): Int8Array | null {
  const b = board.slice();
  core.gravity(b, new Int8Array(W * H));
  const mark = new Int8Array(W * H);
  const [, n] = core.findPops(b, mark, 1);
  if (!n) return null;
  // map back to the unsettled board only when nothing floats; otherwise highlight on the settled copy is wrong
  for (let i = 0; i < W * H; i++) if (mark[i] !== 1) mark[i] = 0;
  for (let i = 0; i < W * H; i++) if (mark[i] && board[i] !== b[i]) return null;
  return mark;
}

export function willPop(board: Board): boolean {
  const mark = new Int8Array(W * H);
  return core.findPops(board.slice(), mark, 1)[1] > 0;
}

// ----------------------------------------------------------------------------- positions
export interface Position {
  board: string; // cols*h chars '0'..'6', column-major, row 0 at the bottom
  queue: [number, number][]; // current pair first
  cols?: number;
  rows?: number;
}

export function encodePosition(p: Position): string {
  const board = p.board.replace(/0+$/, "");
  const dims = p.cols && p.rows && (p.cols !== W || p.rows !== VIS) ? `&w=${p.cols}&h=${p.rows}` : "";
  return `b=${board}&q=${p.queue.map(([a, c]) => `${a}${c}`).join("")}${dims}`;
}

export function decodePosition(s: string): Position | null {
  const params = new URLSearchParams(s.replace(/^[#?]/, ""));
  const b = params.get("b");
  const w = params.has("w") ? Math.trunc(Number(params.get("w"))) : W;
  const r = params.has("h") ? Math.trunc(Number(params.get("h"))) : VIS;
  if (!Number.isFinite(w) || !Number.isFinite(r) || w < 4 || w > 12 || r < 6 || r > 20) return null;
  const cells = w * (r + 1);
  if (b === null || !/^[0-6]*$/.test(b) || b.length > cells) return null;
  const q = params.get("q") || "";
  if (!/^([1-5][1-5])*$/.test(q)) return null;
  const queue: [number, number][] = [];
  for (let i = 0; i + 1 < q.length; i += 2) queue.push([q.charCodeAt(i) - 48, q.charCodeAt(i + 1) - 48]);
  const out: Position = { board: b.padEnd(cells, "0"), queue };
  if (w !== W || r !== VIS) {
    out.cols = w;
    out.rows = r;
  }
  return out;
}

export function boardFrom(s: string): Board {
  return core.boardFromString(s.padEnd(W * H, "0"));
}
