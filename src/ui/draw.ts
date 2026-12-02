/** Canvas helpers that mirror the Qt painting the desktop app uses: colours (lighter/darker like QColor),
 * fonts, aligned text and outlined arcade text. */
export type RGB = [number, number, number];

export const theme = {
  BG: "#0f131b", PANEL: "#171c26", FIELD: "#0a0e16", GRID: "#1c2433", LINE: "#2c3649", INK: "#ecf0f7",
  INK2: "#94a3bc", MUTED: "#5d6b82", ACCENT: "#4f8ff7", GOOD: "#3fd18b", WARN: "#f5bc47", BAD: "#f05a5e",
};

export const BLOB: Record<number, string> = {
  1: "#f04854", 2: "#34c769", 3: "#3b8df5", 4: "#f5c531", 5: "#a55eea", 6: "#9cb0c9",
};

export const TETRO: Record<number, string> = {
  1: "#38cbe8", 2: "#f5cb42", 3: "#a962eb", 4: "#4fd466", 5: "#f05458", 6: "#4078f2", 7: "#f28d35", 8: "#9aa6b8",
  9: "#677790",
};

export const INTENT_COLOR: Record<string, string> = {
  build: theme.ACCENT, fire: theme.WARN, counter: theme.GOOD, kill: theme.BAD, survive: theme.BAD, harass: theme.WARN,
  fallback: theme.MUTED,
};

export function hexRgb(c: string): RGB {
  const h = c.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgba(c: string | RGB, a = 1): string {
  const [r, g, b] = typeof c === "string" ? hexRgb(c) : c;
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

function toHsv([r, g, b]: RGB): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, mx ? d / mx : 0, mx];
}

function fromHsv(h: number, s: number, v: number): RGB {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

/** QColor.lighter(factor) */
export function lighter(c: string | RGB, factor = 150): RGB {
  let [h, s, v] = toHsv(typeof c === "string" ? hexRgb(c) : c);
  v = (v * factor) / 100;
  if (v > 1) {
    s = Math.max(0, s - (v - 1));
    v = 1;
  }
  return fromHsv(h, s, v);
}

/** QColor.darker(factor) */
export function darker(c: string | RGB, factor = 200): RGB {
  const [h, s, v] = toHsv(typeof c === "string" ? hexRgb(c) : c);
  return fromHsv(h, s, (v * 100) / factor);
}

export function mix(c1: string | RGB, c2: string | RGB, k: number): RGB {
  const a = typeof c1 === "string" ? hexRgb(c1) : c1;
  const b = typeof c2 === "string" ? hexRgb(c2) : c2;
  k = Math.max(0, Math.min(1, k));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

export const FONT_FAMILY = `"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`;
export function font(px: number, bold = false): string {
  return `${bold ? "700" : "400"} ${Math.max(8, Math.round(px))}px ${FONT_FAMILY}`;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function roundRect(ctx: CanvasRenderingContext2D, r: Rect, rad: number) {
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, Math.max(0, Math.min(rad, r.w / 2, r.h / 2)));
}

export function ellipse(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number) {
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(0, rx), Math.max(0, ry), 0, 0, Math.PI * 2);
}

export function radial(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, stops: [number, string][]) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, Math.max(0.01, r));
  for (const [k, c] of stops) g.addColorStop(k, c);
  return g;
}

export function linear(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, stops: [number, string][]) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [k, c] of stops) g.addColorStop(k, c);
  return g;
}

/** Text in a rectangle, aligned like Qt (h: left/center/right, v: top/middle/bottom), optionally wrapped. */
export function textIn(ctx: CanvasRenderingContext2D, r: Rect, text: string, h: "left" | "center" | "right" = "left",
  v: "top" | "middle" | "bottom" = "middle", wrap = false) {
  const lines = wrap ? wrapLines(ctx, text, r.w) : [text];
  const m = ctx.measureText("Mg");
  const lh = (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) * 1.25 || 14;
  const total = lh * lines.length;
  let y = v === "top" ? r.y : v === "bottom" ? r.y + r.h - total : r.y + (r.h - total) / 2;
  ctx.textAlign = h;
  ctx.textBaseline = "middle";
  const x = h === "left" ? r.x : h === "right" ? r.x + r.w : r.x + r.w / 2;
  for (const ln of lines) {
    ctx.fillText(ln, x, y + lh / 2);
    y += lh;
  }
}

export function wrapLines(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    const words = para.split(" ");
    let cur = "";
    for (const w of words) {
      const t = cur ? cur + " " + w : w;
      if (ctx.measureText(t).width > width && cur) {
        out.push(cur);
        cur = w;
      } else cur = t;
    }
    out.push(cur);
  }
  return out;
}

/** Centred, outlined, gradient-filled arcade text with scale and rotation (draw_styled_text). */
export function styledText(ctx: CanvasRenderingContext2D, cx: number, cy: number, text: string, f: string, fill: string | RGB,
  opts: { outline?: string | RGB; outlineW?: number; alpha?: number; scale?: number; angle?: number; maxWidth?: number;
    top?: string | RGB; shadow?: number } = {}) {
  const alpha = opts.alpha ?? 1;
  if (!text || alpha <= 0) return;
  ctx.save();
  ctx.font = f;
  const w = ctx.measureText(text).width;
  const fit = opts.maxWidth && w > opts.maxWidth ? opts.maxWidth / w : 1;
  ctx.translate(cx, cy);
  if (opts.angle) ctx.rotate((opts.angle * Math.PI) / 180);
  const s = (opts.scale ?? 1) * fit;
  ctx.scale(s, s);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const m = ctx.measureText(text);
  const hgt = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  if (opts.shadow) {
    ctx.fillStyle = rgba("#000000", alpha * 0.58);
    ctx.fillText(text, opts.shadow / Math.max(0.25, s), opts.shadow / Math.max(0.25, s));
  }
  if ((opts.outlineW ?? 3) > 0) {
    ctx.lineJoin = "round";
    ctx.lineWidth = (opts.outlineW ?? 3) / Math.max(0.5, fit);
    ctx.strokeStyle = rgba(opts.outline ?? "#070a10", alpha);
    ctx.strokeText(text, 0, 0);
  }
  if (opts.top) ctx.fillStyle = linear(ctx, 0, -hgt / 2, 0, hgt / 2, [[0, rgba(opts.top, alpha)], [1, rgba(fill, alpha)]]);
  else ctx.fillStyle = rgba(fill, alpha);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}
