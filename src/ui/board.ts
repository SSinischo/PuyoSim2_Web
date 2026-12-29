/** Drawing of Puyo fields: blobs, the active piece, ghosts, garbage trays and popups (port of ui/board.py). */
import * as core from "../puyo/core";
import { Player, PH_FALL, PH_SETTLE, PH_POP, PH_DROP, PH_GARBAGE, DX } from "../puyo/engine";
import { W, H, VIS, MOVE_X, MOVE_ROT, SPAWN_X, SPLIT_DELAY, garbageFallCells, freeFallCells, Board } from "../puyo/rules";
import type { Trigger } from "../ai/trigger";
import { popupFrame } from "../util/animations";
import {
  theme, BLOB, rgba, lighter, darker, mix, font, roundRect, ellipse, radial, linear, textIn, styledText, Rect, RGB,
} from "./draw";

const POP_BLINK = 0.34, POP_BURST = 0.72, POP_GONE = 0.86;
const POP_PREVIEW_PERIOD = 32.0;
const WHITE: RGB = [255, 255, 255];

type Ctx = CanvasRenderingContext2D;

export class FieldPainter {
  readonly cols: number;
  readonly vis: number;
  readonly h: number;
  readonly spawnX: number;
  constructor(public p: Ctx, public x0: number, public y0: number, public c: number, cols = W, vis = VIS) {
    this.cols = cols;
    this.vis = vis;
    this.h = vis + 1;
    this.spawnX = Math.floor((cols - 1) / 2);
  }
  cx(col: number) {
    return this.x0 + (col + 0.5) * this.c;
  }
  cy(row: number) {
    return this.y0 + (this.h - row - 0.5) * this.c;
  }
  rect(): Rect {
    return { x: this.x0, y: this.y0 + this.c, w: this.cols * this.c, h: this.vis * this.c };
  }

  background() {
    const p = this.p, c = this.c, r = this.rect();
    p.lineWidth = 1.5;
    p.strokeStyle = "#2c374c";
    p.fillStyle = "#141a26";
    roundRect(p, { x: r.x - 5, y: r.y - 5, w: r.w + 10, h: r.h + 10 }, 10);
    p.fill();
    p.stroke();
    p.fillStyle = linear(p, r.x, r.y, r.x, r.y + r.h, [[0, "#080c13"], [1, "#0e1420"]]);
    roundRect(p, { x: r.x - 2, y: r.y - 2, w: r.w + 4, h: r.h + 4 }, 7);
    p.fill();
    p.fillStyle = rgba(theme.BAD, 0.05);
    p.fillRect(r.x, r.y, r.w, c);
    p.strokeStyle = rgba(theme.GRID, 0.75);
    p.lineWidth = 1;
    p.beginPath();
    for (let i = 1; i < this.cols; i++) {
      const x = Math.round(this.x0 + i * c) + 0.5;
      p.moveTo(x, r.y);
      p.lineTo(x, r.y + r.h);
    }
    for (let j = 1; j < this.vis; j++) {
      const y = Math.round(r.y + j * c) + 0.5;
      p.moveTo(r.x, y);
      p.lineTo(r.x + r.w, y);
    }
    p.stroke();
    const m = c * 0.28, sx = this.cx(this.spawnX), sy = this.cy(this.vis - 1);
    p.lineCap = "round";
    for (const [w, a] of [[Math.max(4, c * 0.14), 0.22], [Math.max(1.8, c * 0.065), 0.72]]) {
      p.strokeStyle = rgba(theme.BAD, a);
      p.lineWidth = w;
      p.beginPath();
      p.moveTo(sx - m, sy - m);
      p.lineTo(sx + m, sy + m);
      p.moveTo(sx - m, sy + m);
      p.lineTo(sx + m, sy - m);
      p.stroke();
    }
    p.lineCap = "butt";
  }

  private rimColour(colour: number, glow: number): RGB {
    const base = BLOB[colour] || theme.MUTED;
    return glow > 0 ? mix(darker(base, 240), lighter(base, 135), glow * 0.65) : darker(base, 240);
  }

  blobRim(col: number, row: number, colour: number, alpha = 1, scale = 1, glow = 0) {
    const p = this.p, c = this.c;
    const r = c * 0.455 * scale + Math.max(1, c * 0.035);
    if (row >= this.vis - 0.01) alpha *= 0.4;
    p.fillStyle = rgba(this.rimColour(colour, glow), alpha * 0.92);
    ellipse(p, this.cx(col), this.cy(row), r, r * 0.97);
    p.fill();
  }

  linkRim(col: number, row: number, col2: number, row2: number, colour: number, alpha = 1, glow = 0) {
    const p = this.p, c = this.c;
    const x1 = this.cx(col), y1 = this.cy(row), x2 = this.cx(col2), y2 = this.cy(row2);
    const t = c * 0.3 + Math.max(1, c * 0.035);
    p.fillStyle = rgba(this.rimColour(colour, glow), alpha * 0.92);
    if (x1 === x2) p.fillRect(x1 - t, Math.min(y1, y2), 2 * t, Math.abs(y2 - y1));
    else p.fillRect(Math.min(x1, x2), y1 - t, Math.abs(x2 - x1), 2 * t);
  }

  blob(col: number, row: number, colour: number, alpha = 1, scale = 1, glow = 0, outlined = true) {
    const p = this.p, c = this.c;
    const x = this.cx(col), y = this.cy(row);
    const rx = c * 0.455 * scale, ry = c * 0.44 * scale;
    const base = BLOB[colour] || theme.MUTED;
    if (row >= this.vis - 0.01) alpha *= 0.4;
    if (colour === 6) {
      const c0 = mix("#e8f1fb", WHITE, glow * 0.75), c1 = mix("#92a6bf", WHITE, glow * 0.65);
      const c2 = mix("#526378", "#c8ddf2", glow * 0.65), c3 = mix("#364354", "#9cb8d6", glow * 0.65);
      p.fillStyle = radial(p, x - rx * 0.25, y - ry * 0.28, rx * 1.35, [[0, rgba(c0, alpha * 0.88)], [0.45, rgba(c1, alpha * 0.75)],
        [0.85, rgba(c2, alpha * 0.9)], [1, rgba(c3, alpha * 0.96)]]);
      ellipse(p, x, y, rx * 0.96, ry * 0.96);
      p.fill();
      p.strokeStyle = rgba(mix("#c7d8ed", WHITE, glow * 0.6), alpha * 0.82);
      p.lineWidth = Math.max(1.2, c * 0.045);
      p.stroke();
      p.strokeStyle = rgba("#dce8f6", alpha * 0.45);
      p.lineWidth = Math.max(1, c * 0.035);
      ellipse(p, x, y, rx * 0.6, ry * 0.6);
      p.stroke();
      p.fillStyle = rgba(WHITE, alpha * 0.75);
      ellipse(p, x - rx * 0.3, y - ry * 0.32, rx * 0.26, ry * 0.17);
      p.fill();
      return;
    }
    if (outlined) this.blobRim(col, row, colour, alpha, scale, glow);
    const lit = glow > 0 ? mix(base, WHITE, glow * 0.78) : base;
    const hi = glow > 0 ? mix(lighter(base, 152), WHITE, glow * 0.85) : lighter(base, 152);
    const mid = glow > 0 ? mix(darker(base, 132), WHITE, glow * 0.62) : darker(base, 132);
    const deep = glow > 0 ? mix(darker(base, 162), WHITE, glow * 0.48) : darker(base, 162);
    p.fillStyle = radial(p, x - rx * 0.28, y - ry * 0.3, rx * 1.38, [[0, rgba(hi, alpha)], [0.42, rgba(lit, alpha)],
      [0.84, rgba(mid, alpha)], [1, rgba(deep, alpha)]]);
    ellipse(p, x, y, rx, ry);
    p.fill();
    p.fillStyle = rgba(hi, alpha * 0.28);
    ellipse(p, x, y + ry * 0.52, rx * 0.5, ry * 0.19);
    p.fill();
    p.fillStyle = rgba(WHITE, alpha * 0.62);
    ellipse(p, x - rx * 0.3, y - ry * 0.34, rx * 0.27, ry * 0.17);
    p.fill();
    p.fillStyle = rgba(WHITE, alpha * 0.88);
    ellipse(p, x - rx * 0.43, y - ry * 0.2, rx * 0.08, ry * 0.08);
    p.fill();
  }

  popBurst(col: number, row: number, colour: number, k: number) {
    const p = this.p, c = this.c;
    const x = this.cx(col), y = this.cy(row), r = c * 0.45;
    const base = BLOB[colour] || theme.MUTED;
    const bright: RGB = colour === 6 ? [232, 244, 255] : lighter(base, 145);
    const fade = Math.max(0, 1 - k);
    if (k < 0.55) {
      const cr = r * 0.72 * (1 - k / 0.55);
      p.fillStyle = rgba(mix(bright, WHITE, 0.55));
      ellipse(p, x, y, cr, cr);
      p.fill();
    }
    p.strokeStyle = rgba(bright, fade * 0.92);
    p.lineWidth = Math.max(0.8, c * 0.085 * fade);
    ellipse(p, x, y, r * (0.55 + 0.85 * k), r * (0.55 + 0.85 * k));
    p.stroke();
    const dropR = r * 0.22 * fade;
    if (dropR >= 0.6) {
      const dist = r * (0.3 + 1.02 * k);
      p.fillStyle = rgba(mix(base, WHITE, 0.35));
      for (let i = 0; i < 6; i++) {
        const ang = (i * Math.PI) / 3 + Math.PI / 6;
        ellipse(p, x + dist * Math.cos(ang), y + dist * Math.sin(ang), dropR, dropR);
        p.fill();
      }
    }
  }

  link(col: number, row: number, col2: number, row2: number, colour: number, alpha = 1, glow = 0) {
    const p = this.p, c = this.c;
    const base = BLOB[colour] || theme.MUTED;
    const hi = glow > 0 ? mix(lighter(base, 115), WHITE, glow * 0.78) : lighter(base, 115);
    const lit = glow > 0 ? mix(base, WHITE, glow * 0.72) : base;
    const lo = glow > 0 ? mix(darker(base, 145), WHITE, glow * 0.55) : darker(base, 145);
    const x1 = this.cx(col), y1 = this.cy(row), x2 = this.cx(col2), y2 = this.cy(row2);
    const t = c * 0.3;
    if (x1 === x2) {
      const r = { x: x1 - t, y: Math.min(y1, y2), w: 2 * t, h: Math.abs(y2 - y1) };
      p.fillStyle = linear(p, r.x, r.y, r.x + r.w, r.y, [[0, rgba(lo, alpha)], [0.35, rgba(hi, alpha)], [0.7, rgba(lit, alpha)], [1, rgba(lo, alpha)]]);
      p.fillRect(r.x, r.y, r.w, r.h);
    } else {
      const r = { x: Math.min(x1, x2), y: y1 - t, w: Math.abs(x2 - x1), h: 2 * t };
      p.fillStyle = linear(p, r.x, r.y, r.x, r.y + r.h, [[0, rgba(hi, alpha)], [0.55, rgba(lit, alpha)], [1, rgba(lo, alpha)]]);
      p.fillRect(r.x, r.y, r.w, r.h);
    }
  }

  static popLook(t: number): [number, number] {
    if (t < POP_BLINK) return Math.floor(t * 24) % 2 === 0 ? [1.04, 0.58] : [1.0, 0];
    const u = Math.min(1, (t - POP_BLINK) / (POP_BURST - POP_BLINK));
    return [1 + 0.12 * u, 0.35 + 0.52 * u];
  }

  /** All settled blobs; offset[i] gives each blob's remaining fall in cells; mark/popProg animate a pop. */
  cells(b: Board, opts: { mark?: Int8Array; popProg?: number; offset?: Float32Array; preview?: Int8Array | null; previewGlow?: number } = {}) {
    const { mark, popProg, offset, preview } = opts;
    const pglow = opts.previewGlow || 0;
    const moving = !!offset;
    const bursting = popProg !== undefined && popProg >= POP_BURST;
    const hasPreview = !!preview && pglow > 0;
    const isMarked = (i: number) => !!mark && mark[i] !== 0 && popProg !== undefined;
    const look = (i: number, mk: boolean): [number, number] => {
      if (mk) return FieldPainter.popLook(popProg!);
      if (hasPreview && preview![i]) return [1, pglow];
      return [1, 0];
    };
    const off = (i: number) => (moving ? offset![i] : 0);
    const cols = this.cols, vis = this.vis, hh = this.h;
    for (let pass = 0; pass < 2; pass++) {
      for (let x = 0; x < cols; x++) {
        for (let y = 0; y < vis; y++) {
          const i = x * hh + y;
          const col = b[i];
          if (col === 0 || col === 6 || off(i) > 0) continue;
          const mk = isMarked(i);
          if (mk && bursting) continue;
          const [s, g] = look(i, mk);
          if (pass === 0) this.blobRim(x, y, col, 1, s, g);
          const right = x + 1 < cols ? i + hh : -1;
          const up = y + 1 < vis ? i + 1 : -1;
          for (const j of [right, up]) {
            if (j < 0 || b[j] !== col || off(j) > 0 || (bursting && isMarked(j))) continue;
            const x2 = j === right ? x + 1 : x, y2 = j === up ? y + 1 : y;
            if (pass === 0) this.linkRim(x, y, x2, y2, col, 1, g);
            else this.link(x, y, x2, y2, col, 1, g);
          }
        }
      }
    }
    for (let x = 0; x < cols; x++) {
      for (let y = 0; y < hh; y++) {
        const i = x * hh + y;
        const col = b[i];
        if (col === 0) continue;
        let yy = y;
        const isMoving = off(i) > 0;
        if (isMoving) {
          yy = y + off(i);
          if (yy > hh - 0.4) continue;
        }
        const mk = isMarked(i);
        if (mk && bursting) {
          if (popProg! < POP_GONE) this.popBurst(x, yy, col, (popProg! - POP_BURST) / (POP_GONE - POP_BURST));
          continue;
        }
        const [s, g] = look(i, mk);
        const rimmed = col !== 6 && y < vis && !isMoving;
        this.blob(x, yy, col, 1, s, g, !rimmed);
      }
    }
  }

  ghost(col: number, row: number, colour: number, label: string | null = null, alpha = 0.9) {
    const p = this.p, c = this.c;
    if (row >= this.h) return;
    const x = this.cx(col), y = this.cy(row), r = c * 0.41;
    const base = BLOB[colour] || theme.MUTED;
    p.fillStyle = rgba(base, 0.18 * alpha);
    ellipse(p, x, y, r, r);
    p.fill();
    p.setLineDash([Math.max(3, c * 0.13), Math.max(2, c * 0.08)]);
    p.strokeStyle = rgba(lighter(base, 135), alpha);
    p.lineWidth = Math.max(1.6, c * 0.065);
    p.stroke();
    p.setLineDash([]);
    if (label) {
      p.fillStyle = rgba(theme.INK, alpha);
      p.font = font(c * 0.36, true);
      textIn(p, { x: x - r, y: y - r, w: 2 * r, h: 2 * r }, label, "center", "middle");
    }
  }

  landingHint(col: number, row: number, colour: number, alpha = 0.45, glow = 0) {
    const p = this.p, c = this.c;
    if (row >= this.vis) return;
    const x = this.cx(col), y = this.cy(row), r = c * 0.36;
    const base = BLOB[colour] || theme.MUTED;
    const lit = glow > 0 ? mix(lighter(base, 130), WHITE, glow * 0.65) : lighter(base, 130);
    const fill = glow > 0 ? mix(base, WHITE, glow * 0.5) : base;
    const a = Math.min(1, alpha + glow * 0.45);
    p.fillStyle = rgba(fill, (0.12 + 0.22 * glow) * a);
    ellipse(p, x, y, r, r);
    p.fill();
    p.strokeStyle = rgba(lit, a);
    p.lineWidth = Math.max(1.2, c * (0.045 + 0.025 * glow));
    p.stroke();
  }

  outline(col: number, row: number, colour: string, width = 2.5) {
    const p = this.p;
    p.strokeStyle = colour;
    p.lineWidth = width;
    ellipse(p, this.cx(col), this.cy(row), this.c * 0.48, this.c * 0.48);
    p.stroke();
  }
}

export function drawNameHeader(p: Ctx, x0: number, y: number, width: number, cell: number, name: string, active = true) {
  p.fillStyle = active ? theme.INK : theme.INK2;
  p.font = font(cell * 0.42, true);
  textIn(p, { x: x0, y, w: width, h: cell }, name, "left", "bottom", true);
}

export function drawScoreFooter(p: Ctx, x0: number, y: number, width: number, cell: number, score: number, active = true,
  accent: string | null = null) {
  const h = cell * 0.82;
  const r = { x: x0, y, w: width, h };
  p.strokeStyle = accent || "#283347";
  p.lineWidth = Math.max(1, cell * (accent ? 0.045 : 0.035));
  p.fillStyle = "#111722";
  roundRect(p, r, cell * 0.16);
  p.fill();
  p.stroke();
  const pad = cell * 0.22;
  const inner = { x: x0 + pad, y, w: width - 2 * pad, h };
  p.fillStyle = theme.INK2;
  p.font = font(cell * 0.29, true);
  textIn(p, inner, "SCORE", "left", "middle");
  p.fillStyle = active ? theme.INK : theme.INK2;
  p.font = font(cell * 0.54, true);
  textIn(p, inner, score.toLocaleString("en-US"), "right", "middle");
}

/** Where the blobs of a planned sequence of placements would rest, one entry per move. */
export function planCells(board: Board, pairs: [number, number][], moves: number[]): [number, number, number][][] {
  const b = board.slice();
  const hs = new Int32Array(W);
  const mark = new Int8Array(W * H), fall = new Int8Array(W * H), info = new Int32Array(4);
  const out: [number, number, number][][] = [];
  for (let k = 0; k < Math.min(pairs.length, moves.length); k++) {
    const [ca, cc] = pairs[k];
    const m = moves[k];
    if (m === null || m === undefined || m < 0 || ca === 0) break;
    const x = MOVE_X[m], rot = MOVE_ROT[m];
    core.getHeights(b, hs);
    const x2 = x + DX[rot];
    if (rot === 0) out.push([[x, hs[x], ca], [x, hs[x] + 1, cc]]);
    else if (rot === 2) out.push([[x, hs[x] + 1, ca], [x, hs[x], cc]]);
    else out.push([[x, hs[x], ca], [x2, hs[x2], cc]]);
    core.place(b, hs, x, rot, ca, cc);
    core.resolve(b, mark, fall, info, 0);
  }
  return out;
}

export function drawPair(p: Ctx, x: number, y: number, cell: number, pair: [number, number], alpha = 1) {
  const fp = new FieldPainter(p, x, y - (H - 2) * cell, cell);
  const [a, c] = pair;
  if (a) fp.blob(0, 0, a, alpha);
  if (c) fp.blob(0, 1, c, alpha);
}

/** Where the queue stands beside a field, in cells: this far right of it. */
export const NEXT_PAIR_RIGHT = 0.65;
/** Distance between the smaller pairs of the queue, in cells. */
const NEXT_PAIR_PITCH = 1.62;

/** One queued pair as drawn: its bottom-left blob column at x, top edge y, blob size c. */
export interface PairSlot {
  k: number;
  x: number;
  y: number;
  c: number;
}

/** The queue beside a field: the next pair boxed at full size, the later ones smaller below it, shifted `toward` (1 right,
 * -1 left). Used by the VS page and Puyo Lab. `now` marks the first pair as the one in play (the lab's editor). */
export function drawNextQueue(p: Ctx, nx: number, top: number, cell: number, pairs: [number, number][], toward = 1, now = false): PairSlot[] {
  const c = cell;
  const slots: PairSlot[] = [];
  if (!pairs.length) return slots;
  const box = { x: nx - c * 0.2, y: top + c * 1.4, w: c * 1.4, h: c * 2.4 };
  p.fillStyle = now ? theme.ACCENT : theme.INK2;
  p.font = font(c * 0.31, true);
  textIn(p, { x: box.x, y: top + c * 0.9, w: box.w, h: c * 0.45 }, now ? "NOW" : "NEXT", "center", "middle");
  p.fillStyle = linear(p, box.x, box.y, box.x, box.y + box.h, [[0, "#171e2b"], [1, "#101520"]]);
  p.strokeStyle = now ? theme.ACCENT : "#334159";
  p.lineWidth = Math.max(1.4, c * 0.048);
  roundRect(p, box, c * 0.24);
  p.fill();
  p.stroke();
  drawPair(p, nx, top + 1.6 * c, c, pairs[0]);
  slots.push({ k: 0, x: nx, y: top + 1.6 * c, c });
  const s = 0.64;
  const sx = nx + ((1 - s) * c) / 2 + toward * 0.24 * c;
  for (let k = 1; k < pairs.length; k++) {
    const y = top + c * (4.02 + (k - 1) * NEXT_PAIR_PITCH);
    const sub = { x: sx - c * 0.12, y, w: c * s + c * 0.24, h: c * s * 2 + c * 0.24 };
    p.fillStyle = rgba("#111622", 0.85);
    p.strokeStyle = "#232d3f";
    p.lineWidth = Math.max(1, c * 0.035);
    roundRect(p, sub, c * 0.18);
    p.fill();
    p.stroke();
    drawPair(p, sx, y + 0.12 * c, c * s, pairs[k], 0.72);
    slots.push({ k, x: sx, y: y + 0.12 * c, c: c * s });
  }
  return slots;
}

/** Height of a queue of n pairs in cells, from the field's hidden row down. */
export function nextQueueHeight(n: number): number {
  return n <= 1 ? 3.85 : 4.02 + (n - 2) * NEXT_PAIR_PITCH + 1.55;
}

const GARBAGE_ICONS: [number, string][] = [[720, "crown"], [360, "moon"], [180, "star"], [30, "rock"], [6, "large"], [1, "small"]];
const TRAY_SLOTS = 6;
const GOLD = "#f4c542";
const ROCK = "#b4473c";

export function garbageIcons(total: number): [number, string][] {
  const out: [number, string][] = [];
  for (const [val, kind] of GARBAGE_ICONS) {
    while (total >= val && out.length < TRAY_SLOTS) {
      out.push([val, kind]);
      total -= val;
    }
  }
  return out;
}

function polyPath(p: Ctx, x: number, y: number, r: number, pts: number[][]) {
  p.beginPath();
  pts.forEach(([px, py], i) => (i ? p.lineTo(x + px * r, y + py * r) : p.moveTo(x + px * r, y + py * r)));
  p.closePath();
}

function drawGarbageIcon(p: Ctx, kind: string, x: number, y: number, r: number, alpha = 1) {
  if (kind === "small" || kind === "large") {
    const rr = r * (kind === "small" ? 0.58 : 0.92);
    p.fillStyle = radial(p, x - rr * 0.25, y - rr * 0.25, rr * 1.35, [[0, rgba("#e8f1fb", alpha * 0.85)], [0.55, rgba("#8ea3bd", alpha * 0.78)], [1, rgba("#435266", alpha * 0.95)]]);
    ellipse(p, x, y, rr, rr);
    p.fill();
    p.strokeStyle = rgba("#c7d8ed", alpha * 0.85);
    p.lineWidth = Math.max(1.1, rr * 0.14);
    p.stroke();
    p.fillStyle = rgba("#ffffff", alpha * 0.72);
    ellipse(p, x - rr * 0.28, y - rr * 0.28, rr * 0.24, rr * 0.16);
    p.fill();
  } else if (kind === "rock") {
    polyPath(p, x, y, r, [[-0.9, 0.55], [-0.75, -0.35], [-0.25, -0.85], [0.45, -0.75], [0.9, -0.15], [0.8, 0.6], [0.1, 0.85]]);
    p.fillStyle = radial(p, x - r * 0.25, y - r * 0.25, r * 1.4, [[0, rgba(lighter(ROCK, 145), alpha)], [0.6, rgba(ROCK, alpha)], [1, rgba(darker(ROCK, 150), alpha)]]);
    p.fill();
    p.strokeStyle = rgba(darker(ROCK, 190), alpha * 0.9);
    p.lineWidth = Math.max(1, r * 0.08);
    p.stroke();
    p.fillStyle = rgba(lighter(ROCK, 165), alpha * 0.8);
    ellipse(p, x - r * 0.28, y - r * 0.34, r * 0.26, r * 0.16);
    p.fill();
  } else if (kind === "star") {
    p.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5;
      const rr = k % 2 === 0 ? r * 0.98 : r * 0.98 * 0.45;
      k ? p.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a)) : p.moveTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
    }
    p.closePath();
    p.fillStyle = rgba(GOLD, alpha);
    p.fill();
    p.strokeStyle = rgba(darker(GOLD, 155), alpha * 0.85);
    p.lineWidth = Math.max(1, r * 0.08);
    p.stroke();
  } else if (kind === "moon") {
    p.save();
    p.beginPath();
    p.arc(x, y, r * 0.88, 0, Math.PI * 2);
    p.arc(x + r * 0.42, y - r * 0.22, r * 0.72, 0, Math.PI * 2, true);
    p.fillStyle = rgba(GOLD, alpha);
    p.fill("evenodd");
    p.restore();
  } else if (kind === "crown") {
    polyPath(p, x, y, r, [[-0.85, 0.6], [-0.95, -0.55], [-0.45, -0.05], [0, -0.8], [0.45, -0.05], [0.95, -0.55], [0.85, 0.6]]);
    p.fillStyle = rgba(GOLD, alpha);
    p.fill();
    p.strokeStyle = rgba(darker(GOLD, 155), alpha * 0.85);
    p.lineWidth = Math.max(1, r * 0.08);
    p.stroke();
    p.fillStyle = rgba(BLOB[1], alpha);
    ellipse(p, x, y + r * 0.22, r * 0.16, r * 0.16);
    p.fill();
  }
}

/** Pending garbage above a field as a tray of icons; garbage that can fall now is solid, the rest faded. */
export function drawGarbageIndicator(p: Ctx, rect: Rect, ready: number, incoming: number, cell: number) {
  const total = ready + incoming;
  if (total <= 0) return;
  const countW = cell * 0.85;
  const slot = Math.min((rect.w - countW) / TRAY_SLOTS, rect.h);
  const r = slot * 0.46;
  const cy = rect.y + rect.h / 2;
  let acc = 0;
  garbageIcons(total).forEach(([val, kind], k) => {
    acc += val;
    drawGarbageIcon(p, kind, rect.x + (k + 0.5) * slot, cy, r, acc <= ready ? 1 : 0.45);
  });
  p.fillStyle = ready ? theme.BAD : theme.INK2;
  p.font = font(cell * 0.32, true);
  textIn(p, { x: rect.x + rect.w - countW, y: rect.y, w: countW, h: rect.h }, String(total), "right", "middle");
}

export function garbageOffsets(pl: Player, frame: number): Float32Array {
  const t = pl.m.timing;
  const off = new Float32Array(W * H);
  const elapsed = Math.max(0, frame - pl.phase_start);
  if (!t.use_tables) {
    const prog = Math.min(1, elapsed / Math.max(1, pl.phase_end - pl.phase_start));
    for (let i = 0; i < W * H; i++) off[i] = pl.fall[i] * (1 - prog * prog);
    return off;
  }
  const speed = t.garbage_speed > 0 ? t.garbage_speed : 1;
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = 0; y < H; y++) n = Math.max(n, pl.fall[x * H + y]);
    if (n <= 0) continue;
    const left = Math.max(0, n - garbageFallCells(x, elapsed * speed));
    for (let y = 0; y < H; y++) if (pl.fall[x * H + y] > 0) off[x * H + y] = left;
  }
  return off;
}

export function dropOffsets(pl: Player, frame: number): Float32Array {
  const t = pl.m.timing;
  const off = new Float32Array(W * H);
  const elapsed = Math.max(0, frame - pl.phase_start);
  for (let i = 0; i < W * H; i++) {
    const f = pl.fall[i];
    if (!t.use_tables) off[i] = f * (1 - Math.min(1, elapsed / Math.max(1, pl.phase_end - pl.phase_start)));
    else if (t.chain_fall > 0) off[i] = Math.max(0, f - elapsed / t.chain_fall);
    else off[i] = Math.max(0, f - freeFallCells(elapsed));
  }
  return off;
}

export function settleOffsets(pl: Player, frame: number): Float32Array {
  const t = pl.m.timing;
  const off = new Float32Array(W * H);
  const elapsed = Math.max(0, frame - pl.phase_start);
  const speed = t.split_speed > 0 ? t.split_speed : 1;
  for (let i = 0; i < W * H; i++) {
    const f = pl.fall[i];
    if (!t.use_tables) off[i] = f * (1 - Math.min(1, elapsed / Math.max(1, pl.phase_end - pl.phase_start)));
    else off[i] = Math.max(0, f - freeFallCells(elapsed * speed - SPLIT_DELAY));
  }
  return off;
}

/** Cells (1 = popping) that would pop if the falling pair dropped where it is, or null. */
export function popPreview(board: Board, pc: { x: number; rot: number; ca: number; cc: number } | null): Int8Array | null {
  if (!pc) return null;
  const x2 = pc.x + DX[pc.rot];
  if (!(pc.x >= 0 && pc.x < W && x2 >= 0 && x2 < W)) return null;
  const b = board.slice();
  const hs = new Int32Array(W);
  core.getHeights(b, hs);
  core.place(b, hs, pc.x, pc.rot, pc.ca, pc.cc);
  const mark = new Int8Array(W * H);
  const [, popped] = core.findPops(b, mark, 1);
  if (popped === 0) return null;
  for (let i = 0; i < W * H; i++) mark[i] = mark[i] === 1 ? 1 : 0;
  return mark;
}

/** Without animations the glow does not pulse: it stays as at this frame. */
export const STILL_GLOW = POP_PREVIEW_PERIOD / 2;
export const popPreviewGlow = (frame: number) => 0.06 + 0.52 * (0.5 - 0.5 * Math.cos((2 * Math.PI * frame) / POP_PREVIEW_PERIOD));

export function drawPuyoPopup(p: Ctx, fp: FieldPainter, popup: any, frame: number) {
  const age = frame - (popup.frame | 0);
  const text = popup.text || "";
  if (!text || age < 0 || age >= 70) return;
  const alpha = age < 45 ? 1 : 1 - (age - 45) / 25;
  const t = Math.min(1, age / 70);
  const easeOut = 1 - (1 - t) * (1 - t);
  const popScale = 1.22 - 0.22 * Math.min(1, age / 8);
  const cell = fp.c;
  const r = fp.rect();
  const chain = popup.chain || 1;
  const f = font(cell * Math.min(0.86, 0.72 + 0.03 * Math.max(0, chain - 1)), true);
  p.font = f;
  const tw = p.measureText(text).width;
  const maxW = r.w * 0.92;
  const fit = tw > maxW ? maxW / tw : 1;
  const halfW = tw * fit * 0.5, halfH = cell * 0.4 * fit;
  const pad = cell * 0.16;
  let cx: number, cy: number;
  if (popup.col !== null && popup.col !== undefined && popup.row !== null) {
    cx = fp.cx(popup.col);
    cy = fp.cy(popup.row) - cell * 1.65 * easeOut;
  } else {
    cx = r.x + r.w / 2;
    cy = r.y + r.h * 0.35 - cell * 0.9 * easeOut;
  }
  cx = halfW * 2 + 2 * pad >= r.w ? r.x + r.w / 2 : Math.max(r.x + halfW + pad, Math.min(r.x + r.w - halfW - pad, cx));
  cy = Math.max(r.y + halfH + pad, Math.min(r.y + r.h - halfH - pad, cy));
  const base = popup.color ? BLOB[popup.color] : theme.WARN;
  styledText(p, cx, cy, text, f, base, { outline: mix(darker(base, 320), "#070a10", 0.55), outlineW: Math.max(2.6, cell * 0.13),
    alpha, scale: popScale, maxWidth: maxW, top: lighter(base, 155), shadow: Math.max(1.5, cell * 0.06) });
}

/** One player's whole field from live engine state. */
export function drawPlayer(p: Ctx, x0: number, y0: number, cell: number, pl: Player, frame: number,
  o: { ghost?: [number, number, number][][] | null; trigger?: Trigger | null; popup?: any; result?: [string, string] | null } = {}) {
  const fp = new FieldPainter(p, x0, y0, cell);
  fp.background();
  const ph = pl.phase;
  const pc = pl.piece;
  const preview = ph === PH_FALL && pc ? popPreview(pl.board, pc) : null;
  const still = pl.m.timing.instant;
  const pglow = preview ? popPreviewGlow(still ? STILL_GLOW : frame) : 0;
  const span = Math.max(1, pl.phase_end - pl.phase_start);
  const prog = Math.min(1, Math.max(0, (frame - pl.phase_start) / span));
  if (ph === PH_POP) fp.cells(pl.board, { mark: pl.mark, popProg: prog });
  else if (ph === PH_GARBAGE) fp.cells(pl.board, { offset: garbageOffsets(pl, frame) });
  else if (ph === PH_DROP) fp.cells(pl.board, { offset: dropOffsets(pl, frame) });
  else if (ph === PH_SETTLE) fp.cells(pl.board, { offset: settleOffsets(pl, frame) });
  else fp.cells(pl.board, { preview, previewGlow: pglow });
  if (o.trigger) {
    for (const [cx, cy] of o.trigger.cells) fp.outline(cx, cy, rgba(theme.INK, 0.9), Math.max(2, cell * 0.07));
    let coreH = 0;
    for (let y = 0; y < H; y++) if (pl.board[o.trigger.x * H + y] !== 0) coreH++;
    for (let k = 0; k < o.trigger.need; k++) if (coreH + k < VIS) fp.ghost(o.trigger.x, coreH + k, o.trigger.color, "+", 0.75);
  }
  if (o.ghost) {
    o.ghost.forEach((cells, i) => {
      for (const [col, row, colour] of cells) fp.ghost(col, row, colour, o.ghost!.length > 1 ? String(i + 1) : null, i === 0 ? 0.95 : 0.55);
    });
  }
  if (ph === PH_FALL && pc) {
    const hs = new Int32Array(W);
    core.getHeights(pl.board, hs);
    const px2 = pc.x + DX[pc.rot];
    const land: [number, number, number][] = pc.rot === 0 ? [[pc.x, hs[pc.x], pc.ca], [pc.x, hs[pc.x] + 1, pc.cc]]
      : pc.rot === 2 ? [[pc.x, hs[pc.x] + 1, pc.ca], [pc.x, hs[pc.x], pc.cc]] : [[pc.x, hs[pc.x], pc.ca], [px2, hs[px2], pc.cc]];
    for (const [lx, ly, lcol] of land) {
      if (lx >= 0 && lx < W && ly < pc.y - 0.6) {
        const lg = preview && ly >= 0 && ly < VIS && preview[lx * H + ly] ? pglow : 0;
        fp.landingHint(lx, ly, lcol, 0.42, lg);
      }
    }
    for (const [cx, cy, colour] of pc.cells()) if (cy <= H) fp.blob(cx, cy, colour);
    fp.outline(pc.x, pc.y, rgba("#ffffff", 0.72), Math.max(1.6, cell * 0.055));
  }
  if (o.popup) drawPuyoPopup(p, fp, o.popup, popupFrame(o.popup, frame, still));
  if (o.result) drawResult(p, fp.rect(), cell, o.result);
  return fp;
}

export function drawResult(p: Ctx, r: Rect, cell: number, result: [string, string]) {
  p.fillStyle = rgba("#000000", 0.62);
  roundRect(p, r, 6);
  p.fill();
  p.fillStyle = result[1];
  p.font = font(cell * 1.1, true);
  textIn(p, r, result[0], "center", "middle");
}

/** One step of the countdown ("3", "2", "1", "GO!") over a field; `prog` runs from 0 to 1 within the step. */
export function drawCountdown(p: Ctx, r: Rect, cell: number, [text, prog]: [string, number]) {
  const go = text === "GO!";
  const scale = 1.3 - 0.3 * Math.min(1, prog * 4); // each number lands big, then settles
  const alpha = prog < 0.7 ? 1 : Math.max(0, 1 - (prog - 0.7) / 0.3);
  if (!go) {
    p.fillStyle = "rgba(0,0,0,0.43)";
    roundRect(p, { x: r.x - 4, y: r.y - 4, w: r.w + 8, h: r.h + 8 }, 8);
    p.fill();
  }
  p.font = font(cell * (go ? 1.55 : 2.8) * scale, true);
  p.fillStyle = `rgba(0,0,0,${(0.59 * alpha).toFixed(3)})`;
  textIn(p, { ...r, x: r.x + 3, y: r.y + 3 }, text, "center", "middle");
  p.fillStyle = rgba(go ? theme.GOOD : theme.WARN, alpha);
  textIn(p, r, text, "center", "middle");
}

/** A replayed board without engine state (Replays page). */
export function drawStaticField(p: Ctx, x0: number, y0: number, cell: number, board: Board, ghost?: [number, number, number][][] | null) {
  const fp = new FieldPainter(p, x0, y0, cell);
  fp.background();
  fp.cells(board);
  if (ghost) ghost.forEach((cells, i) => cells.forEach(([c, r, col]) => fp.ghost(c, r, col, null, i === 0 ? 0.95 : 0.55)));
  return fp;
}
