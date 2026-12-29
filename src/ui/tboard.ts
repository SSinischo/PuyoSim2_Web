/** Drawing of falling-block fields: blocks, the active piece and its shadow, the clear animation, hint ghosts,
 * hold box, queue and attack gauge (port of ui/tboard.py). A 10x20 field fills the area of a 6x12 Puyo field. */
import * as tc from "../tetris/core";
import { TetrisPlayer } from "../tetris/engine";
import { PH_FALL, PH_CLEAR } from "../puyo/phases";
import { W, H, VIS, GARBAGE_COLOR, TS_NONE, TS_MINI, TS_FULL, cdx, cdy } from "../tetris/rules";
import type { TMove } from "../types";
import { theme, TETRO, rgba, lighter, darker, font, roundRect, ellipse, radial, linear, textIn, styledText, Rect } from "./draw";
import { drawResult } from "./board";
import { popupFrame } from "../util/animations";

export const SCALE = 12.0 / 20.0;
const HIDDEN_SHOWN = 1.5;
type Ctx = CanvasRenderingContext2D;

export const blockColor = (c: number) => TETRO[c] || theme.MUTED;

export class TFieldPainter {
  constructor(public p: Ctx, public x0: number, public y0: number, public b: number) {}
  cx(col: number) {
    return this.x0 + col * this.b;
  }
  cy(row: number) {
    return this.y0 + (VIS - 1 - row) * this.b;
  }
  rect(): Rect {
    return { x: this.x0, y: this.y0, w: W * this.b, h: VIS * this.b };
  }
  background() {
    const p = this.p, b = this.b, r = this.rect();
    p.lineWidth = 1.5;
    p.strokeStyle = "#2c374c";
    p.fillStyle = "#141a26";
    roundRect(p, { x: r.x - 5, y: r.y - 5, w: r.w + 10, h: r.h + 10 }, 10);
    p.fill();
    p.stroke();
    p.fillStyle = linear(p, r.x, r.y, r.x, r.y + r.h, [[0, "#080c13"], [1, "#0e1420"]]);
    roundRect(p, { x: r.x - 2, y: r.y - 2, w: r.w + 4, h: r.h + 4 }, 7);
    p.fill();
    p.strokeStyle = rgba(theme.GRID, 0.75);
    p.lineWidth = 1;
    p.beginPath();
    for (let i = 1; i < W; i++) {
      const x = Math.round(this.x0 + i * b) + 0.5;
      p.moveTo(x, r.y);
      p.lineTo(x, r.y + r.h);
    }
    for (let j = 1; j < VIS; j++) {
      const y = Math.round(r.y + j * b) + 0.5;
      p.moveTo(r.x, y);
      p.lineTo(r.x + r.w, y);
    }
    p.stroke();
  }
  block(col: number, row: number, color: number, alpha = 1, glow = 0) {
    const p = this.p, b = this.b;
    if (row >= VIS + HIDDEN_SHOWN) return;
    if (row >= VIS) alpha *= 0.45;
    const x = this.cx(col), y = this.cy(row);
    const base = blockColor(color);
    const inset = Math.max(0.5, b * 0.04);
    const r = { x: x + inset, y: y + inset, w: b - 2 * inset, h: b - 2 * inset };
    p.fillStyle = rgba(base, alpha);
    roundRect(p, r, b * 0.12);
    p.fill();
    p.fillStyle = rgba(lighter(base, 140), alpha * 0.85);
    p.fillRect(r.x, r.y, r.w, r.h * 0.18);
    p.fillStyle = rgba(darker(base, 150), alpha * 0.7);
    p.fillRect(r.x, r.y + r.h - r.h * 0.16, r.w, r.h * 0.16);
    if (color === GARBAGE_COLOR) {
      p.fillStyle = rgba(darker(base, 170), alpha);
      const d = b * 0.13;
      ellipse(p, r.x + r.w / 2 - b * 0.17, r.y + r.h / 2, d, d);
      p.fill();
      ellipse(p, r.x + r.w / 2 + b * 0.17, r.y + r.h / 2, d, d);
      p.fill();
    }
    if (glow > 0) {
      p.fillStyle = rgba("#ffffff", alpha * glow);
      roundRect(p, r, b * 0.12);
      p.fill();
    }
  }
  outline(col: number, row: number, color: number, alpha = 0.9, dashed = false, label: string | null = null, width: number | null = null) {
    const p = this.p, b = this.b;
    if (row >= VIS + HIDDEN_SHOWN) return;
    const x = this.cx(col), y = this.cy(row);
    const r = { x: x + b * 0.08, y: y + b * 0.08, w: b * 0.84, h: b * 0.84 };
    const base = blockColor(color);
    p.fillStyle = rgba(base, 0.14 * alpha);
    roundRect(p, r, b * 0.12);
    p.fill();
    if (dashed) p.setLineDash([Math.max(3, b * 0.22), Math.max(2, b * 0.14)]);
    p.strokeStyle = rgba(lighter(base, 125), alpha);
    p.lineWidth = width || Math.max(1.2, b * 0.08);
    p.stroke();
    p.setLineDash([]);
    if (label) {
      p.fillStyle = rgba(theme.INK, alpha);
      p.font = font(b * 0.55, true);
      textIn(p, r, label, "center", "middle");
    }
  }
  cells(colors: Int8Array, flashRows: Set<number> = new Set(), flash = 0) {
    const top = Math.min(H, Math.trunc(VIS + HIDDEN_SHOWN) + 1);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < top; y++) {
        const c = colors[x * H + y];
        if (!c) continue;
        if (flashRows.has(y)) this.block(x, y, c, 1 - Math.max(0, flash - 0.6) / 0.4, Math.min(1, flash * 2));
        else this.block(x, y, c);
      }
    }
  }
}

export function piecePreview(p: Ctx, cx: number, cy: number, block: number, piece: number, alpha = 1) {
  if (piece === null || piece < 0) return;
  const cells = [0, 1, 2, 3].map((k) => [cdx(piece, 0, k), cdy(piece, 0, k)]);
  const xs = cells.map((c) => c[0]), ys = cells.map((c) => c[1]);
  const w = (Math.max(...xs) - Math.min(...xs) + 1) * block;
  const h = (Math.max(...ys) - Math.min(...ys) + 1) * block;
  const fp = new TFieldPainter(p, 0, 0, block);
  for (const [x, y] of cells) {
    fp.x0 = cx - w / 2 + (x - Math.min(...xs)) * block;
    fp.y0 = cy - h / 2 + (Math.max(...ys) - y) * block - (VIS - 1) * block;
    fp.block(0, 0, piece + 1, alpha);
  }
}

/** Where the pieces of a planned line would rest, one list of (col, row, colour) per move. */
export function tplanCells(pl: TetrisPlayer, plan: TMove[]): [number, number, number][][] {
  if (pl.piece === null || !plan.length) return [];
  const b = pl.board.slice();
  const pieces = [pl.piece.type, ...pl.queue(Math.max(6, plan.length + 1))];
  let hold = pl.hold_piece;
  const out: [number, number, number][][] = [];
  let qi = 0;
  for (let k = 0; k < plan.length; k++) {
    const mv = plan[k];
    if (qi >= pieces.length) break;
    const cur = pieces[qi];
    let p: number;
    if (mv.hold) {
      if (k === 0 && pl.turn_held) {
        p = cur;
        qi++;
      } else if (hold < 0) {
        if (qi + 1 >= pieces.length) break;
        p = pieces[qi + 1];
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
    if (!tc.fits(b, p, mv.rot, mv.x, mv.y)) break;
    out.push([0, 1, 2, 3].map((j) => [mv.x + cdx(p, mv.rot, j), mv.y + cdy(p, mv.rot, j), p + 1]));
    tc.lock(b, p, mv.rot, mv.x, mv.y);
  }
  return out;
}

function popupParts(pp: any) {
  const lines = pp.lines | 0, spin = pp.spin | 0, combo = pp.combo ?? -1;
  const words = ["", "SINGLE", "DOUBLE", "TRIPLE", "TETRIS"];
  let title: string, effect: string;
  if (spin === TS_FULL) {
    title = "T-SPIN " + ["ZERO", "SINGLE", "DOUBLE", "TRIPLE"][Math.min(Math.max(lines, 0), 3)];
    effect = "tspin";
  } else if (spin === TS_MINI) {
    title = "MINI T-SPIN" + (lines > 0 && lines < words.length ? " " + words[lines] : "");
    effect = "tspin";
  } else {
    title = lines >= 0 && lines < words.length ? words[lines] : "TETRIS";
    effect = lines === 4 ? "tetris" : "normal";
  }
  return { title, comboText: combo >= 1 ? `${combo} COMBO` : "", combo, b2b: !!pp.b2b, pc: !!pp.pc, effect, frame: pp.frame | 0 };
}

function tspinFx(p: Ctx, cx: number, cy: number, r: Rect, cell: number, age: number, alpha: number) {
  const k = Math.min(1, age / 32);
  if (k >= 1) return;
  const fa = (1 - k) * alpha;
  const rad = cell * (1.35 + 1.3 * k);
  p.save();
  p.beginPath();
  p.rect(r.x, r.y, r.w, r.h);
  p.clip();
  p.fillStyle = radial(p, cx, cy, rad, [[0, rgba("#d58cff", fa * 0.52)], [0.45, rgba("#a962eb", fa * 0.24)], [1, rgba("#a962eb", 0)]]);
  ellipse(p, cx, cy, rad, rad * 0.62);
  p.fill();
  const ringR = cell * (0.55 + 1.45 * k);
  p.strokeStyle = rgba("#e8c4ff", fa * 0.72);
  p.lineWidth = Math.max(1.2, cell * 0.07 * (1 - k));
  ellipse(p, cx, cy, ringR, ringR * 0.52);
  p.stroke();
  const dist = cell * (0.45 + 1.65 * k);
  const sr = Math.max(1, cell * 0.11 * (1 - k));
  p.fillStyle = rgba("#f3dcff", fa * 0.9);
  for (let i = 0; i < 6; i++) {
    const ang = age * 0.14 + (i * Math.PI) / 3;
    ellipse(p, cx + dist * Math.cos(ang), cy + dist * 0.55 * Math.sin(ang), sr, sr);
    p.fill();
  }
  p.restore();
}

function tetrisFx(p: Ctx, cx: number, cy: number, r: Rect, cell: number, age: number, alpha: number) {
  const k = Math.min(1, age / 30);
  if (k >= 1) return;
  const fa = (1 - k) * alpha;
  const rad = cell * (1.55 + 1.4 * k);
  p.save();
  p.beginPath();
  p.rect(r.x, r.y, r.w, r.h);
  p.clip();
  p.fillStyle = radial(p, cx, cy, rad, [[0, rgba("#c4f7ff", fa * 0.55)], [0.45, rgba("#38cbe8", fa * 0.28)], [1, rgba("#38cbe8", 0)]]);
  ellipse(p, cx, cy, rad, rad * 0.58);
  p.fill();
  const barW = r.w * (0.35 + 0.65 * Math.min(1, k * 1.6));
  const barH = Math.max(1.2, cell * 0.075 * (1 - k));
  const spread = cell * (0.46 + 0.34 * k);
  for (const sign of [-1, 1]) {
    const by = cy + sign * spread;
    p.fillStyle = linear(p, cx - barW / 2, by, cx + barW / 2, by, [[0, rgba("#38cbe8", 0)], [0.5, rgba("#e8fcff", fa * 0.92)], [1, rgba("#38cbe8", 0)]]);
    p.fillRect(cx - barW / 2, by - barH / 2, barW, barH);
  }
  p.restore();
}

export function drawTetrisPopup(p: Ctx, fp: TFieldPainter, cell: number, popup: any, frame: number) {
  const pp = popupParts(popup);
  const age = frame - pp.frame;
  if (age < 0 || age >= 85) return;
  const alpha = age < 55 ? 1 : 1 - (age - 55) / 30;
  const r = fp.rect();
  const cx = r.x + r.w / 2;
  const maxW = r.w * 0.92;
  const baseY = r.y + r.h * 0.31 - age * 0.18;
  if (pp.b2b)
    styledText(p, cx, baseY - cell * 0.62, "B2B", font(cell * 0.34, true), theme.WARN, { top: "#fff2b2", outline: "#1e1204",
      outlineW: Math.max(2, cell * 0.09), alpha, scale: 1.12 - 0.12 * Math.min(1, age / 7), maxWidth: maxW, shadow: Math.max(1, cell * 0.04) });
  if (pp.title) {
    if (pp.effect === "tspin") {
      tspinFx(p, cx, baseY, r, cell, age, alpha);
      const angle = age < 24 ? -18 * Math.exp(-age / 4.2) * Math.cos(age * 0.65) : 0;
      styledText(p, cx, baseY, pp.title, font(cell * 0.64, true), TETRO[3], { top: "#f0ccff", outline: "#1c0933",
        outlineW: Math.max(2.6, cell * 0.13), alpha, scale: 1.36 - 0.36 * Math.min(1, age / 10), angle, maxWidth: maxW, shadow: Math.max(1.5, cell * 0.06) });
    } else if (pp.effect === "tetris") {
      tetrisFx(p, cx, baseY, r, cell, age, alpha);
      const bounce = age < 14 ? 0.08 * Math.sin(Math.min(1, age / 14) * Math.PI) : 0;
      styledText(p, cx, baseY, pp.title, font(cell * 0.78, true), TETRO[1], { top: "#e6fcff", outline: "#062136",
        outlineW: Math.max(2.8, cell * 0.14), alpha, scale: 1.46 - 0.46 * Math.min(1, age / 7) + bounce, maxWidth: maxW, shadow: Math.max(1.5, cell * 0.06) });
    } else {
      styledText(p, cx, baseY, pp.title, font(cell * 0.56, true), "#d6e2f5", { top: "#ffffff", outline: "#070a10",
        outlineW: Math.max(2.2, cell * 0.11), alpha, scale: 1.12 - 0.12 * Math.min(1, age / 7), maxWidth: maxW, shadow: Math.max(1.5, cell * 0.05) });
    }
  }
  let nextY = baseY + cell * 0.78;
  if (pp.comboText) {
    const [fill, top] = pp.combo <= 2 ? [theme.WARN, "#fff0b3"] : pp.combo <= 5 ? ["#f28d35", "#ffe0a8"] : [theme.BAD, "#ffd1c2"];
    const boost = Math.min(1.18, 1 + 0.025 * Math.max(0, pp.combo - 1));
    styledText(p, cx, nextY, pp.comboText, font(cell * 0.46, true), fill, { top, outline: "#1c0d04", outlineW: Math.max(2.2, cell * 0.1),
      alpha, scale: (1.18 - 0.18 * Math.min(1, age / 8)) * boost, maxWidth: maxW, shadow: Math.max(1.2, cell * 0.05) });
    nextY += cell * 0.66;
  }
  if (pp.pc)
    styledText(p, cx, nextY, "PERFECT CLEAR", font(cell * 0.5, true), theme.WARN, { top: "#ffffff", outline: "#241502",
      outlineW: Math.max(2.4, cell * 0.11), alpha, scale: 1.2 - 0.2 * Math.min(1, age / 9), maxWidth: maxW, shadow: Math.max(1.5, cell * 0.06) });
}

export function drawChip(p: Ctx, fp: TFieldPainter, cell: number, text: string) {
  const r = fp.rect();
  p.save();
  p.font = font(cell * 0.27, true);
  const h = cell * 0.46;
  let label = text;
  const maxW = r.w - cell * 0.2;
  while (p.measureText(label).width + cell * 0.55 > maxW && label.length > 3) label = label.slice(0, -2) + "…";
  const w = Math.min(maxW, p.measureText(label).width + cell * 0.55);
  const box = { x: r.x + r.w / 2 - w / 2, y: r.y + cell * 0.12, w, h };
  p.strokeStyle = rgba(theme.ACCENT, 0.55);
  p.lineWidth = 1;
  p.fillStyle = rgba("#0a0f1a", 0.78);
  roundRect(p, box, h / 2);
  p.fill();
  p.stroke();
  p.fillStyle = theme.ACCENT;
  textIn(p, box, label, "center", "middle");
  p.restore();
}

export function drawTetrisPlayer(p: Ctx, x0: number, top: number, cell: number, pl: TetrisPlayer, frame: number,
  o: { ghost?: [number, number, number][][] | null; popup?: any; result?: [string, string] | null; target?: [number, [number, number][]][] | null; chip?: string | null } = {}) {
  const block = cell * SCALE;
  const fp = new TFieldPainter(p, x0, top + cell, block);
  fp.background();
  if (pl.phase === PH_CLEAR && pl.clear_colors_before) {
    const prog = Math.min(1, Math.max(0, (frame - pl.phase_start) / Math.max(1, pl.phase_end - pl.phase_start)));
    fp.cells(pl.clear_colors_before, new Set(pl.clear_rows), prog);
  } else fp.cells(pl.colors);
  if (o.target) {
    const taken = new Set((o.ghost || []).flat().map(([c, r]) => `${c},${r}`));
    for (const [piece, cells] of o.target) {
      for (const [col, row] of cells) {
        if (!taken.has(`${col},${row}`) && row >= 0 && row < H && !((pl.board[row] >> col) & 1))
          fp.outline(col, row, piece + 1, 0.32, false, null, Math.max(1, block * 0.05));
      }
    }
  }
  if (o.ghost) {
    o.ghost.forEach((cells, i) => {
      const top = cells.reduce((a, c) => (c[1] > a[1] ? c : a), cells[0]);
      for (const [col, row, colour] of cells)
        fp.outline(col, row, colour, i === 0 ? 0.95 : 0.5, true, o.ghost!.length > 1 && col === top[0] && row === top[1] ? String(i + 1) : null);
    });
  }
  if (o.chip) drawChip(p, fp, cell, o.chip);
  const pc = pl.piece;
  if (pl.phase === PH_FALL && pc) {
    const ly = tc.dropY(pl.board, pc.type, pc.rot, pc.x, pc.y);
    if (ly < pc.y) for (const [cx, cy] of tc.pieceCells(pc.type, pc.rot, pc.x, ly)) fp.outline(cx, cy, pc.type + 1, 0.55, false, null, Math.max(1, block * 0.06));
    for (const [cx, cy] of pc.cells()) fp.block(cx, cy, pc.type + 1);
  }
  if (o.popup) drawTetrisPopup(p, fp, cell, o.popup, popupFrame(o.popup, frame, pl.m.ttiming.instant));
  if (o.result) drawResult(p, fp.rect(), cell, o.result);
  return fp;
}

/** Where HOLD and NEXT stand beside a field, in cells (a field is 6 wide): HOLD starts this far left of the field, NEXT
 * this far right of it. */
export const HOLD_LEFT = 2.35;
export const NEXT_RIGHT = 0.6;
/** How far HOLD's box reaches below the top of the field, in cells. */
export const HOLD_BOTTOM = 1.65;

function sideBox(p: Ctx, box: Rect, top: number, c: number, label: string, line: string, lineW: number, ink = theme.INK2) {
  p.fillStyle = ink;
  p.font = font(c * 0.31, true);
  textIn(p, { x: box.x, y: top + c * 0.9, w: box.w, h: c * 0.45 }, label, "center", "middle");
  p.fillStyle = linear(p, box.x, box.y, box.x, box.y + box.h, [[0, "#171e2b"], [1, "#101520"]]);
  p.strokeStyle = line;
  p.lineWidth = lineW;
  roundRect(p, box, c * 0.22);
  p.fill();
  p.stroke();
}

/** NEXT, at the field's upper right: the next piece boxed, the later ones smaller below it. Used by the VS page and Tetris
 * Lab. `now` marks the first piece as the one in play (the lab's editor); `roomy` draws the later ones larger and further
 * apart, for small touch screens. Returns each piece's area. */
export function drawTetrisNext(p: Ctx, nx: number, top: number, cell: number, queue: number[], now = false, roomy = false): Rect[] {
  const c = cell, blk = c * 0.36;
  const box = { x: nx - c * 0.15, y: top + c * 1.4, w: c * 1.9, h: c * 1.25 };
  sideBox(p, box, top, c, now ? "NOW" : "NEXT", now ? theme.ACCENT : "#334159", Math.max(1.4, c * 0.048), now ? theme.ACCENT : theme.INK2);
  const pitch = c * (roomy ? 1.2 : 0.95), size = blk * (roomy ? 1 : 0.85);
  return queue.map((piece, k) => {
    if (k === 0) {
      piecePreview(p, box.x + box.w / 2, box.y + box.h / 2, blk * 1.15, piece);
      return box;
    }
    const y = top + c * 3.35 + (k - 1) * pitch;
    piecePreview(p, box.x + box.w / 2, y, size, piece, 0.82);
    return { x: box.x, y: y - pitch / 2, w: box.w, h: pitch };
  });
}

/** HOLD, at the field's upper left; dimmed while the piece can't be swapped. Returns its box. */
export function drawTetrisHold(p: Ctx, hx: number, top: number, cell: number, piece: number, usable: boolean): Rect {
  const c = cell;
  const hb = { x: hx, y: top + c * 1.4, w: c * 1.9, h: c * 1.25 };
  sideBox(p, hb, top, c, "HOLD", "#293448", Math.max(1.1, c * 0.04));
  if (piece >= 0) piecePreview(p, hb.x + hb.w / 2, hb.y + hb.h / 2, c * 0.36 * 1.15, piece, usable ? 1 : 0.4);
  return hb;
}

export function drawTetrisSide(p: Ctx, nx: number, hx: number, top: number, cell: number, pl: TetrisPlayer) {
  drawTetrisNext(p, nx, top, cell, pl.queue());
  drawTetrisHold(p, hx, top, cell, pl.hold_piece, pl.can_hold || pl.phase !== PH_FALL);
}

export function drawGauge(p: Ctx, x: number, top: number, cell: number, gauge: number, hRows = 12) {
  if (gauge <= 0) return;
  const hgt = hRows * cell;
  const y1 = top + cell + hgt;
  const frac = Math.min(1, gauge / 20);
  const col = gauge < 20 ? theme.GOOD : gauge < 40 ? theme.WARN : theme.BAD;
  p.fillStyle = rgba(theme.LINE, 0.8);
  roundRect(p, { x, y: top + cell, w: cell * 0.16, h: hgt }, 3);
  p.fill();
  p.fillStyle = col;
  roundRect(p, { x, y: y1 - hgt * frac, w: cell * 0.16, h: hgt * frac }, 3);
  p.fill();
  p.font = font(cell * 0.3, true);
  textIn(p, { x: x - cell * 0.32, y: top + cell * 0.5, w: cell * 0.8, h: cell * 0.42 }, String(gauge), "center", "middle");
}

export function tetrisStatsLine(pl: TetrisPlayer): string {
  const bits = [`${pl.lines} lines`];
  if (pl.tspins) bits.push(`${pl.tspins} T-spin${pl.tspins !== 1 ? "s" : ""}`);
  if (pl.tetrises) bits.push(`${pl.tetrises} Tetris${pl.tetrises !== 1 ? "es" : ""}`);
  if (pl.pcs) bits.push(`${pl.pcs} PC`);
  if (pl.b2b) bits.push("B2B");
  if (pl.combo >= 1) bits.push(`${pl.combo} combo`);
  return bits.join(" · ");
}

/** A replayed falling-block board (rows only; colours unknown) for the Replays page. */
export function drawStaticTField(p: Ctx, x0: number, top: number, cell: number, rows: Uint16Array, ghost?: [number, number, number][][] | null) {
  const block = cell * SCALE;
  const fp = new TFieldPainter(p, x0, top + cell, block);
  fp.background();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((rows[y] >> x) & 1) fp.block(x, y, 9);
  if (ghost) ghost.forEach((cells, i) => cells.forEach(([c, r, col]) => fp.outline(c, r, col, i === 0 ? 0.95 : 0.5, true)));
  return fp;
}
