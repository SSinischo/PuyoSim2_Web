/** The Replays page: every recorded game, stepped through move by move with the AI's analysis (port of
 * ui/replays.py). Replays live in this browser; .json.gz files from the desktop app can be imported and any
 * replay exported in that format. */
import { records } from "../util/storage";
import { boardFromString, newBoard } from "../puyo/core";
import { tboardFromHex, newTBoard } from "../tetris/core";
import { MOVE_X, MOVE_ROT, moveIndex } from "../puyo/rules";
import { gzipJson, readReplayFile } from "../replay";
import { theme, INTENT_COLOR, type Rect } from "./draw";
import { drawStaticField, drawNameHeader, drawNextQueue, planCells, NEXT_PAIR_RIGHT } from "./board";
import { drawStaticTField, drawTetrisHold, drawTetrisNext, HOLD_LEFT, NEXT_RIGHT } from "./tboard";
import { cdx, cdy, PIECE_NAMES } from "../tetris/rules";
import { h, section, AutoCanvas, escapeHtml } from "./dom";

interface Entry {
  key: string;
  data: any;
}

function gameOf(d: any, i: number): string {
  const k = d.kinds || [];
  return k[i] || (d.players?.[i]?.game) || "puyo";
}

export interface ReplayGeo {
  cell: number;
  /** Top of the hidden row; the visible field starts one cell below. */
  top: number;
  /** Left edge of each field, 6 cells wide. */
  xs: number[];
}

/** Where the fields stand in a w x hh view for players of these kinds ("tetris" or "puyo"). As on the VS page, a Tetris
 * player's HOLD is left of its field and NEXT right of it, and a Puyo player's NEXT is on the side facing the other
 * player. Only the player who moves has them drawn, so the fields may stand as close as one of them needs: they move
 * together before they get smaller. */
export function replayGeo(w: number, hh: number, kinds: string[]): ReplayGeo {
  const outer = (kind: string) => (kind === "tetris" ? 2.45 : 0.4);
  const two = kinds.length >= 2;
  const left = outer(kinds[0]);
  const right = two ? outer(kinds[1]) : kinds[0] === "tetris" ? 2.45 : 1.95;
  const fields = left + right + (two ? 12 : 6);
  const minBay = !two ? 0 : kinds.includes("tetris") ? 2.8 : 2.3;
  const cell = Math.max(8, Math.min(w / (fields + minBay), hh / 15.5));
  const bay = two ? Math.max(minBay, Math.min(4.6, w / cell - fields)) : 0;
  const x0 = (w - (fields + bay) * cell) / 2 + left * cell;
  return { cell, top: (hh - 14.5 * cell) / 2 + 1.2 * cell, xs: two ? [x0, x0 + (6 + bay) * cell] : [x0] };
}

/** The mover's queue, and hold in Tetris, beside field i. Returns the area of each piece or pair. */
export function drawReplaySides(p: CanvasRenderingContext2D, g: ReplayGeo, i: number, mv: any): Rect[] {
  const c = g.cell, x0 = g.xs[i], right = x0 + 6 * c;
  const queue = mv.q || [];
  if (mv.k === "t") {
    const held = mv.m[0] ? mv.pc : mv.h;
    return [drawTetrisHold(p, x0 - HOLD_LEFT * c, g.top, c, held ?? -1, true),
      ...drawTetrisNext(p, right + NEXT_RIGHT * c, g.top, c, queue.slice(0, 5), false, c < 24)];
  }
  // the first pair is the one being placed
  const nx = i === 0 ? right + NEXT_PAIR_RIGHT * c : x0 - (1 + NEXT_PAIR_RIGHT) * c;
  return drawNextQueue(p, nx, g.top, c, queue.slice(1, 3), i === 0 ? 1 : -1).map((s) => ({ x: s.x, y: s.y, w: s.c, h: 2 * s.c }));
}

export class ReplaysPage {
  el: HTMLDivElement;
  items = h("div", { class: "items" });
  info = h("div", { class: "muted" });
  note = h("div", { style: { minHeight: "3em", lineHeight: "1.45" } });
  view = h("div", { class: "replayview" });
  canvas: AutoCanvas;
  slider = h("input", { type: "range", min: "0", max: "0", value: "0", style: { flex: "1" } }) as HTMLInputElement;
  pos = h("span", { class: "muted", style: { minWidth: "90px", textAlign: "right" } });
  entries: Entry[] = [];
  cur: Entry | null = null;
  k = 0;

  constructor() {
    this.canvas = new AutoCanvas(this.view);
    const fileIn = h("input", { type: "file", accept: ".gz,.json,application/gzip,application/json", multiple: true, style: { display: "none" } }) as HTMLInputElement;
    fileIn.onchange = async () => {
      for (const f of Array.from(fileIn.files || [])) {
        try {
          const data = await readReplayFile(f);
          if (!data || !Array.isArray(data.moves)) throw new Error("not a replay");
          await records.put(f.name.replace(/\.json(\.gz)?$/, ""), data);
        } catch (e) {
          alert(`Could not import ${f.name}: ${e}`);
        }
      }
      fileIn.value = "";
      this.reload();
    };
    const bImport = h("button", { onclick: () => fileIn.click(), tip: "Import replays (.json.gz) saved by the desktop app or exported here" }, "Import…");
    const bRefresh = h("button", { onclick: () => this.reload() }, "Refresh");
    const left = h("div", { class: "list" }, h("div", { class: "muted" }, "Every game is recorded in this browser (Settings > General)."),
      this.items, h("div", { class: "row" }, bImport, bRefresh, fileIn));
    const bPrev = h("button", { onclick: () => this.show(this.k - 1) }, "‹  Previous");
    const bNext = h("button", { onclick: () => this.show(this.k + 1) }, "Next  ›");
    const bExport = h("button", { onclick: () => this.exportCur(), tip: "Download as .json.gz (the desktop app's format)" }, "Export");
    const bDel = h("button", { onclick: () => this.deleteCur() }, "Delete");
    this.slider.oninput = () => this.show(Number(this.slider.value));
    const sec = section("Replay");
    sec.append(this.info, h("div", { class: "row", style: { marginTop: "8px" } }, bPrev, this.slider, bNext, this.pos, bExport, bDel));
    const an = section("Move");
    an.append(this.note);
    const right = h("div", { class: "detail" }, sec, this.view, an);
    this.el = h("div", { class: "listpage" }, left, right);
    this.el.tabIndex = 0;
    this.el.addEventListener("keydown", (e) => {
      if ((e.target as HTMLElement).tagName === "INPUT" && (e.target as HTMLInputElement).type !== "range") return;
      if (e.key === "ArrowLeft") this.show(this.k - 1);
      else if (e.key === "ArrowRight") this.show(this.k + 1);
      else return;
      e.preventDefault();
    });
    new ResizeObserver(() => this.paint()).observe(this.view);
  }

  async reload() {
    const keys = (await records.keys()).sort().reverse();
    this.entries = [];
    for (const key of keys) {
      const data = await records.get(key);
      if (data && Array.isArray(data.moves)) this.entries.push({ key, data });
    }
    this.items.innerHTML = "";
    for (const e of this.entries) {
      const d = e.data;
      const names = (d.players || []).map((p: any) => p.name).join(" vs ");
      const res = d.winner === null || d.winner === undefined ? "unfinished" : d.winner === -1 ? (d.players?.length === 1 ? "solo" : "draw")
        : `${d.players?.[d.winner]?.name || "?"} won`;
      const it = h("div", { class: "item" }, h("div", {}, names || e.key), h("div", { class: "sub" }, `${d.time || e.key} · ${res} · ${d.moves.length} moves`));
      it.onclick = () => this.select(e);
      it.dataset.key = e.key;
      this.items.append(it);
    }
    if (!this.entries.length) {
      this.cur = null;
      this.info.textContent = "No replays yet: play a game, or import .json.gz replays from the desktop app.";
      this.note.textContent = "";
      this.paint();
      return;
    }
    const keep = this.cur && this.entries.find((e) => e.key === this.cur!.key);
    this.select(keep || this.entries[0]);
  }

  select(e: Entry) {
    this.cur = e;
    Array.from(this.items.children).forEach((c) => c.classList.toggle("sel", (c as HTMLElement).dataset.key === e.key));
    const d = e.data;
    const stats = (d.players || []).map((p: any, i: number) =>
      `${escapeHtml(p.name)} (${gameOf(d, i)}): score ${(d.scores?.[i] ?? 0).toLocaleString("en-US")}, best ${gameOf(d, i) === "tetris" ? "combo" : "chain"} ${d.max_chain?.[i] ?? 0}`).join("<br>");
    this.info.innerHTML = `${escapeHtml(d.time || e.key)} · seed ${d.seed} · ${Math.floor((d.frames || 0) / 60)} s<br>${stats}`;
    this.slider.max = String(Math.max(0, d.moves.length - 1));
    this.show(0);
  }

  show(k: number) {
    if (!this.cur) return;
    const n = this.cur.data.moves.length;
    this.k = Math.max(0, Math.min(n - 1, k));
    this.slider.value = String(this.k);
    this.pos.textContent = `${this.k + 1} / ${n}`;
    const mv = this.cur.data.moves[this.k];
    const who = this.cur.data.players?.[mv.p]?.name || `P${mv.p + 1}`;
    const col = INTENT_COLOR[mv.i] || theme.INK2;
    let what: string;
    if (mv.k === "t") {
      const [hold, x, , rot, spin] = mv.m;
      const piece = hold ? (mv.h >= 0 ? mv.h : mv.q[0]) : mv.pc;
      what = `${hold ? "hold, " : ""}${PIECE_NAMES[piece] || "?"} ${["spawn", "right", "flipped", "left"][rot]} at column ${x + 1}${spin ? (spin === 2 ? " (T-spin)" : " (mini T-spin)") : ""}`;
    } else what = `column ${mv.x + 1}, rotation ${["up", "right", "down", "left"][mv.r]}`;
    this.note.innerHTML = `<b>${escapeHtml(who)}</b> at ${Math.floor(mv.f / 60)} s, move ${mv.mn + 1}: ${what}` +
      (mv.n ? `<br><span style="color:${col}">${escapeHtml(mv.n)}</span>` : "");
    this.paint();
  }

  paint() {
    const ac = this.canvas;
    if (!ac.begin()) return;
    const p = ac.ctx, w = ac.w, hh = ac.h;
    p.fillStyle = theme.BG;
    p.fillRect(0, 0, w, hh);
    if (!this.cur) return;
    const d = this.cur.data;
    const mv = d.moves[this.k];
    const n = Math.max(1, (d.players || []).length);
    const geo = replayGeo(w, hh, Array.from({ length: n }, (_, i) => gameOf(d, i)));
    const { cell, top, xs } = geo;
    const fieldW = 6 * cell;
    for (let i = 0; i < n; i++) {
      const x0 = xs[i];
      const game = gameOf(d, i);
      const mine = i === mv.p;
      const name = d.players?.[i]?.name || `P${i + 1}`;
      drawNameHeader(p, x0, top - 1.2 * cell, fieldW, cell, name, mine);
      if (game === "tetris") {
        let rows = newTBoard();
        let ghost = null;
        if (mine && mv.k === "t") {
          rows = tboardFromHex(mv.b);
          const [hold, x, y, rot] = mv.m;
          const piece = hold ? (mv.h >= 0 ? mv.h : mv.q[0]) : mv.pc;
          ghost = [[0, 1, 2, 3].map((k) => [x + cdx(piece, rot, k), y + cdy(piece, rot, k), piece + 1] as [number, number, number])];
        } else if (!mine && mv.k !== "t" && mv.ot) rows = tboardFromHex(mv.ot);
        else if (!mine && mv.k === "t" && mv.ok === "tetris" && mv.ob) rows = tboardFromHex(mv.ob);
        else rows = this.lastBoard(i, "t") as Uint16Array || rows;
        drawStaticTField(p, x0, top, cell, rows, ghost);
      } else {
        let board = newBoard();
        let ghost = null;
        if (mine && mv.k !== "t") {
          board = boardFromString(mv.b);
          const m = moveIndex(mv.x, mv.r);
          if (m >= 0 && mv.q?.length) ghost = planCells(board, [mv.q[0]], [m]);
        } else if (!mine && mv.k !== "t") board = boardFromString(mv.o);
        else if (!mine && mv.k === "t" && mv.ok === "puyo" && mv.ob) board = boardFromString(mv.ob);
        else board = (this.lastBoard(i, "p") as Int8Array) || board;
        drawStaticField(p, x0, top, cell, board, ghost);
      }
      if (mine) drawReplaySides(p, geo, i, mv);
    }
    void MOVE_X;
    void MOVE_ROT;
  }

  /** The latest recorded board of player i up to the current move. */
  private lastBoard(i: number, kind: "t" | "p"): Int8Array | Uint16Array | null {
    const moves = this.cur!.data.moves;
    for (let k = this.k; k >= 0; k--) {
      const m = moves[k];
      if (m.p === i) return kind === "t" ? (m.k === "t" ? tboardFromHex(m.b) : null) : m.k !== "t" ? boardFromString(m.b) : null;
    }
    return null;
  }

  async exportCur() {
    if (!this.cur) return;
    const blob = await gzipJson(this.cur.data);
    const a = h("a", { href: URL.createObjectURL(blob), download: `${this.cur.key}.json.gz` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async deleteCur() {
    if (!this.cur || !confirm("Delete this replay?")) return;
    await records.del(this.cur.key);
    this.cur = null;
    this.reload();
  }
}
