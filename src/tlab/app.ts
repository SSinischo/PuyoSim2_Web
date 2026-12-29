/** Tetris Lab's page: panels (board, hold/next queue, info, move/rotate/hold/bot pads, edit tools,
 * toolbar), touch & keyboard input, Opening Trainer UI, Challenge HUD & summary modal, autosave and shared links. */
import { TLabGame, SavedTGame, TetrisChallengeState, decodeTPosition } from "./game";
import { loadTLabSettings, saveTLabSettings, TLabSettings, TLabMode } from "./settings";
import { TLayoutManager, TPanelId, TPANEL_IDS, fitGrid } from "./layout";
import { tboardGeo, tcellAt, tcolAt, drawTetrisField, drawTetrisEditField, drawTetrisQueuePanel, drawTetrisSides, hitTestTQueue, TBoardGeo, TQueueHit } from "./render";
import { openTLabMenu } from "./menu";
import { icon } from "../sim/icons";
import { storage } from "../util/storage";
import { isMobile, isTablet, switchToPcView } from "../util/device";
import { theme } from "../ui/draw";
import { tplanCells } from "../ui/tboard";
import { PH_FALL } from "../puyo/phases";
import { PIECE_NAMES } from "../tetris/rules";
import { tetrisChallengeMeta, tetrisChallengeName, tetrisModifierScope } from "../sim/challenges";
import { formatMetric, formatTimeMs, getBestEntry } from "../sim/highscores";
import { labUrl, rememberLab, showRunSummary } from "../sim/labUi";
import type { TLabBot } from "./bot";

const SAVE_KEY = "tlab:game";
const MODES: [TLabMode, string][] = [["live", "Live"], ["paused", "Paused"], ["edit", "Edit"], ["opener", "Opener"]];
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", html = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

export class TLabApp {
  s: TLabSettings;
  g: TLabGame;
  lm: TLayoutManager;
  stage: HTMLDivElement;
  panels = {} as Record<TPanelId, HTMLDivElement>;
  boardCv: HTMLCanvasElement;
  queueCv: HTMLCanvasElement;
  infoHead: HTMLDivElement;
  chHud: HTMLDivElement;
  openerBox: HTMLDivElement;
  infoBody: HTMLDivElement;
  modeBtns = new Map<TLabMode, HTMLButtonElement>();
  undoBtn!: HTMLButtonElement;
  redoBtn!: HTMLButtonElement;
  fab: HTMLButtonElement;
  swatches = new Map<number, HTMLButtonElement>();
  paletteGrid!: HTMLDivElement;
  editGrid!: HTMLDivElement;
  editBtns = new Map<string, HTMLButtonElement>();
  holdBtn!: HTMLButtonElement;
  botBtn!: HTMLButtonElement;
  menuOpen = false;
  lastPlayMode: TLabMode = "paused";
  private geo: TBoardGeo = { b: 1, x0: 0, y0: 0 };
  private queueHits: TQueueHit[] = [];
  private last = 0;
  private infoSig = "";
  private uiSig = "";
  private painting: number | null = null;
  private tap: { id: number; x: number; y: number } | null = null;
  private saveTimer = 0;
  private heldKeys = new Set<string>();
  bot: TLabBot | null = null;
  private botLoading = false;
  private botPending = false;
  private posKey = "";

  constructor(root: HTMLElement) {
    rememberLab("tetris");
    this.s = loadTLabSettings();
    if (this.s.mode !== "edit") this.lastPlayMode = this.s.mode;
    this.g = new TLabGame(this.s);
    this.g.onChallengeEnd = (st) => this.onChallengeEnd(st);
    root.className = "sim";
    this.stage = el("div", "stage");
    root.append(this.stage);
    for (const id of TPANEL_IDS) {
      const p = el("div", `panel p-${id}`);
      this.panels[id] = p;
      this.stage.append(p);
    }
    this.buildToolbar();
    this.boardCv = el("canvas", "cv");
    this.panels.board.append(this.boardCv);
    this.queueCv = el("canvas", "cv");
    this.panels.queue.append(this.queueCv);
    this.infoHead = el("div", "i-head");
    this.chHud = el("div", "ch-hud scroll");
    this.chHud.style.display = "none";
    this.openerBox = el("div", "i-opener scroll");
    this.openerBox.style.display = "none";
    this.infoBody = el("div", "i-body scroll");
    this.panels.info.append(this.infoHead, this.chHud, this.openerBox, this.infoBody);
    this.buildPads();
    this.buildPalette();
    this.buildEditbar();
    this.holdBtn = el("button", "holdbtn", `${icon("hold")}<span>Hold</span>`);
    this.holdButton(this.holdBtn, "hold");
    this.panels.hold.append(this.holdBtn);
    this.botBtn = el("button", "botbtn", `${icon("bot")}<span>Bot</span>`);
    this.botBtn.addEventListener("click", () => this.botMove());
    this.panels.bot.append(this.botBtn);
    this.fab = el("button", "fab", icon("menu"));
    this.fab.setAttribute("aria-label", "Menu");
    this.fab.addEventListener("click", () => this.openMenu());
    root.append(this.fab);
    this.lm = new TLayoutManager(this.stage, this.panels, () => this.s.mode);
    this.lm.onDone = () => this.relayout();
    this.lm.hiddenByOption = (id) =>
      (id === "bot" && (!this.s.bot_button || this.g.isChallenge || this.s.mode === "opener")) ||
      (id === "hold" && !this.s.hold) ||
      (id === "queue" && this.lm.orient === "pc"); // always drawn beside the field there
    this.boardInput();
    this.queueInput();
    this.keyboard();

    const hash = location.hash ? decodeTPosition(location.hash) : null;
    if (hash) {
      this.g.loadPosition(hash);
      history.replaceState(null, "", location.pathname + location.search);
    } else this.g.restoreSaved(storage.get<SavedTGame | null>(SAVE_KEY, null));
    this.g.onTurn = () => this.queueSave();
    saveTLabSettings(this.s);

    const onResize = () => this.relayout();
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    new ResizeObserver(onResize).observe(this.stage); // also when only the safe area changes
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.saveNow();
    });
    window.addEventListener("pagehide", () => this.saveNow());
    for (const ev of ["gesturestart", "gesturechange", "dblclick"]) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
    document.addEventListener("touchmove", (e) => {
      if (!(e.target as HTMLElement).closest(".scroll")) e.preventDefault();
    }, { passive: false });
    this.relayout();
    requestAnimationFrame(this.loop);
  }

  private buildToolbar() {
    const t = el("div", "tb");
    this.panels.toolbar.append(t);
    const menu = el("button", "tb-btn", icon("menu"));
    menu.setAttribute("aria-label", "Menu");
    menu.addEventListener("click", () => this.openMenu());
    const seg = el("div", "seg");
    for (const [m, label] of MODES) {
      const b = el("button", "", label);
      b.addEventListener("click", () => this.setMode(m));
      this.modeBtns.set(m, b);
      seg.append(b);
    }
    this.undoBtn = el("button", "tb-btn", icon("undo"));
    this.undoBtn.setAttribute("aria-label", "Undo");
    this.undoBtn.addEventListener("click", () => this.g.undo());
    this.redoBtn = el("button", "tb-btn", icon("redo"));
    this.redoBtn.setAttribute("aria-label", "Redo");
    this.redoBtn.addEventListener("click", () => this.g.redo());
    const sw = el("button", "tb-btn lab-switch", "Puyo");
    sw.setAttribute("aria-label", "Switch to Puyo Lab");
    sw.title = "Open Puyo Lab";
    sw.addEventListener("click", () => {
      this.saveNow();
      rememberLab("puyo");
      location.href = labUrl("puyo");
    });
    t.append(menu, seg, this.undoBtn, this.redoBtn, sw);
    if (isTablet()) {
      const pc = el("button", "tb-btn pc", "PC");
      pc.setAttribute("aria-label", "Switch to the PC view");
      pc.addEventListener("click", () => {
        this.saveNow();
        switchToPcView();
      });
      t.append(pc);
    } else if (!isMobile()) {
      const home = el("button", "tb-btn pc", "VS");
      home.setAttribute("aria-label", "Back to Versus / Main App");
      home.title = "Back to the full PuyoSim2 versus app";
      home.addEventListener("click", () => {
        this.saveNow();
        location.href = "./";
      });
      t.append(home);
    }
  }

  private holdButton(b: HTMLButtonElement, action: string) {
    const active = new Set<number>();
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      active.add(e.pointerId);
      b.classList.add("down");
      this.g.press(action);
    });
    const up = (e: PointerEvent) => {
      if (!active.delete(e.pointerId)) return;
      if (!active.size) {
        b.classList.remove("down");
        this.g.release(action);
      }
    };
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
    b.addEventListener("lostpointercapture", up);
    b.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private buildPads() {
    const mv = el("div", "pad");
    this.panels.move.append(mv);
    const defs: [string, string, string][] = [["left", "left", "Left"], ["hard", "hard", "Hard Drop"], ["down", "down", "Soft Drop"], ["right", "right", "Right"]];
    for (const [act, ic, label] of defs) {
      const b = el("button", `pb pb-${act}`, icon(ic));
      b.setAttribute("aria-label", label);
      this.holdButton(b, act);
      mv.append(b);
    }
    const rt = el("div", "pad");
    this.panels.rotate.append(rt);
    for (const [act, label] of [["ccw", "Rotate CCW"], ["cw", "Rotate CW"]]) {
      const b = el("button", `pb pb-${act}`, icon(act));
      b.setAttribute("aria-label", label);
      this.holdButton(b, act);
      rt.append(b);
    }
  }

  private buildPalette() {
    const p = this.panels.palette;
    p.innerHTML = "";
    this.swatches.clear();
    this.paletteGrid = el("div", "grid-fit");
    p.append(this.paletteGrid);
    const items = [1, 2, 3, 4, 5, 6, 7, 8, 0];
    for (const c of items) {
      const b = el("button", "sw", c === 0 ? icon("eraser") : `<span class="tblock tb${c}"></span>`);
      b.setAttribute("aria-label", c === 0 ? "Eraser" : c === 8 ? "Garbage" : `${PIECE_NAMES[c - 1]} block`);
      b.title = c === 0 ? "Eraser" : c === 8 ? "Garbage" : `${PIECE_NAMES[c - 1]} piece`;
      b.addEventListener("click", () => {
        this.g.brush = c;
        this.uiSig = "";
      });
      this.swatches.set(c, b);
      this.paletteGrid.append(b);
    }
    this.fitGrids();
  }

  private buildEditbar() {
    const p = this.panels.editbar;
    this.editGrid = el("div", "grid-fit");
    p.append(this.editGrid);
    const defs: [string, string, string, () => void][] = [
      ["garbage", "gravity", "+Garbage", () => this.g.addEditGarbageRow()],
      ["clearfull", "run", "Clear full", () => this.g.clearFullEditRows()],
      ["undo", "undo", "Undo", () => this.g.undo()],
      ["redo", "redo", "Redo", () => this.g.redo()],
      ["clear", "clear", "Clear all", () => { if (confirm("Clear the whole board?")) this.g.clearBoard(); }],
      ["play", "play", "Play", () => this.setMode(this.lastPlayMode === "edit" ? "paused" : this.lastPlayMode)],
    ];
    for (const [k, ic, label, f] of defs) {
      const b = el("button", "eb", `${icon(ic)}<span>${label}</span>`);
      b.addEventListener("click", f);
      this.editBtns.set(k, b);
      this.editGrid.append(b);
    }
  }

  fitGrids() {
    if (this.paletteGrid) fitGrid(this.paletteGrid, this.paletteGrid.children.length, 1);
    if (this.editGrid) fitGrid(this.editGrid, this.editGrid.children.length, 1.3);
  }

  relayout() {
    this.lm.refresh();
    this.fab.style.display = this.lm.layout.toolbar.visible && !this.lm.editing ? "none" : this.lm.editing ? "none" : "";
    this.uiSig = "";
    this.infoSig = "";
    requestAnimationFrame(() => this.fitGrids());
  }

  setMode(m: TLabMode) {
    if (this.g.isChallenge && m !== "live") return;
    if (m !== "edit") this.lastPlayMode = m;
    this.g.setMode(m);
    saveTLabSettings(this.s);
    this.lm.apply();
    this.uiSig = "";
    this.infoSig = "";
    this.queueSave();
    requestAnimationFrame(() => this.fitGrids());
  }

  openMenu() {
    if (this.menuOpen) return;
    this.menuOpen = true;
    this.g.input.reset();
    openTLabMenu(this, () => {
      this.menuOpen = false;
      this.last = 0;
      this.uiSig = "";
      this.infoSig = "";
    });
  }

  newGame() {
    this.g.newGame();
    this.uiSig = "";
    this.infoSig = "";
    this.queueSave();
  }

  settingsChanged(kind: "rules" | "new" | "display") {
    saveTLabSettings(this.s);
    if (kind === "new") {
      this.g.newGame();
      this.lm.apply();
    } else {
      this.g.syncRules();
      this.lm.apply();
    }
    this.uiSig = "";
    this.infoSig = "";
    this.queueSave();
  }

  queueSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.saveNow(), 400);
  }

  saveNow() {
    try {
      storage.set(SAVE_KEY, this.g.serialize());
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------ input
  private local(cv: HTMLCanvasElement, e: PointerEvent): [number, number] {
    const r = cv.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private boardInput() {
    const cv = this.boardCv;
    cv.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (this.lm.editing) return;
      const [x, y] = this.local(cv, e);
      if (this.lm.sideQueue && this.queueTap(x, y)) return;
      if (this.s.mode === "edit") {
        const cell = tcellAt(this.geo, x, y);
        if (!cell) return;
        try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        this.painting = e.pointerId;
        this.g.beginStroke(cell[0], cell[1]);
      } else if (this.s.tap_move) {
        this.tap = { id: e.pointerId, x, y };
      }
    });
    cv.addEventListener("pointermove", (e) => {
      if (this.painting !== e.pointerId) return;
      const [x, y] = this.local(cv, e);
      const cell = tcellAt(this.geo, x, y);
      if (cell) this.g.strokeAt(cell[0], cell[1]);
    });
    const up = (e: PointerEvent) => {
      if (this.painting === e.pointerId) {
        this.painting = null;
        this.g.endStroke();
        this.queueSave();
      }
      const t = this.tap;
      if (t && t.id === e.pointerId) {
        this.tap = null;
        if (e.type !== "pointerup") return;
        const [x, y] = this.local(cv, e);
        if (Math.hypot(x - t.x, y - t.y) > this.geo.b * 1.2) return;
        const col = tcolAt(this.geo, x);
        if (col === null) return;
        if ((this.s.mode === "paused" || this.s.mode === "opener") && this.g.pieceColumns().includes(col)) this.g.press("hard");
        else this.g.moveTo(col);
      }
    };
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
  }

  private queueInput() {
    const cv = this.queueCv;
    cv.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (this.lm.editing) return;
      const [x, y] = this.local(cv, e);
      this.queueTap(x, y);
    });
  }

  /** A press on HOLD or the queue: swaps the piece, or sets it in Edit mode. False if the point is on neither. */
  private queueTap(x: number, y: number): boolean {
    const hit = hitTestTQueue(this.queueHits, x, y);
    if (!hit) return false;
    if (this.s.mode === "edit") {
      this.g.paintQueueSlot(hit.kind, hit.index);
      this.queueSave();
    } else if (hit.kind === "hold" && this.s.hold) {
      this.g.press("hold");
    }
    return true;
  }

  private keyboard() {
    const map: Record<string, string> = {
      a: "left", d: "right", s: "down", w: "hard",
      ArrowLeft: "ccw", ArrowRight: "cw", z: "ccw", x: "cw",
      Shift: "hold", c: "hold",
    };
    const keyOf = (e: KeyboardEvent) => (e.key.length === 1 ? e.key.toLowerCase() : e.key);
    window.addEventListener("keydown", (e) => {
      if (this.menuOpen || this.lm.editing || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
      const key = keyOf(e);
      const act = map[key];
      if (act) {
        e.preventDefault();
        if (e.repeat || this.heldKeys.has(key)) return;
        this.heldKeys.add(key);
        this.g.press(act);
        return;
      }
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === "backspace" || k === "u") this.g.undo();
      else if (k === "y") this.g.redo();
      else if (k === "e") this.setMode(this.s.mode === "edit" ? this.lastPlayMode : "edit");
      else if (k === "p") this.setMode(this.s.mode === "live" ? "paused" : "live");
      else if (k === "o") this.setMode("opener");
      else if (k === "f2" || k === "r") this.newGame();
      else if (k === "escape") this.openMenu();
      else if (k === "b" || k === " ") this.botMove();
      else return;
      e.preventDefault();
    });
    window.addEventListener("keyup", (e) => {
      const key = keyOf(e);
      const act = map[key];
      if (!act) return;
      this.heldKeys.delete(key);
      this.g.release(act);
    });
    window.addEventListener("blur", () => {
      this.heldKeys.clear();
      this.g.input.reset();
    });
  }

  // ------------------------------------------------------------------ frame loop
  private loop = (t: number) => {
    const dt = this.last ? Math.min(100, t - this.last) : 1000 / 60;
    this.last = t;
    if (!this.menuOpen && !this.lm.editing) this.g.update(dt);
    try { this.updateBot(); } catch (err) { console.error(err); }
    try { this.render(); } catch (err) { console.error(err); }
    requestAnimationFrame(this.loop);
  };

  // ------------------------------------------------------------------ bot
  private botWanted(): boolean {
    return !this.g.isChallenge && this.s.mode !== "edit" && this.s.mode !== "opener" && (this.s.hints !== "off" || this.s.bot_button);
  }

  private updateBot() {
    const s = this.s, g = this.g;
    this.posKey = "";
    if (!this.botWanted()) {
      this.bot?.stop();
      this.botPending = false;
      return;
    }
    if (!this.bot) {
      if (!this.botLoading) {
        this.botLoading = true;
        import("./bot").then((m) => {
          this.bot = new m.TLabBot();
          this.uiSig = "";
        }).catch((e) => console.error("tlab bot failed", e));
      }
      return;
    }
    const p = g.p;
    if (g.m.over || p.phase !== PH_FALL || !p.piece) {
      this.bot.stop();
      this.botPending = false;
      return;
    }
    const q = p.queue(s.next_count).join("");
    this.posKey = [p.moves, p.piece.type, p.hold_piece, p.can_hold ? 1 : 0, p.b2b, p.combo, q, Array.from(p.board.slice(0, 24)).join(","), s.bot_style].join("|");
    this.bot.think(this.posKey, () => p.observe(), s.bot_style);
    if (this.botPending && this.botDecision()) this.playBotNow();
  }

  private botDecision() {
    return this.bot && this.posKey && this.bot.key === this.posKey ? this.bot.decision() : null;
  }

  botMove() {
    if (this.g.countdown.left > 0) return;
    if (this.s.mode === "opener") {
      const plan = this.g.opener.plan;
      if (plan && plan.moves.length) this.g.playMove(plan.moves[0]);
      return;
    }
    if (!this.botWanted() || this.g.m.over) return;
    if (this.botDecision()) this.playBotNow();
    else this.botPending = true;
    this.uiSig = "";
  }

  private playBotNow() {
    const d = this.botDecision();
    this.botPending = false;
    this.uiSig = "";
    if (d && this.g.playMove(d.move)) this.queueSave();
  }

  private canvas(cv: HTMLCanvasElement): [CanvasRenderingContext2D, number, number] {
    const w = cv.clientWidth, h = cv.clientHeight;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const bw = Math.max(1, Math.round(w * dpr)), bh = Math.max(1, Math.round(h * dpr));
    if (cv.width !== bw || cv.height !== bh) {
      cv.width = bw;
      cv.height = bh;
    }
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return [ctx, w, h];
  }

  private render() {
    const g = this.g, s = this.s, p = g.p;
    const edit = s.mode === "edit" && !g.isChallenge;
    const queue = g.shownQueue(edit ? Math.max(4, s.next_count) : s.next_count);
    if (this.lm.shown("board") || this.lm.editing) {
      const [ctx, w, h] = this.canvas(this.boardCv);
      this.geo = tboardGeo(w, h, this.lm.sideQueue);
      if (this.lm.sideQueue) {
        const usable = p.can_hold || p.phase !== PH_FALL;
        this.queueHits = drawTetrisSides(ctx, this.geo, p.hold_piece, usable, queue, edit, s.hold, this.lm.orient !== "pc");
      }
      if (edit) {
        drawTetrisEditField(ctx, this.geo, g.editColors);
      } else {
        let plan: [number, number, number][][] | null = null;
        let planHold = false;
        const d = s.hints !== "off" && this.botWanted() ? this.botDecision() : null;
        if (d && p.phase === PH_FALL && p.piece) {
          const moves = s.hints === "plan" && d.plan.length ? d.plan.slice(0, 5) : [d.move];
          plan = tplanCells(p, moves);
          planHold = !!moves[0]?.hold && !p.turn_held;
        }
        const showOpener = s.mode === "opener" && (s.opener_guided || g.opener.peek);
        const openerTargets = showOpener && g.opener.plan ? g.opener.plan.targetCells() : null;
        const nextRec = showOpener ? g.openerNextCells() : null;
        const res: [string, string] | null = g.m.over
          ? g.ch.active
            ? [g.ch.won ? "COMPLETE!" : g.ch.reason.toUpperCase(), g.ch.won ? theme.GOOD : theme.WARN]
            : ["GAME OVER", theme.BAD]
          : null;
        drawTetrisField(ctx, this.geo, p, g.m.frame, {
          ghost: s.ghost,
          popup: g.popup,
          result: res,
          countdown: g.countdown.text(),
          plan,
          planHold,
          openerTargets,
          openerNext: nextRec?.cells ?? null,
          openerHold: nextRec?.hold ?? false,
          garbageQueued: p.pending + p.incoming,
        });
      }
    }
    if (!this.lm.sideQueue && (this.lm.shown("queue") || this.lm.editing)) {
      const [ctx, w, h] = this.canvas(this.queueCv);
      this.queueHits = drawTetrisQueuePanel(ctx, w, h, p.hold_piece, p.can_hold, queue, edit, s.hold);
    }
    this.renderUi();
    this.renderChallengeHud();
    this.renderOpenerBox();
    this.renderInfo();
  }

  private onChallengeEnd(st: TetrisChallengeState) {
    const c = this.s.challenge;
    const meta = tetrisChallengeMeta(c.id);
    const scope = tetrisModifierScope(c, {
      randomizer: this.s.randomizer, hold: this.s.hold, next_count: this.s.next_count,
      gravity: this.s.gravity, tspin_minis: this.s.tspin_minis, b2b_bonus: this.s.b2b_bonus, combo_table: this.s.combo_table,
      no_animations: this.s.no_animations,
    });
    const p = this.g.p;
    let value = p.score;
    if (c.id === "flash_sprint" || c.id === "cheese_carver") value = st.elapsedMs;
    else if (c.id === "line_harvest") value = p.lines;
    else if (c.id === "spin_doctor") value = st.totalAttack;
    else if (c.id === "combo_tower") value = st.maxCombo;
    const pps = st.elapsedMs > 500 ? (p.moves / (st.elapsedMs / 1000)).toFixed(2) : "0.00";

    this.menuOpen = true;
    showRunSummary({
      title: tetrisChallengeName(c),
      subtitle: "Tetris Lab",
      won: st.won,
      reason: st.reason,
      metric: meta.metric,
      value,
      elapsedMs: st.elapsedMs,
      stats: [
        ["Score", fmt(p.score)],
        ["Lines", `${p.lines}`],
        ["Pieces", `${p.moves} (${pps} PPS)`],
        ["Attack / T-Spins", `${st.totalAttack} / ${p.tspins}`],
      ],
      modLabel: scope.label,
      record: st.record,
      onRetry: () => {
        this.menuOpen = false;
        this.last = 0;
        this.newGame();
      },
      onFreePlay: () => {
        this.menuOpen = false;
        this.last = 0;
        this.s.challenge.id = "free";
        this.settingsChanged("new");
      },
      onClose: () => {
        this.menuOpen = false;
        this.last = 0;
      },
    });
  }

  private renderChallengeHud() {
    const g = this.g;
    if (!g.ch.active) {
      if (this.chHud.style.display !== "none") this.chHud.style.display = "none";
      return;
    }
    this.chHud.style.display = "";
    const c = this.s.challenge;
    const meta = tetrisChallengeMeta(c.id);
    const scope = tetrisModifierScope(c, {
      randomizer: this.s.randomizer, hold: this.s.hold, next_count: this.s.next_count,
      gravity: this.s.gravity, tspin_minis: this.s.tspin_minis, b2b_bonus: this.s.b2b_bonus, combo_table: this.s.combo_table,
      no_animations: this.s.no_animations,
    });
    const best = getBestEntry(scope.key);
    const clockStr = meta.timed ? formatTimeMs(g.ch.remainingMs) : formatTimeMs(g.ch.elapsedMs);
    const low = !!meta.timed && g.ch.remainingMs < 15000;
    const goal = g.challengeMetricText();
    const bestStr = best ? `Best: ${formatMetric(best.value, meta.metric)}` : "No record yet for these settings";
    const key = [tetrisChallengeName(c), clockStr, goal, bestStr, g.ch.finished].join("|");
    if (this.chHud.dataset.sig === key) return;
    this.chHud.dataset.sig = key;
    this.chHud.innerHTML =
      `<div class="ch-hud-top"><span class="ch-hud-name">${tetrisChallengeName(c)}</span>` +
      `<span class="ch-hud-clock ${low ? "low" : ""}">${clockStr}</span></div>` +
      `<div class="ch-hud-goal">${goal}</div>` +
      `<div class="ch-hud-best">${bestStr}</div>` +
      `<div class="ch-hud-acts"><button data-act="retry">Restart</button><button data-act="free">Free Play</button></div>`;
    this.chHud.querySelector('[data-act="retry"]')?.addEventListener("click", () => this.newGame());
    this.chHud.querySelector('[data-act="free"]')?.addEventListener("click", () => {
      this.s.challenge.id = "free";
      this.settingsChanged("new");
    });
  }

  private renderOpenerBox() {
    if (this.s.mode !== "opener" || this.g.isChallenge) {
      if (this.openerBox.style.display !== "none") this.openerBox.style.display = "none";
      return;
    }
    this.openerBox.style.display = "";
    const op = this.g.opener;
    const sig = [op.stageTitle, op.placed, op.total, op.status, op.mistakes, op.peek, this.s.opener_guided, op.message].join("|");
    if (this.openerBox.dataset.sig === sig) return;
    this.openerBox.dataset.sig = sig;
    const stCls = op.status === "complete" ? "op-ok" : op.status === "off_book" ? "op-warn" : "";
    const prog = op.total > 0 ? ` (${op.placed}/${op.total})` : "";
    this.openerBox.innerHTML =
      `<div><b>Opener Trainer</b> · ${op.stageTitle}${prog}</div>` +
      `<div class="${stCls}">${op.message || "Build the opener!"}</div>` +
      `<div class="i-opener-acts">` +
      `<button data-op="next">Next Drill</button>` +
      `<button data-op="guide">${this.s.opener_guided ? "Blind Mode" : "Guided Mode"}</button>` +
      (!this.s.opener_guided ? `<button data-op="peek">${op.peek ? "Hide Hint" : "Peek"}</button>` : "") +
      (op.plan?.moves.length ? `<button data-op="step">Auto Step</button>` : "") +
      `</div>`;
    this.openerBox.querySelector('[data-op="next"]')?.addEventListener("click", () => this.g.newGame());
    this.openerBox.querySelector('[data-op="guide"]')?.addEventListener("click", () => {
      this.s.opener_guided = !this.s.opener_guided;
      this.g.opener.peek = false;
      this.settingsChanged("display");
    });
    this.openerBox.querySelector('[data-op="peek"]')?.addEventListener("click", () => {
      this.g.opener.peek = !this.g.opener.peek;
      this.openerBox.dataset.sig = "";
    });
    this.openerBox.querySelector('[data-op="step"]')?.addEventListener("click", () => this.botMove());
  }

  private renderUi() {
    const g = this.g, s = this.s;
    const botReady = !!this.botDecision();
    const sig = [s.mode, g.canUndo(), g.canRedo(), g.brush, this.lm.editing, this.botPending, botReady, !!this.bot, g.m.over, g.isChallenge, g.p.can_hold].join("|");
    if (sig === this.uiSig) return;
    this.uiSig = sig;
    for (const [m, b] of this.modeBtns) {
      b.classList.toggle("on", m === s.mode);
      b.disabled = g.isChallenge && m !== "live";
    }
    this.undoBtn.disabled = !g.canUndo();
    this.redoBtn.disabled = !g.canRedo();
    for (const [c, b] of this.swatches) b.classList.toggle("on", c === g.brush);
    this.editBtns.get("undo")!.disabled = !g.canUndo();
    this.editBtns.get("redo")!.disabled = !g.canRedo();
    this.holdBtn.disabled = !s.hold || !g.p.can_hold || g.m.over;
    this.botBtn.disabled = !this.bot || g.m.over;
    this.botBtn.classList.toggle("wait", this.botPending);
    (this.botBtn.lastChild as HTMLElement).textContent = !this.bot ? "Loading…" : this.botPending ? "Thinking…" : "Bot";
    document.body.dataset.mode = s.mode;
  }

  private botLine(): string {
    if (!this.bot || !this.botWanted() || this.g.m.over) return "";
    const think = this.bot.thinking() && this.bot.key === this.posKey;
    const text = this.posKey ? this.bot.text() : "ready";
    return `<div class="i-bot"><b>Bot (${this.bot.label})</b> ${text}${think ? " <small>…</small>" : ""}</div>`;
  }

  private renderInfo() {
    if (!this.lm.shown("info") && !this.lm.editing) return;
    const g = this.g, s = this.s, p = g.p;
    const edit = s.mode === "edit" && !g.isChallenge;
    const isPc = this.lm.orient === "pc";
    const histKey = g.history.length ? `${g.history.length}:${g.history[0].frame}` : "0";
    const secBucket = Math.floor(g.playMs / 500);
    const sig = [s.mode, this.lm.orient, p.score, p.lines, p.moves, p.tspins, p.tsts, p.tetrises, p.b2b, p.b2b_clears, p.combo,
      g.bestCombo, g.totalAttack, p.pcs, p.pending, g.m.over, histKey, isPc ? secBucket : 0, this.botLine()].join("|");
    if (sig === this.infoSig) return;
    this.infoSig = sig;

    if (!edit) {
      this.infoHead.innerHTML = `<div class="i-score"><span>Score</span><b>${fmt(p.score)}</b></div>`;
    } else {
      this.infoHead.innerHTML = `<div class="i-score edit"><span>Editing 10×20</span></div>`;
    }

    let body = edit ? "" : this.botLine();
    if (edit) {
      body += `<div class="i-hint">Click or drag on the board to paint blocks or garbage. Click any slot in <b>Hold</b> or <b>Next</b> to set or cycle its piece type.</div>`;
    } else if (isPc) {
      const secs = Math.max(0.001, g.playMs / 1000);
      const pps = g.playMs >= 400 ? (p.moves / secs).toFixed(2) : "0.00";
      const apm = g.playMs >= 1000 ? ((g.totalAttack / secs) * 60).toFixed(1) : "0.0";
      const app = p.moves > 0 ? (g.totalAttack / p.moves).toFixed(2) : "0.00";
      const tspinTxt = p.tsts > 0 ? `${p.tspins} (${p.tsts} TST)` : `${p.tspins}`;
      const tiles: [string, string, string?][] = [
        ["Lines", String(p.lines)],
        ["Pieces", String(p.moves)],
        ["PPS", pps],
        ["Time", formatTimeMs(g.playMs)],
        ["Attack", `${g.totalAttack}L`, g.totalAttack > 0 ? "good" : ""],
        ["APM", apm],
        ["APP", app],
        ["T-Spins", tspinTxt, p.tspins > 0 ? "warn" : ""],
        ["Tetrises", String(p.tetrises)],
        ["B2B", p.b2b > 0 ? `×${p.b2b} (${p.b2b_clears})` : String(p.b2b_clears)],
        ["Max Combo", g.bestCombo > 0 ? String(g.bestCombo) : "0"],
        ["PCs", String(p.pcs), p.pcs > 0 ? "good" : ""],
      ];
      if (p.pending > 0) tiles.push(["Incoming", `${p.pending}L`, "bad"]);
      body += `<div class="i-title">Statistics</div><div class="stat-grid">` +
        tiles.map(([k, v, cls]) => `<div class="stat-tile ${cls || ""}"><span>${k}</span><b>${v}</b></div>`).join("") +
        `</div>`;
      body += `<div class="i-title">Recent Clears</div>`;
      if (!g.history.length) {
        body += `<div class="i-none">No line clears yet.</div>`;
      } else {
        body += `<div class="tclear-list">`;
        for (const it of g.history.slice(0, 16)) {
          const cls = it.pc ? "pc" : it.spin > 0 || it.lines === 4 ? "big" : "";
          const atk = it.attack > 0 ? `${it.attack}L / ${it.gaugeNuisance}N` : "0 atk";
          body += `<div class="tclear-row ${cls}"><b>${it.label}</b><small>${atk}</small></div>`;
        }
        body += `</div>`;
      }
      if (g.m.over && !g.ch.active) {
        body += `<div class="i-hint bad">Game over: press U to undo, E to edit, or F2 for a new game.</div>`;
      }
      body += `<div class="kb-bar"><b>Keys:</b> A/D move · ←/→ or Z/X rotate · S soft · W drop · Shift/C hold · U/Y undo/redo · Space/B bot · P pause · E edit · O opener · F2/R new game</div>`;
    } else {
      body += `<div class="i-stats">` +
        `<span>Lines <b>${p.lines}</b></span>` +
        `<span>Pieces <b>${p.moves}</b></span>` +
        `<span>T-Spins <b>${p.tspins}</b></span>` +
        `<span>Tetrises <b>${p.tetrises}</b></span>` +
        (p.b2b > 0 ? `<span>B2B <b>×${p.b2b}</b></span>` : "") +
        (p.combo >= 1 ? `<span>Combo <b>${p.combo}</b></span>` : "") +
        (p.pcs > 0 ? `<span>PC <b>${p.pcs}</b></span>` : "") +
        (p.pending > 0 ? `<span class="bad">Incoming <b>${p.pending}L</b></span>` : "") +
        `</div>`;
      body += `<div class="i-title">Recent Clears</div>`;
      if (!g.history.length) {
        body += `<div class="i-none">No line clears yet.</div>`;
      } else {
        body += `<div class="tclear-list">`;
        for (const it of g.history.slice(0, 12)) {
          const cls = it.pc ? "pc" : it.spin > 0 || it.lines === 4 ? "big" : "";
          const atk = it.attack > 0 ? `${it.attack}L / ${it.gaugeNuisance}N` : "0 atk";
          body += `<div class="tclear-row ${cls}"><b>${it.label}</b><small>${atk}</small></div>`;
        }
        body += `</div>`;
      }
      if (g.m.over && !g.ch.active) {
        body += `<div class="i-hint bad">Game over: press Undo, switch to Edit, or start a New game from the menu.</div>`;
      }
    }
    this.infoBody.innerHTML = body;
  }
}
