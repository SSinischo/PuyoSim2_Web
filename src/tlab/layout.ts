/** Screen layout of Tetris Lab: every panel's position, size, visibility and opacity as fractions of the
 * safe screen area, kept separately for portrait and landscape, with drag/resize/hide/fade editor. */
import { storage } from "../util/storage";
import { isPcLayout } from "../util/device";
import { fitGrid, pxPanel, touchRows } from "../sim/layout";
import { HOLD_BOTTOM, SCALE } from "../ui/tboard";
import { tboardGeo, tboardHeight, tboardWidth } from "./render";
import type { TLabMode } from "./settings";

export type TPanelId = "toolbar" | "board" | "queue" | "info" | "move" | "rotate" | "hold" | "bot" | "palette" | "editbar";
export const TPANEL_IDS: TPanelId[] = ["board", "queue", "info", "move", "rotate", "hold", "bot", "palette", "editbar", "toolbar"];

export const TPANEL_NAMES: Record<TPanelId, string> = {
  toolbar: "Toolbar", board: "Board", queue: "Hold & Next", info: "Info", move: "Move pad", rotate: "Rotate",
  hold: "Hold button", bot: "Bot move", palette: "Edit blocks", editbar: "Edit actions",
};

export const TPANEL_MODES: Record<TPanelId, TLabMode[] | null> = {
  toolbar: null, board: null, queue: null, info: null,
  move: ["live", "paused", "opener"], rotate: ["live", "paused", "opener"],
  hold: ["live", "paused", "opener"], bot: ["live", "paused", "opener"],
  palette: ["edit"], editbar: ["edit"],
};

export interface TPanelGeom {
  x: number; y: number; w: number; h: number; visible: boolean; opacity: number; z: number;
}
export type TLayout = Record<TPanelId, TPanelGeom>;
export type Orient = "port" | "land" | "pc";

const g = (x: number, y: number, w: number, h: number, z = 1, visible = true): TPanelGeom => ({ x, y, w, h, visible, opacity: 1, z });

/** PC view: no touch pads, the board as large as it goes, statistics beside it. */
const PC_LAYOUT: TLayout = {
  toolbar: g(0, 0, 1, 0.062, 5),
  board: g(0.02, 0.075, 0.555, 0.905, 1), // with Hold and Next beside the field
  queue: g(0.45, 0.075, 0.125, 0.905, 1, false),
  info: g(0.588, 0.075, 0.392, 0.815, 1),
  bot: g(0.588, 0.902, 0.392, 0.078, 2),
  move: g(0.01, 0.675, 0.32, 0.31, 2, false),
  rotate: g(0.66, 0.675, 0.32, 0.165, 2, false),
  hold: g(0.66, 0.85, 0.15, 0.14, 2, false),
  palette: g(0.588, 0.64, 0.392, 0.115, 2),
  editbar: g(0.588, 0.768, 0.392, 0.212, 2),
};

/** The default layout for a stage of W x H px. On phones and tablets it is worked out from the screen: HOLD and NEXT stand
 * beside the field as on the VS page (the queue panel is off; a layout that shows it gets them in that panel instead), and
 * the info panel uses the column under HOLD, or the one left of it in landscape. */
export function defaultTLayout(o: Orient, W: number, H: number): TLayout {
  if (o === "pc") return JSON.parse(JSON.stringify(PC_LAYOUT));
  const p = pxPanel(W, H), GAP = 5;
  if (o === "port") {
    const bw = W - 4;
    const { bar, boardY, board, pads } = touchRows("port", H, tboardHeight(bw));
    const f = tboardGeo(bw, board, true);
    const iy = boardY + f.y0 + (HOLD_BOTTOM * f.b) / SCALE + 8, py = H - GAP - pads;
    const mw = Math.min(W * 0.55, 360), rw = Math.min(W * 0.415, 300), rx = W - 4 - rw, low = pads * 0.55;
    return {
      toolbar: p(0, 0, W, bar, 5),
      board: p(2, boardY, bw, board),
      queue: p(W * 0.765, boardY, W * 0.23, board, 1, false),
      info: p(4, iy, 2 + f.x0 - 14, boardY + f.y0 + 20 * f.b + 5 - iy),
      move: p(4, py, mw, pads, 2),
      rotate: p(rx, py, rw, pads * 0.52, 2),
      hold: p(rx, py + low, rw * 0.49, pads - low, 2),
      bot: p(rx + rw * 0.51, py + low, rw * 0.49, pads - low, 2),
      palette: p(4, py, W - 8, pads * 0.38, 2),
      editbar: p(4, py + pads * 0.41, W - 8, pads * 0.59, 2),
    };
  }
  const { bar, boardY, board, pads } = touchRows("land", H);
  const bw = Math.min(tboardWidth(board), W * 0.52), side = (W - bw) / 2 - 2 * GAP, pw = Math.min(side, 320);
  const py = H - GAP - pads, stack = Math.min(board, 360), sy = H - GAP - stack;
  return {
    toolbar: p(0, 0, W, bar, 5),
    info: p(GAP, boardY, side, board - pads - GAP),
    move: p(GAP, py, pw, pads, 2),
    board: p((W - bw) / 2, boardY, bw, board),
    queue: p(W * 0.635, boardY, W * 0.11, board, 1, false),
    rotate: p(W - GAP - pw, sy, pw, stack * 0.5, 2),
    hold: p(W - GAP - pw, sy + stack * 0.52, pw, stack * 0.23, 2),
    bot: p(W - GAP - pw, sy + stack * 0.77, pw, stack * 0.23, 2),
    palette: p(GAP, py, side, pads * 0.46, 2),
    editbar: p(GAP, py + pads * 0.49, side, pads * 0.51, 2),
  };
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

const key = (o: Orient) => `tlab:layout:${o}`;

/** The user's own layout if there is one, else the default for a stage of W x H px. */
export function loadTLayout(o: Orient, W: number, H: number): TLayout {
  const saved = storage.get<Partial<TLayout>>(key(o), {});
  const out = {} as TLayout, def = defaultTLayout(o, W, H);
  for (const id of TPANEL_IDS) {
    const d = def[id];
    const s = saved && (saved as any)[id];
    out[id] = s && typeof s.x === "number" ? { ...d, ...s } : { ...d };
  }
  return out;
}

export function saveTLayout(o: Orient, l: TLayout) {
  storage.set(key(o), l);
}

const MIN_W = 0.08, MIN_H = 0.04;

function place(el: HTMLElement, gm: TPanelGeom) {
  el.style.left = `${gm.x * 100}%`;
  el.style.top = `${gm.y * 100}%`;
  el.style.width = `${gm.w * 100}%`;
  el.style.height = `${gm.h * 100}%`;
}

export class TLayoutManager {
  orient: Orient;
  layout: TLayout;
  editing = false;
  snap = true;
  private layer: HTMLDivElement;
  private bar: HTMLDivElement;
  private overlays = new Map<TPanelId, HTMLDivElement>();
  private unedited = ""; // the layout as it was when the editor opened
  private barTop: number | null = null;
  editSet: "play" | "edit" = "play";
  onDone: (() => void) | null = null;
  hiddenByOption: (id: TPanelId) => boolean = () => false;

  constructor(public stage: HTMLElement, public panels: Record<TPanelId, HTMLElement>, public mode: () => TLabMode) {
    this.orient = this.currentOrient();
    this.layout = this.load();
    this.layer = document.createElement("div");
    this.layer.className = "ly-layer";
    this.bar = document.createElement("div");
    this.bar.className = "ly-bar";
    stage.append(this.layer);
    stage.parentElement!.append(this.bar);
    for (const id of TPANEL_IDS) this.overlays.set(id, this.makeOverlay(id));
  }

  currentOrient(): Orient {
    if (isPcLayout()) return "pc";
    return window.innerWidth > window.innerHeight ? "land" : "port";
  }

  refresh() {
    const o = this.currentOrient();
    if (o !== this.orient || !this.editing) {
      this.orient = o;
      this.layout = this.load();
      this.unedited = JSON.stringify(this.layout);
    }
    this.apply();
  }

  private load(): TLayout {
    const r = this.stage.getBoundingClientRect();
    return loadTLayout(this.orient, r.width || window.innerWidth, r.height || window.innerHeight);
  }

  shown(id: TPanelId): boolean {
    const modes = TPANEL_MODES[id];
    return this.layout[id].visible && !this.hiddenByOption(id) && (modes === null || modes.includes(this.mode()));
  }

  /** HOLD and NEXT are drawn on the board's canvas, beside the field, as on the VS page: always in PC view, elsewhere unless
   * the layout has their own panel. */
  get sideQueue(): boolean {
    return this.orient === "pc" || !this.layout.queue.visible;
  }

  private inSet(id: TPanelId): boolean {
    const modes = TPANEL_MODES[id];
    return modes === null || modes.includes(this.editSet === "edit" ? "edit" : "paused");
  }

  apply() {
    document.body.dataset.layout = this.orient;
    const pcEdit = this.orient === "pc" && (this.editing ? this.editSet === "edit" : this.mode() === "edit");
    const pcNoBot = this.orient === "pc" && !pcEdit && !this.shown("bot");
    for (const id of TPANEL_IDS) {
      const el = this.panels[id];
      let gm = this.layout[id];
      if (id === "info" && !this.editing && this.orient === "pc") {
        if (pcEdit && this.layout.palette.visible && gm.y + gm.h > this.layout.palette.y - 0.01) {
          gm = { ...gm, h: Math.max(0.2, this.layout.palette.y - gm.y - 0.012) };
        } else if (pcNoBot && Math.abs(gm.h - PC_LAYOUT.info.h) < 0.01) {
          gm = { ...gm, h: 0.905 };
        }
      }
      place(el, gm);
      el.style.zIndex = String(gm.z);
      el.style.opacity = String(gm.opacity);
      const editShown = gm.visible && this.inSet(id) && !this.hiddenByOption(id);
      el.style.display = (this.editing ? editShown : this.shown(id)) ? "" : "none";
      const ov = this.overlays.get(id)!;
      place(ov, gm);
      ov.style.zIndex = String(100 + gm.z);
      ov.style.display = this.editing && editShown ? "" : "none";
      if (id === "board") (ov.querySelector(".ly-name") as HTMLElement).textContent = this.sideQueue ? "Board, hold & next" : TPANEL_NAMES.board;
      (ov.querySelector(".ly-op") as HTMLElement).textContent = `${Math.round(gm.opacity * 100)}%`;
    }
    this.renderBar();
  }

  start() {
    this.editSet = this.mode() === "edit" ? "edit" : "play";
    this.editing = true;
    this.unedited = JSON.stringify(this.layout);
    this.stage.classList.add("ly-editing");
    this.bar.style.display = "";
    this.apply();
  }

  stop() {
    this.editing = false;
    this.stage.classList.remove("ly-editing");
    this.bar.style.display = "none";
    // an untouched default stays a default, so it keeps following the screen's size
    if (JSON.stringify(this.layout) !== this.unedited) saveTLayout(this.orient, this.layout);
    this.apply();
    this.onDone?.();
  }

  reset() {
    storage.remove(key(this.orient));
    this.layout = this.load();
    this.unedited = JSON.stringify(this.layout);
    this.apply();
  }

  private renderBar() {
    const b = this.bar;
    if (!this.editing) {
      b.style.display = "none";
      return;
    }
    b.style.top = this.barTop === null ? "" : `${this.barTop}px`;
    b.innerHTML = "";
    const btn = (label: string, f: () => void, cls = "") => {
      const e = document.createElement("button");
      e.textContent = label;
      if (cls) e.className = cls;
      e.addEventListener("click", f);
      b.append(e);
      return e;
    };
    const title = document.createElement("div");
    title.className = "ly-title";
    title.innerHTML = `<span class="ly-grip">⋮⋮</span> Layout (${this.orient === "pc" ? "PC" : this.orient === "port" ? "portrait" : "landscape"}): drag panels to move, corner to resize.`;
    b.append(title);
    this.barDrag(title);
    btn("Done", () => this.stop(), "primary");
    btn(this.editSet === "play" ? "Showing: Play panels" : "Showing: Edit panels", () => {
      this.editSet = this.editSet === "play" ? "edit" : "play";
      this.apply();
    });
    btn(this.snap ? "Snap: on" : "Snap: off", () => {
      this.snap = !this.snap;
      this.renderBar();
    });
    btn("Reset", () => {
      if (confirm("Reset this orientation's layout to the default?")) this.reset();
    });
    const hidden = TPANEL_IDS.filter((id) => !this.layout[id].visible && this.inSet(id) && !this.hiddenByOption(id));
    if (hidden.length) {
      const lab = document.createElement("div");
      lab.className = "ly-hidden";
      lab.textContent = "Hidden:";
      b.append(lab);
      for (const id of hidden) {
        btn(`+ ${TPANEL_NAMES[id]}`, () => {
          this.layout[id].visible = true;
          this.bringFront(id);
          this.apply();
        }, "chip");
      }
    }
  }

  private barDrag(handle: HTMLElement) {
    let start: { y: number; top: number; id: number } | null = null;
    handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      start = { y: e.clientY, top: this.bar.getBoundingClientRect().top, id: e.pointerId };
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener("pointermove", (e) => {
      if (!start || e.pointerId !== start.id) return;
      const h = this.bar.getBoundingClientRect().height;
      this.barTop = clamp(start.top + e.clientY - start.y, 0, window.innerHeight - h);
      this.bar.style.top = `${this.barTop}px`;
    });
    const up = () => (start = null);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  }

  private bringFront(id: TPanelId) {
    const top = Math.max(...TPANEL_IDS.map((k) => this.layout[k].z));
    if (this.layout[id].z < top) this.layout[id].z = top + 1;
    if (top > 50) {
      const order = [...TPANEL_IDS].sort((a, b) => this.layout[a].z - this.layout[b].z);
      order.forEach((k, i) => (this.layout[k].z = i + 1));
    }
  }

  private makeOverlay(id: TPanelId): HTMLDivElement {
    const ov = document.createElement("div");
    ov.className = "ly-ov";
    ov.innerHTML = `<div class="ly-name">${TPANEL_NAMES[id]}</div><div class="ly-tools"><button class="ly-op">100%</button>` +
      `<button class="ly-hide">Hide</button></div><div class="ly-handle"></div>`;
    this.layer.append(ov);
    const op = ov.querySelector(".ly-op") as HTMLButtonElement;
    const hide = ov.querySelector(".ly-hide") as HTMLButtonElement;
    const handle = ov.querySelector(".ly-handle") as HTMLDivElement;
    for (const b of [op, hide]) b.addEventListener("pointerdown", (e) => e.stopPropagation());
    op.addEventListener("click", () => {
      const steps = [1, 0.8, 0.6, 0.4, 0.25];
      const cur = this.layout[id].opacity;
      const i = steps.findIndex((s) => Math.abs(s - cur) < 0.01);
      this.layout[id].opacity = steps[(i + 1) % steps.length];
      this.apply();
    });
    hide.addEventListener("click", () => {
      this.layout[id].visible = false;
      this.apply();
    });
    let drag: { mode: "move" | "size"; px: number; py: number; start: TPanelGeom; id: number } | null = null;
    const down = (e: PointerEvent, mode: "move" | "size") => {
      e.preventDefault();
      e.stopPropagation();
      this.bringFront(id);
      drag = { mode, px: e.clientX, py: e.clientY, start: { ...this.layout[id] }, id: e.pointerId };
      ov.setPointerCapture(e.pointerId);
      ov.classList.add("active");
      this.apply();
    };
    ov.addEventListener("pointerdown", (e) => down(e, "move"));
    handle.addEventListener("pointerdown", (e) => down(e, "size"));
    ov.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const r = this.stage.getBoundingClientRect();
      const dx = (e.clientX - drag.px) / r.width, dy = (e.clientY - drag.py) / r.height;
      const gm = this.layout[id], s = drag.start;
      if (drag.mode === "move") {
        let x = clamp(s.x + dx, 0, 1 - s.w), y = clamp(s.y + dy, 0, 1 - s.h);
        if (this.snap) [x, y] = this.snapMove(id, x, y, s.w, s.h);
        gm.x = x;
        gm.y = y;
      } else {
        let w = clamp(s.w + dx, MIN_W, 1 - s.x), h = clamp(s.h + dy, MIN_H, 1 - s.y);
        if (this.snap) [w, h] = this.snapSize(id, s.x, s.y, w, h);
        gm.w = w;
        gm.h = h;
      }
      this.apply();
    });
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      ov.classList.remove("active");
    };
    ov.addEventListener("pointerup", up);
    ov.addEventListener("pointercancel", up);
    return ov;
  }

  private snapEdges(skip: TPanelId): [number[], number[]] {
    const xs = [0, 0.5, 1], ys = [0, 0.5, 1];
    for (const k of TPANEL_IDS) {
      if (k === skip || !this.layout[k].visible || this.hiddenByOption(k)) continue;
      const gm = this.layout[k];
      xs.push(gm.x, gm.x + gm.w);
      ys.push(gm.y, gm.y + gm.h);
    }
    return [xs, ys];
  }

  private snapMove(id: TPanelId, x: number, y: number, w: number, h: number): [number, number] {
    const [xs, ys] = this.snapEdges(id);
    const tol = 0.015;
    for (const e of xs) {
      if (Math.abs(x - e) < tol) { x = e; break; }
      if (Math.abs(x + w - e) < tol) { x = e - w; break; }
    }
    for (const e of ys) {
      if (Math.abs(y - e) < tol) { y = e; break; }
      if (Math.abs(y + h - e) < tol) { y = e - h; break; }
    }
    return [clamp(x, 0, 1 - w), clamp(y, 0, 1 - h)];
  }

  private snapSize(id: TPanelId, x: number, y: number, w: number, h: number): [number, number] {
    const [xs, ys] = this.snapEdges(id);
    const tol = 0.015;
    for (const e of xs) if (Math.abs(x + w - e) < tol) { w = e - x; break; }
    for (const e of ys) if (Math.abs(y + h - e) < tol) { h = e - y; break; }
    return [clamp(w, MIN_W, 1 - x), clamp(h, MIN_H, 1 - y)];
  }
}

export { fitGrid };
