/** Canvas drawing for Puyo Lab: the field (live engine state or an edited board, classic or custom size)
 * and the next-pair queue: beside the field as on the VS page (PC view), or in a panel of its own (phones). Built on the
 * main app's field painter (ui/board.ts) so both look the same. */
import { Player, PH_FALL, PH_SETTLE, PH_POP, PH_DROP, PH_GARBAGE, DX } from "../puyo/engine";
import * as core from "../puyo/core";
import { W, H, VIS, Board } from "../puyo/rules";
import {
  FieldPainter, popPreview, popPreviewGlow, STILL_GLOW, garbageOffsets, dropOffsets, settleOffsets, drawPuyoPopup, drawResult, drawCountdown, drawPair,
  drawGarbageIndicator, drawNextQueue, nextQueueHeight, NEXT_PAIR_RIGHT, PairSlot,
} from "../ui/board";
import {
  CustomPuyoPlayer, customDropOffsets, customGarbageOffsets, customSettleOffsets, getHeightsDims, popPreviewDims,
} from "./customPuyo";
import { theme, rgba, font, roundRect, linear, textIn } from "../ui/draw";
import { popupFrame } from "../util/animations";

type Ctx = CanvasRenderingContext2D;

export interface BoardGeo {
  c: number;
  x0: number;
  y0: number;
  cols: number;
  vis: number;
  h: number;
}

/** Room kept right of the field for the queue, in cells. */
const SIDE = NEXT_PAIR_RIGHT + 1.3;

/** Largest field that fits a w x h box (vis + 1 rows: the hidden row on top of the visible ones), with room beside it for
 * the queue if `side`. */
export function boardGeo(w: number, h: number, cols = W, vis = VIS, side = false): BoardGeo {
  const rows = vis + 1, unitsW = cols + (side ? SIDE : 0);
  const c = Math.max(4, Math.min((w - 12) / unitsW, (h - 8) / rows));
  return { c, x0: (w - unitsW * c) / 2, y0: (h - rows * c) / 2, cols, vis, h: rows };
}

/** Field cell under a point, or null. Row `vis` is the hidden row. */
export function cellAt(g: BoardGeo, px: number, py: number): [number, number] | null {
  const col = Math.floor((px - g.x0) / g.c);
  const row = g.h - 1 - Math.floor((py - g.y0) / g.c);
  if (col < 0 || col >= g.cols || row < 0 || row >= g.h) return null;
  return [col, row];
}

export function columnAt(g: BoardGeo, px: number): number | null {
  const col = Math.floor((px - g.x0) / g.c);
  return col >= 0 && col < g.cols ? col : null;
}

export interface FieldOpts {
  ghost: boolean;
  popGlow: boolean;
  preview?: Int8Array | null; // forced pop highlight (stopped between links)
  popup?: any;
  result?: [string, string] | null;
  countdown?: [string, number] | null;
  pending?: boolean; // draw the incoming garbage tray
  still?: boolean; // no animations: nothing pulses, popups stand still
  glowFrame?: number; // clock for the pulsing pop highlight (the match clock stops between links)
  plan?: [number, number, number][][] | null; // bot hint: where its planned placements rest, one entry per move
}

/** A field from live engine state (supports both standard 6x12 Player and custom-size CustomPuyoPlayer). */
export function drawField(p: Ctx, g: BoardGeo, pl: Player | CustomPuyoPlayer, frame: number, o: FieldOpts) {
  const { c: cell, x0, y0, cols, vis, h } = g;
  const isCustom = pl instanceof CustomPuyoPlayer;
  const fp = new FieldPainter(p, x0, y0, cell, cols, vis);
  fp.background();
  const ph = pl.phase;
  const pc = pl.piece;
  const forced = o.preview || null;
  const preview =
    forced ??
    (o.popGlow && ph === PH_FALL && pc
      ? isCustom
        ? popPreviewDims(pl.board, cols, vis, pc)
        : popPreview(pl.board, pc)
      : null);
  const pglow = preview ? popPreviewGlow(o.still ? STILL_GLOW : o.glowFrame ?? frame) : 0;
  const span = Math.max(1, pl.phase_end - pl.phase_start);
  const prog = Math.min(1, Math.max(0, (frame - pl.phase_start) / span));
  if (forced) fp.cells(pl.board, { preview, previewGlow: pglow });
  else if (ph === PH_POP) fp.cells(pl.board, { mark: pl.mark, popProg: prog });
  else if (ph === PH_GARBAGE)
    fp.cells(pl.board, { offset: isCustom ? customGarbageOffsets(pl, frame) : garbageOffsets(pl, frame) });
  else if (ph === PH_DROP)
    fp.cells(pl.board, { offset: isCustom ? customDropOffsets(pl, frame) : dropOffsets(pl, frame) });
  else if (ph === PH_SETTLE)
    fp.cells(pl.board, { offset: isCustom ? customSettleOffsets(pl, frame) : settleOffsets(pl, frame) });
  else fp.cells(pl.board, { preview, previewGlow: pglow });
  if (o.plan && ph === PH_FALL) {
    const n = o.plan.length;
    o.plan.forEach((cells, i) => {
      for (const [col, row, colour] of cells) fp.ghost(col, row, colour, n > 1 ? String(i + 1) : null, i === 0 ? 0.95 : 0.55);
    });
  }
  if (ph === PH_FALL && pc) {
    if (o.ghost) {
      const hs = new Int32Array(cols);
      if (isCustom) getHeightsDims(pl.board, cols, h, hs);
      else core.getHeights(pl.board, hs);
      const px2 = pc.x + DX[pc.rot];
      const land: [number, number, number][] = pc.rot === 0 ? [[pc.x, hs[pc.x], pc.ca], [pc.x, hs[pc.x] + 1, pc.cc]]
        : pc.rot === 2 ? [[pc.x, hs[pc.x] + 1, pc.ca], [pc.x, hs[pc.x], pc.cc]] : [[pc.x, hs[pc.x], pc.ca], [px2, hs[px2], pc.cc]];
      for (const [lx, ly, lcol] of land) {
        if (lx >= 0 && lx < cols && ly < pc.y - 0.6) {
          const lg = preview && ly >= 0 && ly < vis && preview[lx * h + ly] ? pglow : 0;
          fp.landingHint(lx, ly, lcol, 0.42, lg);
        }
      }
    }
    for (const [cx, cy, colour] of pc.cells()) if (cy <= h) fp.blob(cx, cy, colour);
    fp.outline(pc.x, pc.y, rgba("#ffffff", 0.72), Math.max(1.6, cell * 0.055));
  }
  if (o.pending && pl.pending + pl.incoming > 0)
    drawGarbageIndicator(p, { x: x0, y: y0 + cell * 0.06, w: cols * cell, h: cell * 0.82 }, pl.pending, pl.incoming, cell);
  if (o.popup) drawPuyoPopup(p, fp, o.popup, popupFrame(o.popup, frame, !!o.still));
  if (o.result) drawResult(p, fp.rect(), cell, o.result);
  // as large as on the VS page (a field 6 cells wide), whatever the board size
  if (o.countdown) drawCountdown(p, fp.rect(), (cols * cell) / 6, o.countdown);
}

/** An edited board: every cell including the hidden row, with the first pops glowing. */
export function drawEditField(p: Ctx, g: BoardGeo, board: Board, preview: Int8Array | null, frame: number) {
  const fp = new FieldPainter(p, g.x0, g.y0, g.c, g.cols, g.vis);
  fp.background();
  // faint grid marks for the hidden row so it can be painted
  p.strokeStyle = rgba(theme.GRID, 0.6);
  p.lineWidth = 1;
  p.setLineDash([3, 4]);
  p.strokeRect(g.x0 + 0.5, g.y0 + 0.5, g.cols * g.c - 1, g.c - 1);
  p.setLineDash([]);
  fp.cells(board, { preview, previewGlow: preview ? popPreviewGlow(frame) : 0 });
}

export type QueueSlot = PairSlot;

/** The queue at the field's upper right, placed and sized as on the VS page; smaller only where a low board could not hold
 * all its pairs. */
export function drawSideQueue(p: Ctx, g: BoardGeo, pairs: [number, number][], nowFirst: boolean): QueueSlot[] {
  const c = g.c * Math.min(1, g.vis / (nextQueueHeight(pairs.length) - 1));
  return drawNextQueue(p, g.x0 + g.cols * g.c + NEXT_PAIR_RIGHT * c, g.y0 + g.c - c, c, pairs, 1, nowFirst);
}

/** The queue, laid out down or across the box, whichever gives bigger blobs. */
export function drawQueue(p: Ctx, w: number, h: number, pairs: [number, number][], nowFirst: boolean): QueueSlot[] {
  const n = pairs.length;
  p.clearRect(0, 0, w, h);
  if (!n) return [];
  const cv = Math.min((w - 6) / 1.45, (h - 6) / (n * 2.75 - 0.35));
  const ch = Math.min((w - 6) / (n * 1.75 - 0.35), (h - 6) / 2.6);
  const across = ch > cv;
  const c = Math.max(4, across ? ch : cv);
  const bw = c * 1.4, bh = c * 2.4;
  const total = across ? n * c * 1.75 - c * 0.35 : n * c * 2.75 - c * 0.35;
  const slots: QueueSlot[] = [];
  for (let k = 0; k < n; k++) {
    const bx = across ? (w - total) / 2 + k * c * 1.75 : (w - bw) / 2;
    const by = across ? (h - bh) / 2 : (h - total) / 2 + k * c * 2.75;
    const box = { x: bx, y: by, w: bw, h: bh };
    const now = nowFirst && k === 0;
    p.fillStyle = linear(p, box.x, box.y, box.x, box.y + box.h, [[0, "#171e2b"], [1, "#101520"]]);
    p.strokeStyle = now ? theme.ACCENT : "#334159";
    p.lineWidth = Math.max(1.4, c * (now ? 0.07 : 0.048));
    roundRect(p, box, c * 0.24);
    p.fill();
    p.stroke();
    const x = bx + c * 0.2, y = by + c * 0.2;
    drawPair(p, x, y, c, pairs[k], k === 0 || nowFirst ? 1 : 0.85);
    if (now) {
      // a small tab on the box's bottom edge
      const tw = c * 0.82, th = c * 0.3;
      const tab = { x: box.x + (box.w - tw) / 2, y: box.y + box.h - th * 0.55, w: tw, h: th };
      p.fillStyle = theme.ACCENT;
      roundRect(p, tab, th / 2);
      p.fill();
      p.fillStyle = "#0b1220";
      p.font = font(c * 0.21, true);
      textIn(p, tab, "NOW", "center", "middle");
    }
    slots.push({ k, x, y, c });
  }
  return slots;
}

/** Which queued blob a point hits: [slot, blob] (blob 0 = bottom). */
export function queueHit(slots: QueueSlot[], px: number, py: number): [number, number] | null {
  for (const s of slots) {
    if (px >= s.x - s.c * 0.2 && px <= s.x + s.c * 1.2 && py >= s.y - s.c * 0.2 && py <= s.y + s.c * 2.2) {
      return [s.k, py >= s.y + s.c ? 0 : 1];
    }
  }
  return null;
}
