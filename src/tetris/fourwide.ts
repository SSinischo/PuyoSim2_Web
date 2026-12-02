/** Building a centre 4-wide the way players do, without searching (port of chainbot/tetris/fourwide.py). */
import * as tc from "./core";
import { W, H, cdx, cdy } from "./rules";
import type { TObs, TMove } from "../types";
import { tmove } from "../types";

const WELL = [3, 4, 5, 6];
const LEFT = [0, 1, 2];
const RIGHT = [7, 8, 9];
const RESIDUAL = 3;
export const TARGET = 16;
const DEPTH = 4;
const BEAM = 10;
const DEAD = 60.0;

interface Prof {
  xs: number[];
  bot: Map<number, number>;
  top: Map<number, number>;
  cells: [number, number][];
}

const PROF = new Map<string, Prof>();
for (let p = 0; p < 7; p++) {
  for (let r = 0; r < 4; r++) {
    const cells: [number, number][] = [0, 1, 2, 3].map((k) => [cdx(p, r, k), cdy(p, r, k)]);
    const xs = [...new Set(cells.map((c) => c[0]))].sort((a, b) => a - b);
    const bot = new Map<number, number>(), top = new Map<number, number>();
    for (const x of xs) {
      const ys = cells.filter((c) => c[0] === x).map((c) => c[1]);
      bot.set(x, Math.min(...ys));
      top.set(x, Math.max(...ys));
    }
    PROF.set(`${p},${r}`, { xs, bot, top, cells });
  }
}

export function heightsOf(b: tc.TBoard): number[] {
  const hs = new Int32Array(W);
  tc.heights(b, hs);
  return Array.from(hs);
}

type Drop = [number, number, number, number[], [number, number][]]; // rot, x, y, new heights, cells

/** Placements of piece p that land flush on the surface hs (no hole under any cell). */
export function cleanDrops(hs: number[], p: number): Drop[] {
  const out: Drop[] = [];
  const seen = new Set<string>();
  for (let r = 0; r < 4; r++) {
    const { xs, bot, top, cells } = PROF.get(`${p},${r}`)!;
    const minx = Math.min(...xs), maxx = Math.max(...xs);
    for (let x = -minx; x < W - maxx; x++) {
      const ys = new Set(xs.map((dx) => hs[x + dx] - bot.get(dx)!));
      if (ys.size !== 1) continue;
      const y = [...ys][0];
      const abs: [number, number][] = cells.map(([cx, cy]) => [x + cx, y + cy]);
      const key = abs.map(([a, b]) => `${a}:${b}`).sort().join(";");
      if (seen.has(key)) continue;
      seen.add(key);
      const nh = [...hs];
      for (const dx of xs) nh[x + dx] = y + top.get(dx)! + 1;
      out.push([r, x, y, nh, abs]);
    }
  }
  return out;
}

function surfaceCost(hs: number[], cols: number[]): number {
  const [a, b, c] = cols.map((k) => hs[k]);
  const steps = [Math.abs(a - b), Math.abs(b - c)];
  return steps.reduce((s, v) => s + v, 0) + steps.reduce((s, v) => s + Math.max(0, v - 1) ** 2, 0) * 3.0;
}

const FIT = new Map<string, Set<number>>();
function towerFit(hs: number[], cols: number[]): Set<number> {
  const rel = cols.map((k) => Math.min(4, Math.max(-4, hs[k] - hs[cols[0]])));
  const key = rel.join(",");
  let got = FIT.get(key);
  if (!got) {
    const hs3 = rel.map((v) => 8 + v);
    got = new Set();
    for (let p = 0; p < 7; p++) {
      for (let r = 0; r < 4; r++) {
        const { xs, bot } = PROF.get(`${p},${r}`)!;
        const minx = Math.min(...xs), maxx = Math.max(...xs);
        if (maxx - minx + 1 > 3) continue;
        let ok = false;
        for (let x = -minx; x < 3 - maxx; x++) if (new Set(xs.map((dx) => hs3[x + dx] - bot.get(dx)!)).size === 1) ok = true;
        if (ok) {
          got.add(p);
          break;
        }
      }
    }
    FIT.set(key, got);
  }
  return got;
}

function wellCells(b: tc.TBoard): number {
  let n = 0;
  for (let y = 0; y < H; y++) for (const x of WELL) n += (b[y] >> x) & 1;
  return n;
}

/** The field is a clean 4-wide build in progress with nothing pressing. */
export function isBuild(o: TObs): boolean {
  if (o.combo >= 0 || o.pending + o.incoming > 0) return false;
  if (o.opp_threat) return false;
  const b = o.board;
  const hs = heightsOf(b);
  if (Math.min(...[...LEFT, ...RIGHT].map((c) => hs[c])) >= TARGET) return false;
  for (let x = 0; x < W; x++) for (let y = 0; y < hs[x]; y++) if (!((b[y] >> x) & 1)) return false;
  if (wellCells(b) > RESIDUAL || WELL.some((x) => hs[x] > 2)) return false;
  return true;
}

function score(hs: number[], nwell: number): number {
  const lt = LEFT.map((c) => hs[c]);
  const rt = RIGHT.map((c) => hs[c]);
  let cost = surfaceCost(hs, LEFT) + surfaceCost(hs, RIGHT);
  const fl = towerFit(hs, LEFT), fr = towerFit(hs, RIGHT);
  const union = new Set([...fl, ...fr]);
  cost += 9.0 * (7 - union.size) + 1.0 * (7 - fl.size + (7 - fr.size));
  const d = Math.abs(lt.reduce((s, v) => s + v, 0) - rt.reduce((s, v) => s + v, 0)) / 3.0;
  cost += 1.2 * d + 0.6 * Math.max(0, d - 2.0) ** 2;
  if (nwell === RESIDUAL) cost -= 12.0;
  return cost;
}

type Option = [number, number, number, number, number[], [number, number][], number];

function options(hs: number[], p: number, nwell: number): Option[] {
  const out: Option[] = [];
  for (const [r, x, y, nh, cells] of cleanDrops(hs, p)) {
    const inwell = cells.filter((c) => WELL.includes(c[0]));
    let nw: number;
    if (inwell.length) {
      if (nwell || inwell.length !== RESIDUAL || inwell.some((c) => c[1] > 1)) continue;
      const side = cells.some((c) => LEFT.includes(c[0])) ? LEFT : cells.some((c) => RIGHT.includes(c[0])) ? RIGHT : null;
      if (side === null) continue;
      nw = RESIDUAL;
    } else nw = nwell;
    if (cells.some((c) => c[1] >= H - 2)) continue;
    if (Math.max(...[...LEFT, ...RIGHT].map((c) => nh[c])) > TARGET + 2) continue;
    out.push([score(nh, nw), r, x, y, nh, cells, nw]);
  }
  return out;
}

type First = [boolean, number, number, number, number]; // hold, piece, rot, x, y

function planClean(hs: number[], nwell: number, pieces: number[], hold: number, canHold: boolean): [number, First][] {
  type Node = [number, number[], number, number, number, First | null];
  let beam: Node[] = [[0.0, hs, nwell, 0, hold, null]];
  const depth = Math.min(DEPTH, pieces.length);
  const best = new Map<string, [number, First]>();
  const fkey = (f: First) => f.join(",");
  const setBest = (f: First, c: number) => {
    const k = fkey(f);
    const cur = best.get(k);
    if (!cur || c < cur[0]) best.set(k, [c, f]);
  };
  for (let ply = 0; ply < depth; ply++) {
    const nxt: Node[] = [];
    for (const [cost, h, nw, qi, hd, first] of beam) {
      const cur = qi < pieces.length ? pieces[qi] : -1;
      const opts: [boolean, number, number, number][] = cur < 0 ? [] : [[false, cur, qi + 1, hd]];
      if (cur >= 0 && (canHold || ply > 0)) {
        if (hd >= 0 && hd !== cur) opts.push([true, hd, qi + 1, cur]);
        else if (hd < 0 && qi + 1 < pieces.length) opts.push([true, pieces[qi + 1], qi + 2, cur]);
      }
      const n0 = nxt.length;
      for (const [hflag, p, nqi, nhd] of opts) {
        for (const [c, r, x, y, nh, , nw2] of options(h, p, nw)) {
          const mv: First = first !== null ? first : [hflag, p, r, x, y];
          nxt.push([cost + c * (ply === 0 ? 1.0 : 0.6) + (hflag ? 0.2 : 0.0), nh, nw2, nqi, nhd, mv]);
        }
      }
      if (nxt.length === n0 && first !== null && cur >= 0) setBest(first, cost + DEAD * (depth - ply));
    }
    if (!nxt.length) break;
    nxt.sort((a, b) => a[0] - b[0]);
    const per = new Map<string, number>();
    beam = [];
    for (const t of nxt) {
      const k = fkey(t[5]!);
      if ((per.get(k) || 0) < 3) {
        per.set(k, (per.get(k) || 0) + 1);
        beam.push(t);
        if (beam.length >= BEAM * 3) break;
      }
    }
    for (const t of beam) setBest(t[5]!, t[0] + DEAD * (depth - 1 - ply));
  }
  return [...best.values()].sort((a, b) => a[0] - b[0]);
}

const mg = new tc.MoveGen();

/** The next piece of a 4-wide build: [TMove, plan] or null when the field is not a build. */
export function buildMove(o: TObs, useHold = true): [TMove, TMove[]] | null {
  if (!isBuild(o)) return null;
  const b = o.board;
  const hs = heightsOf(b);
  const nwell = wellCells(b);
  const pieces = [o.piece, ...o.queue];
  const canHold = !!o.can_hold && useHold && (!o.rules || o.rules.hold);
  const best = planClean(hs, nwell, pieces, o.hold, canHold);
  if (!best.length) return null;
  const minis = o.rules ? !!o.rules.tspin_minis : true;
  const legal = new Map<number, [number, number, number, number][]>();
  for (const [, [hflag, p, r, x, y]] of best.slice(0, 12)) {
    if (!legal.has(p)) legal.set(p, mg.run(b, p, minis));
    const want = tc.pieceCells(p, r, x, y).map(([a, c]) => `${a}:${c}`).sort().join(";");
    for (const [mx, my, mr, ms] of legal.get(p)!) {
      const got = tc.pieceCells(p, mr, mx, my).map(([a, c]) => `${a}:${c}`).sort().join(";");
      if (got === want) {
        const mv = tmove(hflag, mx, my, mr, ms);
        return [mv, [mv]];
      }
    }
  }
  return null;
}
