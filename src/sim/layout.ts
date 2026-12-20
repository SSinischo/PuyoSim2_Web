/** Screen layout of the mobile sim: every panel's position, size, visibility and opacity as fractions of the
 * safe screen area, kept separately for portrait and landscape, and the editor that lets the user drag, resize,
 * hide and fade panels. */
import { storage } from "../util/storage";
import { isPcLayout } from "../util/device";
import type { Mode } from "./settings";

export type PanelId = "toolbar" | "board" | "queue" | "info" | "move" | "rotate" | "bot" | "palette" | "editbar";
export const PANEL_IDS: PanelId[] = ["board", "queue", "info", "move", "rotate", "bot", "palette", "editbar", "toolbar"];

export const PANEL_NAMES: Record<PanelId, string> = {
  toolbar: "Toolbar", board: "Board", queue: "Next pairs", info: "Info", move: "Move pad", rotate: "Rotate", bot: "Bot move",
  palette: "Edit colours", editbar: "Edit actions",
};

/** Modes a panel belongs to (others hide it); null = every mode. */
export const PANEL_MODES: Record<PanelId, Mode[] | null> = {
  toolbar: null, board: null, queue: null, info: null, move: ["live", "paused"], rotate: ["live", "paused"], bot: ["live", "paused"],
  palette: ["edit"], editbar: ["edit"],
};

export interface PanelGeom {
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  opacity: number;
  z: number;
}

export type Layout = Record<PanelId, PanelGeom>;
export type Orient = "port" | "land" | "pc";

const g = (x: number, y: number, w: number, h: number, z = 1, visible = true): PanelGeom => ({ x, y, w, h, visible, opacity: 1, z });

/** Defaults sized for phones (portrait/landscape) and a dedicated PC layout (no touch pads, maximized board & stats). */
export const DEFAULT_LAYOUTS: Record<Orient, Layout> = {
  port: {
    toolbar: g(0, 0, 1, 0.056, 5),
    board: g(0.005, 0.062, 0.575, 0.6, 1),
    queue: g(0.59, 0.062, 0.405, 0.15, 1),
    info: g(0.59, 0.222, 0.405, 0.44, 1),
    move: g(0.01, 0.675, 0.56, 0.315, 2),
    rotate: g(0.585, 0.675, 0.405, 0.215, 2),
    bot: g(0.585, 0.9, 0.405, 0.09, 2),
    palette: g(0.01, 0.675, 0.98, 0.12, 2),
    editbar: g(0.01, 0.805, 0.98, 0.185, 2),
  },
  land: {
    toolbar: g(0, 0, 1, 0.11, 5),
    info: g(0.005, 0.125, 0.33, 0.33, 1),
    move: g(0.005, 0.47, 0.33, 0.52, 2),
    board: g(0.345, 0.125, 0.31, 0.865, 1),
    queue: g(0.665, 0.125, 0.33, 0.31, 1),
    rotate: g(0.665, 0.47, 0.33, 0.38, 2),
    bot: g(0.665, 0.865, 0.33, 0.125, 2),
    palette: g(0.005, 0.47, 0.33, 0.24, 2),
    editbar: g(0.005, 0.72, 0.33, 0.27, 2),
  },
  pc: {
    toolbar: g(0, 0, 1, 0.062, 5),
    board: g(0.02, 0.075, 0.44, 0.905, 1),
    queue: g(0.47, 0.075, 0.11, 0.905, 1),
    info: g(0.59, 0.075, 0.39, 0.815, 1),
    bot: g(0.59, 0.902, 0.39, 0.078, 2),
    move: g(0.01, 0.675, 0.32, 0.31, 2, false),
    rotate: g(0.66, 0.675, 0.32, 0.21, 2, false),
    palette: g(0.59, 0.64, 0.39, 0.115, 2),
    editbar: g(0.59, 0.768, 0.39, 0.212, 2),
  },
};

const key = (o: Orient) => `sim:layout:${o}`;

export function loadLayout(o: Orient): Layout {
  const saved = storage.get<Partial<Layout>>(key(o), {});
  const out = {} as Layout;
  for (const id of PANEL_IDS) {
    const d = DEFAULT_LAYOUTS[o][id];
    const s = saved && (saved as any)[id];
    out[id] = s && typeof s.x === "number" ? { ...d, ...s } : { ...d };
  }
  return out;
}

export function saveLayout(o: Orient, l: Layout) {
  storage.set(key(o), l);
}

const MIN_W = 0.08, MIN_H = 0.04;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Positions panels and runs the layout editor. */
export class LayoutManager {
  orient: Orient;
  layout: Layout;
  editing = false;
  snap = true;
  private layer: HTMLDivElement;
  private bar: HTMLDivElement;
  private overlays = new Map<PanelId, HTMLDivElement>();
  private barTop: number | null = null; // px from the top of the window, null = default
  /** Which panels the editor shows: the play set (move pad, rotate) or the edit set (colours, edit actions). */
  editSet: "play" | "edit" = "play";
  onDone: (() => void) | null = null;
  /** Panels an option turns off (the Bot move button when that option is off). */
  hiddenByOption: (id: PanelId) => boolean = () => false;

  constructor(public stage: HTMLElement, public panels: Record<PanelId, HTMLElement>, public mode: () => Mode) {
    this.orient = this.currentOrient();
    this.layout = loadLayout(this.orient);
    this.layer = document.createElement("div");
    this.layer.className = "ly-layer";
    this.bar = document.createElement("div");
    this.bar.className = "ly-bar";
    stage.append(this.layer);
    stage.parentElement!.append(this.bar);
    for (const id of PANEL_IDS) this.overlays.set(id, this.makeOverlay(id));
  }

  currentOrient(): Orient {
    if (isPcLayout()) return "pc";
    return window.innerWidth > window.innerHeight ? "land" : "port";
  }

  /** Re-read the orientation (on resize) and position everything. */
  refresh() {
    const o = this.currentOrient();
    if (o !== this.orient) {
      this.orient = o;
      this.layout = loadLayout(o);
    }
    this.apply();
  }

  shown(id: PanelId): boolean {
    const modes = PANEL_MODES[id];
    return this.layout[id].visible && !this.hiddenByOption(id) && (modes === null || modes.includes(this.mode()));
  }

  /** Panel belongs to the set being edited. */
  private inSet(id: PanelId): boolean {
    const modes = PANEL_MODES[id];
    return modes === null || modes.includes(this.editSet === "edit" ? "edit" : "paused");
  }

  apply() {
    document.body.dataset.layout = this.orient;
    const pcEdit = this.orient === "pc" && (this.editing ? this.editSet === "edit" : this.mode() === "edit");
    const pcNoBot = this.orient === "pc" && !pcEdit && !this.shown("bot");
    for (const id of PANEL_IDS) {
      const el = this.panels[id];
      let gm = this.layout[id];
      if (id === "info" && !this.editing && this.orient === "pc") {
        if (pcEdit && this.layout.palette.visible && gm.y + gm.h > this.layout.palette.y - 0.01) {
          gm = { ...gm, h: Math.max(0.2, this.layout.palette.y - gm.y - 0.012) };
        } else if (pcNoBot && Math.abs(gm.h - DEFAULT_LAYOUTS.pc.info.h) < 0.01) {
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
      (ov.querySelector(".ly-op") as HTMLElement).textContent = `${Math.round(gm.opacity * 100)}%`;
    }
    this.renderBar();
  }

  start() {
    this.editSet = this.mode() === "edit" ? "edit" : "play";
    this.editing = true;
    this.stage.classList.add("ly-editing");
    this.bar.style.display = "";
    this.apply();
  }

  stop() {
    this.editing = false;
    this.stage.classList.remove("ly-editing");
    this.bar.style.display = "none";
    saveLayout(this.orient, this.layout);
    this.apply();
    this.onDone?.();
  }

  reset() {
    this.layout = JSON.parse(JSON.stringify(DEFAULT_LAYOUTS[this.orient]));
    saveLayout(this.orient, this.layout);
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
    title.innerHTML = `<span class="ly-grip">⋮⋮</span> Layout (${this.orient === "pc" ? "PC" : this.orient === "port" ? "portrait" : "landscape"}): drag a panel to move it,` +
      ` its corner to resize. Drag this bar to move it.`;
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
    const hidden = PANEL_IDS.filter((id) => !this.layout[id].visible && this.inSet(id) && !this.hiddenByOption(id));
    if (hidden.length) {
      const lab = document.createElement("div");
      lab.className = "ly-hidden";
      lab.textContent = "Hidden:";
      b.append(lab);
      for (const id of hidden) {
        btn(`+ ${PANEL_NAMES[id]}`, () => {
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

  private bringFront(id: PanelId) {
    const top = Math.max(...PANEL_IDS.map((k) => this.layout[k].z));
    if (this.layout[id].z < top) this.layout[id].z = top + 1;
    if (top > 50) {
      // keep z small: renumber in order
      const order = [...PANEL_IDS].sort((a, b) => this.layout[a].z - this.layout[b].z);
      order.forEach((k, i) => (this.layout[k].z = i + 1));
    }
  }

  private makeOverlay(id: PanelId): HTMLDivElement {
    const ov = document.createElement("div");
    ov.className = "ly-ov";
    ov.innerHTML = `<div class="ly-name">${PANEL_NAMES[id]}</div><div class="ly-tools"><button class="ly-op">100%</button>` +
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
    let drag: { mode: "move" | "size"; px: number; py: number; start: PanelGeom; id: number } | null = null;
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
      saveLayout(this.orient, this.layout);
    };
    ov.addEventListener("pointerup", up);
    ov.addEventListener("pointercancel", up);
    return ov;
  }

  /** Edges of the stage and of the other visible panels, for snapping. */
  private edges(id: PanelId): [number[], number[]] {
    const xs = [0, 1, 0.5], ys = [0, 1, 0.5];
    for (const k of PANEL_IDS) {
      const o = this.layout[k];
      if (k === id || !o.visible) continue;
      xs.push(o.x, o.x + o.w);
      ys.push(o.y, o.y + o.h);
    }
    return [xs, ys];
  }

  private snapMove(id: PanelId, x: number, y: number, w: number, h: number): [number, number] {
    const [xs, ys] = this.edges(id);
    const t = 0.012;
    const near = (v: number, list: number[]) => list.reduce((best, e) => (Math.abs(e - v) < Math.abs(best - v) ? e : best), Infinity);
    const nl = near(x, xs), nr = near(x + w, xs), nt = near(y, ys), nb = near(y + h, ys);
    if (Math.abs(nl - x) < t) x = nl;
    else if (Math.abs(nr - (x + w)) < t) x = nr - w;
    else x = Math.round(x * 200) / 200;
    if (Math.abs(nt - y) < t) y = nt;
    else if (Math.abs(nb - (y + h)) < t) y = nb - h;
    else y = Math.round(y * 200) / 200;
    return [clamp(x, 0, 1 - w), clamp(y, 0, 1 - h)];
  }

  private snapSize(id: PanelId, x: number, y: number, w: number, h: number): [number, number] {
    const [xs, ys] = this.edges(id);
    const t = 0.012;
    for (const e of xs) if (Math.abs(e - (x + w)) < t && e - x >= MIN_W) w = e - x;
    for (const e of ys) if (Math.abs(e - (y + h)) < t && e - y >= MIN_H) h = e - y;
    return [w, h];
  }
}

function place(el: HTMLElement, gm: PanelGeom) {
  el.style.left = `${gm.x * 100}%`;
  el.style.top = `${gm.y * 100}%`;
  el.style.width = `${gm.w * 100}%`;
  el.style.height = `${gm.h * 100}%`;
}

/** Arrange n square-ish cells in a box: set the grid's columns and rows to give the biggest cells. */
export function fitGrid(el: HTMLElement, n: number, aspect = 1) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || n <= 0) return;
  let best = 1, bestS = -1;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const s = Math.min(r.width / cols / aspect, r.height / rows);
    if (s > bestS + 0.5) {
      bestS = s;
      best = cols;
    }
  }
  el.style.gridTemplateColumns = `repeat(${best}, minmax(0, 1fr))`;
  el.style.gridTemplateRows = `repeat(${Math.ceil(n / best)}, minmax(0, 1fr))`;
}
