/** Canvas drawing for Tetris Lab: live field, ghost, clear animation, opener target slots, bot plan,
 * edited board, and the Hold + Next queue panel. Built on ui/tboard.ts so desktop and lab look identical. */
import * as tc from "../tetris/core";
import { TetrisPlayer } from "../tetris/engine";
import { PH_FALL, PH_CLEAR } from "../puyo/phases";
import { W, H, VIS, PIECE_NAMES, cdx, cdy } from "../tetris/rules";
import { TFieldPainter, piecePreview, drawTetrisPopup } from "../ui/tboard";
import { drawResult } from "../ui/board";
import { theme, rgba, font, roundRect, linear, textIn } from "../ui/draw";

type Ctx = CanvasRenderingContext2D;

export interface TBoardGeo {
  b: number; // block size in px
  x0: number;
  y0: number; // top of the 20 visible rows
}

/** Largest 10x20 (+1.5 buffer headroom) field fitting a w x h box. */
export function tboardGeo(w: number, h: number): TBoardGeo {
  const b = Math.max(4, Math.min((w - 14) / W, (h - 10) / (VIS + 1.6)));
  return { b, x0: (w - W * b) / 2, y0: (h - VIS * b) / 2 + b * 0.65 };
}

/** Board cell under a point (rows 0..21 editable), or null. */
export function tcellAt(g: TBoardGeo, px: number, py: number): [number, number] | null {
  const col = Math.floor((px - g.x0) / g.b);
  const row = VIS - 1 - Math.floor((py - g.y0) / g.b);
  if (col < 0 || col >= W || row < 0 || row >= VIS + 2) return null;
  return [col, row];
}

export function tcolAt(g: TBoardGeo, px: number): number | null {
  const col = Math.floor((px - g.x0) / g.b);
  return col >= 0 && col < W ? col : null;
}

export interface TFieldOpts {
  ghost: boolean;
  popup?: any;
  result?: [string, string] | null;
  plan?: [number, number, number][][] | null;
  planHold?: boolean;
  openerTargets?: [number, [number, number][]][] | null; // [[pieceType, [[x, y], ...]]]
  openerNext?: [number, number, number][] | null; // highlighted next opener placement
  openerHold?: boolean;
  garbageQueued?: number;
}

export function drawTetrisField(p: Ctx, g: TBoardGeo, pl: TetrisPlayer, frame: number, o: TFieldOpts) {
  const fp = new TFieldPainter(p, g.x0, g.y0, g.b);
  fp.background();
  const r = fp.rect();

  // Incoming garbage meter on left edge
  if (o.garbageQueued && o.garbageQueued > 0) {
    const gh = Math.min(VIS, o.garbageQueued) * g.b;
    p.fillStyle = rgba(theme.BAD, 0.85);
    roundRect(p, { x: r.x - 5, y: r.y + r.h - gh, w: 4, h: gh }, 2);
    p.fill();
  }

  // Opener target slots (under settled blocks/active piece)
  if (o.openerTargets && o.openerTargets.length) {
    for (const [pt, cells] of o.openerTargets) {
      for (const [cx, cy] of cells) {
        fp.outline(cx, cy, pt + 1, 0.55, false, PIECE_NAMES[pt], Math.max(1.1, g.b * 0.06));
      }
    }
  }

  // Settled cells (with line-clear flash animation)
  const ph = pl.phase;
  if (ph === PH_CLEAR && pl.clear_colors_before) {
    const span = Math.max(1, pl.phase_end - pl.phase_start);
    const prog = Math.min(1, Math.max(0, (frame - pl.phase_start) / span));
    fp.cells(pl.clear_colors_before, new Set(pl.clear_rows), prog);
  } else {
    fp.cells(pl.colors);
  }

  // Opener recommended next placement
  if (o.openerNext && ph === PH_FALL) {
    for (const [cx, cy, col] of o.openerNext) {
      fp.outline(cx, cy, col, 0.98, true, o.openerHold ? "H" : "★", Math.max(1.8, g.b * 0.095));
    }
  }

  // Bot hint plan
  if (o.plan && ph === PH_FALL) {
    const n = o.plan.length;
    o.plan.forEach((cells, i) => {
      const lab = i === 0 && o.planHold ? "H" : n > 1 ? String(i + 1) : null;
      for (const [cx, cy, col] of cells) {
        fp.outline(cx, cy, col, i === 0 ? 0.95 : 0.52, true, lab, i === 0 ? Math.max(1.8, g.b * 0.09) : undefined);
      }
    });
  }

  // Active piece + landing ghost
  const pc = pl.piece;
  if (ph === PH_FALL && pc) {
    if (o.ghost) {
      const gy = tc.dropY(pl.board, pc.type, pc.rot, pc.x, pc.y);
      if (gy < pc.y) {
        for (let k = 0; k < 4; k++) {
          fp.outline(pc.x + cdx(pc.type, pc.rot, k), gy + cdy(pc.type, pc.rot, k), pc.type + 1, 0.45);
        }
      }
    }
    for (let k = 0; k < 4; k++) {
      fp.block(pc.x + cdx(pc.type, pc.rot, k), pc.y + cdy(pc.type, pc.rot, k), pc.type + 1);
    }
  }

  if (o.popup) drawTetrisPopup(p, fp, g.b * (20 / 12), o.popup, frame);
  if (o.result) drawResult(p, r, g.b * (20 / 12), o.result);
}

export function drawTetrisEditField(p: Ctx, g: TBoardGeo, colors: Int8Array) {
  const fp = new TFieldPainter(p, g.x0, g.y0, g.b);
  fp.background();
  // Highlight any full rows that would clear
  const full = new Set<number>();
  for (let y = 0; y < VIS + 2; y++) {
    let all = true;
    for (let x = 0; x < W; x++) if (!colors[x * H + y]) { all = false; break; }
    if (all) full.add(y);
  }
  fp.cells(colors, full, full.size ? 0.35 : 0);
}

export interface TQueueHit {
  kind: "hold" | "queue";
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Draws HOLD box + NEXT queue inside the queue panel, laying out horizontally or vertically to maximize size. */
export function drawTetrisQueuePanel(
  p: Ctx, w: number, h: number, holdPiece: number, canHold: boolean, queue: number[], editMode: boolean, holdEnabled: boolean,
): TQueueHit[] {
  p.clearRect(0, 0, w, h);
  const hits: TQueueHit[] = [];
  const slots = (holdEnabled ? 1 : 0) + queue.length;
  if (!slots) return hits;

  const across = w / h > 1.15;
  const pad = 4;
  const gap = 5;

  const drawBox = (box: { x: number; y: number; w: number; h: number }, label: string, piece: number, accent: boolean, alpha: number) => {
    p.fillStyle = linear(p, box.x, box.y, box.x, box.y + box.h, [[0, "#171e2b"], [1, "#101520"]]);
    p.strokeStyle = accent ? theme.ACCENT : "#334159";
    p.lineWidth = accent ? 1.8 : 1.2;
    roundRect(p, box, 7);
    p.fill();
    p.stroke();
    const lh = Math.min(14, box.h * 0.25);
    p.fillStyle = accent ? "#9fc2ff" : theme.INK2;
    p.font = font(Math.max(8, lh * 0.78), true);
    textIn(p, { x: box.x, y: box.y + 1, w: box.w, h: lh }, label, "center", "middle");
    if (piece >= 0) {
      const blk = Math.max(4, Math.min((box.w - 8) / 4.2, (box.h - lh - 6) / 2.3));
      piecePreview(p, box.x + box.w / 2, box.y + lh + (box.h - lh) / 2, blk, piece, alpha);
    } else if (editMode) {
      p.fillStyle = theme.MUTED;
      p.font = font(Math.max(9, box.h * 0.16), false);
      textIn(p, { x: box.x, y: box.y + lh, w: box.w, h: box.h - lh }, "tap", "center", "middle");
    }
  };

  if (across) {
    // Hold on left, Next pieces in a 2-row or 1-row grid to the right
    const holdW = holdEnabled ? Math.min(w * 0.28, h * 0.85) : 0;
    if (holdEnabled) {
      const box = { x: pad, y: pad, w: holdW - pad, h: h - 2 * pad };
      drawBox(box, "HOLD", holdPiece, editMode, canHold || editMode ? 1 : 0.4);
      hits.push({ kind: "hold", index: 0, ...box });
    }
    const nx = holdEnabled ? holdW + gap : pad;
    const nw = w - nx - pad;
    const cols = queue.length <= 3 ? queue.length : Math.ceil(queue.length / 2);
    const rows = queue.length <= 3 ? 1 : 2;
    const bw = (nw - gap * (cols - 1)) / Math.max(1, cols);
    const bh = (h - 2 * pad - gap * (rows - 1)) / rows;
    queue.forEach((pt, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const box = { x: nx + c * (bw + gap), y: pad + r * (bh + gap), w: bw, h: bh };
      drawBox(box, i === 0 ? (editMode ? "NOW" : "NEXT") : `${i + 1}`, pt, i === 0, i === 0 ? 1 : 0.88);
      hits.push({ kind: "queue", index: i, ...box });
    });
  } else {
    // Portrait / tall panel: Hold on top, Next stacked below (or 2 columns if many)
    const holdH = holdEnabled ? Math.min(h * 0.24, w * 0.55) : 0;
    if (holdEnabled) {
      const box = { x: pad, y: pad, w: w - 2 * pad, h: holdH - pad };
      drawBox(box, "HOLD", holdPiece, editMode, canHold || editMode ? 1 : 0.4);
      hits.push({ kind: "hold", index: 0, ...box });
    }
    const ny = holdEnabled ? holdH + gap : pad;
    const nh = h - ny - pad;
    const cols = nh / Math.max(1, queue.length) < 36 && w > 110 ? 2 : 1;
    const rows = Math.ceil(queue.length / cols);
    const bw = (w - 2 * pad - gap * (cols - 1)) / cols;
    const bh = (nh - gap * (rows - 1)) / Math.max(1, rows);
    queue.forEach((pt, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const box = { x: pad + c * (bw + gap), y: ny + r * (bh + gap), w: bw, h: bh };
      drawBox(box, i === 0 ? (editMode ? "NOW" : "NEXT") : `${i + 1}`, pt, i === 0, i === 0 ? 1 : 0.88);
      hits.push({ kind: "queue", index: i, ...box });
    });
  }
  return hits;
}

export function hitTestTQueue(hits: TQueueHit[], px: number, py: number): TQueueHit | null {
  for (const h of hits) {
    if (px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h) return h;
  }
  return null;
}
