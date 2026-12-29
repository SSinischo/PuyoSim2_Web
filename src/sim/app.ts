/** The mobile sim's page: panels (board, queue, info, on-screen controls, edit tools, toolbar), touch and keyboard
 * input, the frame loop, autosave and shared links. Single player only: no AI is loaded on this page. */
import { SimGame, Report, SavedGame, PuyoChallengeState, firstPopsDims, analyzeChainDims, boardToStringDims } from "./game";
import { loadSettings, saveSettings, SimSettings, Mode } from "./settings";
import { LayoutManager, PanelId, PANEL_IDS, fitGrid } from "./layout";
import { boardGeo, cellAt, columnAt, drawField, drawEditField, drawQueue, drawSideQueue, queueHit, BoardGeo, QueueSlot } from "./render";
import { ChainResult, decodePosition } from "./chain";
import { openMenu } from "./menu";
import { icon } from "./icons";
import { storage } from "../util/storage";
import { isMobile, isTablet, switchToPcView } from "../util/device";
import { Match, Player } from "../puyo/engine";
import { BLOB, theme } from "../ui/draw";
import { drawGarbageIndicator, planCells } from "../ui/board";
import { PH_FALL } from "../puyo/phases";
import { puyoChallengeMeta, puyoChallengeName, puyoModifierScope } from "./challenges";
import { formatMetric, formatTimeMs, getBestEntry } from "./highscores";
import { labUrl, rememberLab, showRunSummary } from "./labUi";
import type { SimBot } from "./bot";

const SAVE_KEY = "sim:game";
const MODES: [Mode, string][] = [["live", "Live"], ["paused", "Paused"], ["edit", "Edit"]];
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", html = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

export class SimApp {
  s: SimSettings;
  g: SimGame;
  lm: LayoutManager;
  stage: HTMLDivElement;
  panels = {} as Record<PanelId, HTMLDivElement>;
  boardCv: HTMLCanvasElement;
  queueCv: HTMLCanvasElement;
  iconCv: HTMLCanvasElement;
  infoHead: HTMLDivElement;
  infoBody: HTMLDivElement;
  modeBtns = new Map<Mode, HTMLButtonElement>();
  undoBtn!: HTMLButtonElement;
  redoBtn!: HTMLButtonElement;
  nextBtn!: HTMLButtonElement;
  fab: HTMLButtonElement;
  swatches = new Map<number, HTMLButtonElement>();
  paletteGrid!: HTMLDivElement;
  editGrid!: HTMLDivElement;
  editBtns = new Map<string, HTMLButtonElement>();
  menuOpen = false;
  lastPlayMode: Mode = "paused";
  private geo: BoardGeo = { c: 1, x0: 0, y0: 0, cols: 6, vis: 12, h: 13 };
  private slots: QueueSlot[] = [];
  private last = 0;
  private clock = 0;
  private infoSig = "";
  private uiSig = "";
  private predictKey = "";
  private predictVal: { rep: ChainResult; first: Int8Array | null } | null = null;
  private painting: number | null = null;
  private tap: { id: number; x: number; y: number } | null = null;
  private saveTimer = 0;
  private heldKeys = new Set<string>();
  bot: SimBot | null = null; // the strongest search AI, thinking in a worker (loaded when a bot option is on)
  private botLoading = false;
  private botPending = false; // "Bot move" pressed; plays as soon as the bot is ready
  private posKey = ""; // the position the player is looking at (what the bot should think about)
  botBtn!: HTMLButtonElement;
  chHud!: HTMLDivElement;

  constructor(root: HTMLElement) {
    rememberLab("puyo");
    this.s = loadSettings();
    if (this.s.mode !== "edit") this.lastPlayMode = this.s.mode;
    this.g = new SimGame(this.s);
    this.g.onChallengeEnd = (st) => this.onChallengeEnd(st);
    root.className = "sim";
    this.stage = el("div", "stage");
    root.append(this.stage);
    for (const id of PANEL_IDS) {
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
    this.iconCv = el("canvas", "i-icons");
    this.infoBody = el("div", "i-body scroll");
    this.panels.info.append(this.infoHead, this.chHud, this.infoBody);
    this.buildPads();
    this.buildPalette();
    this.buildEditbar();
    this.botBtn = el("button", "botbtn", `${icon("bot")}<span>Bot move</span>`);
    this.botBtn.addEventListener("click", () => this.botMove());
    this.panels.bot.append(this.botBtn);
    this.fab = el("button", "fab", icon("menu"));
    this.fab.setAttribute("aria-label", "Menu");
    this.fab.addEventListener("click", () => this.openMenu());
    root.append(this.fab);
    this.lm = new LayoutManager(this.stage, this.panels, () => this.s.mode);
    this.lm.onDone = () => this.relayout();
    this.lm.hiddenByOption = (id) =>
      (id === "bot" && (!this.s.bot_button || !this.g.isClassicBoard || this.g.isChallenge)) ||
      (id === "queue" && this.sideQueue); // drawn beside the field instead
    this.boardInput();
    this.queueInput();
    this.keyboard();

    const hash = location.hash ? decodePosition(location.hash) : null;
    if (hash) {
      this.g.loadPosition(hash);
      history.replaceState(null, "", location.pathname + location.search);
    } else this.g.restoreSaved(storage.get<SavedGame | null>(SAVE_KEY, null));
    this.g.onTurn = () => this.queueSave();
    saveSettings(this.s);

    const onResize = () => this.relayout();
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    new ResizeObserver(onResize).observe(this.stage); // also when only the safe area changes
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.saveNow();
    });
    window.addEventListener("pagehide", () => this.saveNow());
    // no pinch zoom or double-tap zoom on the game screen
    for (const ev of ["gesturestart", "gesturechange", "dblclick"]) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
    document.addEventListener("touchmove", (e) => {
      if (!(e.target as HTMLElement).closest(".scroll")) e.preventDefault();
    }, { passive: false });
    this.relayout();
    requestAnimationFrame(this.loop);
  }

  // ------------------------------------------------------------------ building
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
    this.nextBtn = el("button", "tb-btn next", icon("next"));
    this.nextBtn.setAttribute("aria-label", "Next link");
    this.nextBtn.addEventListener("click", () => this.g.resume());
    this.undoBtn = el("button", "tb-btn", icon("undo"));
    this.undoBtn.setAttribute("aria-label", "Undo");
    this.undoBtn.addEventListener("click", () => this.g.undo());
    this.redoBtn = el("button", "tb-btn", icon("redo"));
    this.redoBtn.setAttribute("aria-label", "Redo");
    this.redoBtn.addEventListener("click", () => this.g.redo());
    t.append(menu, seg, this.nextBtn, this.undoBtn, this.redoBtn);
    const sw = el("button", "tb-btn lab-switch", "Tetris");
    sw.setAttribute("aria-label", "Switch to Tetris Lab");
    sw.title = "Open Tetris Lab";
    sw.addEventListener("click", () => {
      this.saveNow();
      rememberLab("tetris");
      location.href = labUrl("tetris");
    });
    t.append(sw);
    if (isTablet()) {
      // tablets (an iPad with a keyboard, say) can switch to the full app
      const pc = el("button", "tb-btn pc", "PC");
      pc.setAttribute("aria-label", "Switch to the PC view");
      pc.title = "Switch to the PC view: the full app with versus play, Tetris and the AIs (best with a keyboard)";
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
      try {
        b.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      active.add(e.pointerId);
      b.classList.add("down");
      this.press(action);
    });
    const up = (e: PointerEvent) => {
      if (!active.delete(e.pointerId)) return;
      if (!active.size) {
        b.classList.remove("down");
        this.release(action);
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
    const defs: [string, string, string][] = [["left", "left", "Left"], ["hard", "hard", "Drop"], ["down", "down", "Down"], ["right", "right", "Right"]];
    for (const [act, ic, label] of defs) {
      const b = el("button", `pb pb-${act}`, icon(ic));
      b.setAttribute("aria-label", label);
      this.holdButton(b, act);
      mv.append(b);
    }
    const rt = el("div", "pad");
    this.panels.rotate.append(rt);
    for (const [act, label] of [["ccw", "Rotate left"], ["cw", "Rotate right"]]) {
      const b = el("button", `pb pb-${act}`, icon(act));
      b.setAttribute("aria-label", label);
      this.holdButton(b, act);
      rt.append(b);
    }
  }

  buildPalette() {
    const p = this.panels.palette;
    p.innerHTML = "";
    this.swatches.clear();
    this.paletteGrid = el("div", "grid-fit");
    p.append(this.paletteGrid);
    const items = [...Array.from({ length: this.s.colors }, (_, i) => i + 1), 6, 0];
    if (this.g.brush > this.s.colors && this.g.brush <= 5) this.g.brush = 1;
    for (const c of items) {
      const b = el("button", "sw", c === 0 ? icon("eraser") : `<span class="blob b${c}"></span>`);
      b.setAttribute("aria-label", c === 0 ? "Eraser" : c === 6 ? "Garbage" : `Colour ${c}`);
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
      ["run", "run", "Run", () => this.g.run(false)],
      ["step", "step", "Step", () => this.g.run(true)],
      ["back", "back", "Back", () => this.g.back()],
      ["undo", "undo", "Undo", () => this.g.undo()],
      ["redo", "redo", "Redo", () => this.g.redo()],
      ["gravity", "gravity", "Drop all", () => this.g.applyGravity()],
      ["clear", "clear", "Clear", () => {
        if (confirm("Clear the whole board?")) this.g.clearBoard();
      }],
      ["play", "play", "Play", () => this.setMode(this.lastPlayMode)],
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

  // ------------------------------------------------------------------ actions
  setMode(m: Mode) {
    if (m !== "edit") this.lastPlayMode = m;
    this.g.setMode(m);
    saveSettings(this.s);
    this.lm.apply();
    this.uiSig = "";
    this.infoSig = "";
    this.queueSave();
    requestAnimationFrame(() => this.fitGrids());
  }

  private press(action: string) {
    const g = this.g;
    if (g.halted && (action === "hard" || action === "down")) {
      g.resume();
      return;
    }
    if (this.s.mode === "paused" && action === "down") action = "hard";
    g.press(action);
  }

  private release(action: string) {
    this.g.release(action);
    if (action === "down") this.g.release("down");
  }

  openMenu() {
    if (this.menuOpen) return;
    this.menuOpen = true;
    this.g.input.reset();
    openMenu(this, () => {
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

  /** After an option changed: kind "new" starts a new game. */
  settingsChanged(kind: "rules" | "new" | "display") {
    saveSettings(this.s);
    if (kind === "new") {
      this.g.newGame();
      this.buildPalette();
      this.lm.apply();
    } else this.g.syncRules();
    this.predictKey = "";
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
      /* storage full or unavailable */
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
      const g = this.g;
      const [x, y] = this.local(cv, e);
      if (this.sideQueue && this.queueTap(x, y)) return;
      if (g.halted) {
        g.resume();
        return;
      }
      if (this.s.mode === "edit") {
        if (g.editState === "running") return;
        const cell = cellAt(this.geo, x, y);
        if (!cell) return;
        try {
          cv.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        this.painting = e.pointerId;
        g.beginStroke(cell[0], cell[1]);
      } else if (this.s.tap_move) this.tap = { id: e.pointerId, x, y };
    });
    cv.addEventListener("pointermove", (e) => {
      if (this.painting !== e.pointerId) return;
      const [x, y] = this.local(cv, e);
      const cell = cellAt(this.geo, x, y);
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
        if (Math.hypot(x - t.x, y - t.y) > this.geo.c * 0.8) return;
        const col = columnAt(this.geo, x);
        if (col === null) return;
        const g = this.g;
        if (this.s.mode === "paused" && g.pieceColumns().includes(col)) g.press("hard");
        else g.moveTo(col);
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

  /** PC view: the queue is drawn on the board's canvas, beside the field, as on the VS page. */
  private get sideQueue(): boolean {
    return this.lm.orient === "pc";
  }

  /** A press on the queue recolours the blob under it (Edit mode only). False if there is none. */
  private queueTap(x: number, y: number): boolean {
    const hit = this.s.mode === "edit" ? queueHit(this.slots, x, y) : null;
    if (!hit) return false;
    this.g.paintQueue(hit[0], hit[1]);
    this.queueSave();
    return true;
  }

  private keyboard() {
    // the same default keys as the full app's Controls (settings.ts): A / D move, Left / Right rotate, S soft drop,
    // W drop, Space plays the bot's move; letters match in either case
    const map: Record<string, string> = { a: "left", d: "right", s: "down", w: "hard", ArrowLeft: "ccw", ArrowRight: "cw" };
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
        this.press(act);
        return;
      }
      const k = e.key.toLowerCase();
      if (e.repeat) return;
      if (k === "backspace" || k === "u") this.g.undo();
      else if (k === "y") this.g.redo();
      else if (k === "f2" || k === "r") this.newGame();
      else if (k === "e") this.setMode(this.s.mode === "edit" ? this.lastPlayMode : "edit");
      else if (k === "p") this.setMode(this.s.mode === "live" ? "paused" : "live");
      else if (k === "n" || k === "enter") this.g.halted ? this.g.resume() : this.s.mode === "edit" && this.g.run(true);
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
      this.release(act);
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
    this.clock += dt * 0.06;
    if (!this.menuOpen && !this.lm.editing) this.g.update(dt);
    try {
      this.updateBot();
    } catch (err) {
      console.error(err);
    }
    try {
      this.render();
    } catch (err) {
      console.error(err);
    }
    requestAnimationFrame(this.loop);
  };

  // ------------------------------------------------------------------ bot
  private botWanted(): boolean {
    return this.g.isClassicBoard && !this.g.isChallenge && (this.s.hints !== "off" || this.s.bot_button);
  }

  /** Keep the bot thinking about the position on screen, and play a pending "Bot move" once it is ready. */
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
          this.bot = new m.SimBot();
          this.uiSig = "";
        }).catch((e) => console.error("bot failed to load", e));
      }
      return;
    }
    const p = g.p as Player;
    const m = g.m as Match;
    if (s.mode === "edit" || m.over) {
      this.bot.stop();
      this.botPending = false;
      return;
    }
    if (p.phase !== PH_FALL || !p.piece || g.halted) return;
    const pairs = [0, 1, 2].map((k) => m.pair(p.pair_idx + k).join("")).join("");
    this.posKey = [p.moves, p.pair_idx, boardToStringDims(p.board), pairs, p.pending, p.all_clear ? 1 : 0, s.target_points, s.fever ? 1 : 0, s.bot_fire].join("|");
    this.bot.think(this.posKey, () => m.observe(0), s.bot_fire);
    // "Bot move" pressed before the bot had any answer for this pair: play its first answer as soon as it arrives
    if (this.botPending && this.botDecision()) this.playBotNow();
  }

  /** The bot's current answer for the position on screen, or null. */
  private botDecision() {
    return this.bot && this.posKey && this.bot.key === this.posKey ? this.bot.decision() : null;
  }

  /** Play the bot's best move so far at once; its search for this position stops as the position changes. */
  botMove() {
    if (this.s.mode === "edit" || this.g.m.over || this.g.countdown.left > 0) return;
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

  private predict(): { rep: ChainResult; first: Int8Array | null } {
    const b = this.g.editBoard;
    const k = `${this.g.cols}x${this.g.vis}|` + boardToStringDims(b) + "|" + this.s.target_points;
    if (k !== this.predictKey || !this.predictVal) {
      this.predictKey = k;
      this.predictVal = {
        rep: analyzeChainDims(b, this.g.cols, this.g.vis, this.s.target_points),
        first: firstPopsDims(b, this.g.cols, this.g.vis),
      };
    }
    return this.predictVal;
  }

  private render() {
    const g = this.g, s = this.s;
    const edit = s.mode === "edit" && !g.isChallenge;
    const queue = g.queuePairs(edit ? Math.max(1, s.next_visible + 1) : s.next_visible);
    if (this.lm.shown("board") || this.lm.editing) {
      const [ctx, w, h] = this.canvas(this.boardCv);
      this.geo = boardGeo(w, h, g.cols, g.vis, this.sideQueue);
      if (this.sideQueue) this.slots = drawSideQueue(ctx, this.geo, queue, edit);
      if (edit && g.editState === "editing") {
        drawEditField(ctx, this.geo, g.editBoard, s.edit_preview ? this.predict().first : null, this.clock);
      } else if (edit && g.em && g.ep) {
        const ep = g.ep;
        drawField(ctx, this.geo, ep, g.em.frame, {
          ghost: false, popGlow: false, preview: g.halted ? firstPopsDims(ep.board, g.cols, g.vis) : null, glowFrame: this.clock, popup: g.editPopup, still: s.no_animations,
        });
      } else {
        const p = g.p;
        let plan: [number, number, number][][] | null = null;
        const d = s.hints !== "off" && g.isClassicBoard && !g.isChallenge ? this.botDecision() : null;
        if (d && p.phase === PH_FALL && p.piece) {
          let moves = s.hints === "plan" && d.plan.length && d.plan[0] === d.move ? d.plan : [d.move];
          moves = moves.slice(0, 6);
          plan = planCells(p.board, moves.map((_, k) => g.m.pair(p.pair_idx + k)), moves);
        }
        const res: [string, string] | null = g.m.over
          ? g.ch.active
            ? [g.ch.won ? "COMPLETE!" : g.ch.reason.toUpperCase(), g.ch.won ? theme.GOOD : theme.WARN]
            : ["GAME OVER", theme.BAD]
          : null;
        drawField(ctx, this.geo, p, g.m.frame, {
          ghost: s.ghost, popGlow: s.pop_preview, preview: g.halted ? firstPopsDims(p.board, g.cols, g.vis) : null, glowFrame: this.clock, still: s.no_animations,
          popup: g.popup, result: res, pending: true, plan, countdown: g.countdown.text(),
        });
      }
    }
    if (!this.sideQueue && (this.lm.shown("queue") || this.lm.editing)) {
      const [ctx, w, h] = this.canvas(this.queueCv);
      this.slots = drawQueue(ctx, w, h, queue, edit);
    }
    this.renderUi();
    this.renderChallengeHud();
    this.renderInfo();
  }

  private onChallengeEnd(st: PuyoChallengeState) {
    const c = this.s.challenge;
    const meta = puyoChallengeMeta(c.id, c);
    const scope = puyoModifierScope(c, {
      cols: this.g.cols, rows: this.g.vis, colors: this.s.colors, first3: this.s.first3,
      target_points: this.s.target_points, fever: this.s.fever, fall_interval: this.s.fall_interval,
      no_animations: this.s.no_animations,
    });
    const p = this.g.p;
    let value = p.score;
    if (c.id === "chain_crucible") value = st.bestChain;
    else if (c.id === "pop_blitz") value = st.elapsedMs;
    else if (c.id === "chain_ladder") value = st.ladderCleared;
    else if (c.id === "garbage_gauntlet") value = c.target_garbage > 0 ? st.elapsedMs : st.garbageCleared;

    this.menuOpen = true;
    showRunSummary({
      title: puyoChallengeName(c),
      subtitle: `${this.g.cols}×${this.g.vis} Puyo Lab`,
      won: st.won,
      reason: st.reason,
      metric: meta.metric,
      value,
      elapsedMs: st.elapsedMs,
      stats: [
        ["Score", fmt(p.score)],
        ["Max Chain", `${p.max_chain}`],
        ["Pairs", `${p.moves}`],
        ["Blobs Popped", `${st.blobsPopped}`],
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
    const meta = puyoChallengeMeta(c.id, c);
    const scope = puyoModifierScope(c, {
      cols: g.cols, rows: g.vis, colors: this.s.colors, first3: this.s.first3,
      target_points: this.s.target_points, fever: this.s.fever, fall_interval: this.s.fall_interval,
      no_animations: this.s.no_animations,
    });
    const best = getBestEntry(scope.key);
    const isCountdown = !!meta.timed || (c.id === "chain_ladder" && c.ladder_style === "timed");
    const clockStr = isCountdown
      ? formatTimeMs(g.ch.remainingMs)
      : c.id === "chain_ladder"
        ? `${g.ch.ladderMovesLeft} pairs left`
        : formatTimeMs(g.ch.elapsedMs);
    const low = isCountdown && g.ch.remainingMs < 15000;
    const goal = g.challengeMetricText();
    const bestStr = best ? `Best: ${formatMetric(best.value, meta.metric)}` : "No record yet for these settings";
    const key = [puyoChallengeName(c), clockStr, goal, bestStr, g.ch.finished].join("|");
    if (this.chHud.dataset.sig === key) return;
    this.chHud.dataset.sig = key;
    this.chHud.innerHTML =
      `<div class="ch-hud-top"><span class="ch-hud-name">${puyoChallengeName(c)}</span>` +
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

  /** Toolbar and tool states (cheap DOM updates only when something changed). */
  private renderUi() {
    const g = this.g, s = this.s;
    const botReady = !!this.botDecision();
    const sig = [s.mode, g.canUndo(), g.canRedo(), g.halted, g.brush, g.editState, this.lm.editing, s.colors, this.botPending,
      botReady, !!this.bot, g.m.over, g.p.phase === PH_FALL, g.isChallenge, g.cols, g.vis].join("|");
    if (sig === this.uiSig) return;
    this.uiSig = sig;
    for (const [m, b] of this.modeBtns) {
      b.classList.toggle("on", m === s.mode);
      b.disabled = g.isChallenge && m !== "live";
    }
    this.undoBtn.disabled = !g.canUndo();
    this.redoBtn.disabled = !g.canRedo();
    this.nextBtn.style.display = g.halted ? "" : "none";
    for (const [c, b] of this.swatches) b.classList.toggle("on", c === g.brush);
    const running = g.editState === "running";
    this.editBtns.get("back")!.disabled = g.editState === "editing";
    this.editBtns.get("undo")!.disabled = !g.canUndo();
    this.editBtns.get("redo")!.disabled = !g.canRedo();
    this.botBtn.disabled = !this.bot || g.m.over;
    this.botBtn.classList.toggle("wait", this.botPending);
    (this.botBtn.lastChild as HTMLElement).textContent = !this.bot ? "Loading bot…" : this.botPending ? "Thinking…" : "Bot move";
    this.editBtns.get("run")!.classList.toggle("on", running && !g.editStep);
    this.editBtns.get("step")!.classList.toggle("on", running && g.editStep);
    document.body.dataset.mode = s.mode;
  }

  /** The bot's view of the position, for the info panel (empty when the bot is off). */
  private botLine(): string {
    if (!this.bot || !this.botWanted() || this.s.mode === "edit" || this.g.m.over) return "";
    const d = this.botDecision();
    const think = this.bot.thinking() && this.bot.key === this.posKey;
    const text = this.posKey ? this.bot.text() : "waiting for the next pair";
    const n = d ? this.bot.futures() : 0;
    const status = think ? ` <small>thinking${n ? ` · ${n.toLocaleString("en-US")} futures` : "…"}</small>` : "";
    return `<div class="i-bot"><b>Bot (${this.bot.label})</b> ${text}${status}</div>`;
  }

  private renderInfo() {
    if (!this.lm.shown("info") && !this.lm.editing) return;
    const g = this.g, s = this.s;
    const edit = s.mode === "edit";
    let title: string;
    let rep: ChainResult | Report | null;
    let live = -1;
    if (edit) {
      if (g.editState === "editing") {
        title = "Prediction";
        rep = this.predict().rep;
      } else {
        title = "Simulation";
        rep = g.editReport;
        if (rep && !(rep as Report).done && g.ep) live = g.ep.chain;
      }
    } else {
      title = "Last chain";
      rep = g.report;
      if (rep && !(rep as Report).done) live = g.p.chain;
    }
    const p = g.p;
    const isPc = this.lm.orient === "pc";
    const secBucket = Math.floor(g.playMs / 500);
    const sig = [s.mode, this.lm.orient, title, rep ? rep.score + ":" + rep.chain + ":" + rep.garbage : "-", live, p.score, p.max_chain,
      p.moves, p.sent, p.pending, p.all_clears, p.chains.length, g.totalBlobsPopped, isPc ? secBucket : 0, g.halted, g.m.over,
      g.editState, s.target_points, this.botLine()].join("|");
    if (sig === this.infoSig) return;
    this.infoSig = sig;

    let head = "";
    if (!edit) {
      const dimTag = !g.isClassicBoard ? ` · ${g.cols}×${g.vis}` : "";
      head += `<div class="i-score"><span>Score${dimTag}</span><b>${fmt(p.score)}</b></div>`;
    } else {
      head += `<div class="i-score edit"><span>${g.editState === "editing" ? `Editing ${g.cols}×${g.vis}` : g.editState === "running" ? "Running" : "Result"}</span></div>`;
    }
    this.infoHead.innerHTML = head;

    const shown = rep ? (live >= 0 ? rep.links.slice(0, live) : rep.links) : [];
    const lastLink = shown[shown.length - 1];
    let garbage = 0;
    let body = edit ? "" : this.botLine();
    body += `<div class="i-title">${title}</div>`;
    if (edit && g.editState === "running" && !g.editReport) {
      body += `<div class="i-none">${g.halted ? "Link 1 is next (glowing)." : "Starting…"}</div>`;
    } else if (!rep || !rep.links.length) {
      body += `<div class="i-none">${edit ? "Nothing pops." : "No chain yet."}</div>`;
    } else {
      garbage = lastLink ? lastLink.garbage : 0;
      const total = lastLink ? lastLink.total : 0;
      const doneAll = live < 0;
      body += `<div class="i-sum"><b>${shown.length}</b>-chain <span>${fmt(total)} pts</span>${doneAll ? "" : ` <small>so far…</small>`}</div>`;
      body += `<div class="i-garb">Garbage <b>${fmt(garbage)}</b>`;
      if (doneAll) body += ` <small>(${fmt(total + rep.leftoverBefore + rep.acBonus)} ÷ ${rep.target}, ${rep.leftover} left over)</small>`;
      body += `</div><div class="i-icons-slot"></div>`;
      const r = rep as Report;
      if (r.pendingBefore > 0 && doneAll) body += `<div class="i-note">Cancels ${fmt(r.offset)} of ${fmt(r.pendingBefore)} incoming</div>`;
      if (rep.acBonus) body += `<div class="i-note">All-clear bonus +${fmt(rep.acBonus)} pts</div>`;
      if (rep.allClear && doneAll) body += `<div class="i-note good">ALL CLEAR</div>`;
      body += `<table class="links"><tr><th>#</th><th>Pop</th><th class="det">CP</th><th class="det">CB</th><th class="det">GB</th>` +
        `<th class="comb">Bonus</th><th>Pts</th><th>Gb</th></tr>`;
      for (const l of rep.links) {
        const hidden = live >= 0 && l.n > live;
        if (hidden) continue;
        const groups = l.groups.map((gr) => `<span class="gc" style="color:${BLOB[gr.color]}">${gr.size}</span>`).join("+") +
          (l.garbageCleared ? `<span class="gc6">+${l.garbageCleared}</span>` : "");
        const cur = live >= 0 && l.n === live;
        body += `<tr class="${cur ? "cur" : ""}"><td>${l.n}</td><td>${groups}</td><td class="det">${l.cp}</td><td class="det">${l.cb}</td>` +
          `<td class="det">${l.gb}</td><td class="comb">${l.bonus}</td><td>${fmt(l.score)}</td><td>${fmt(l.garbage)}</td></tr>`;
      }
      body += `</table>`;
    }
    if (g.halted) body += `<div class="i-hint">Tap the board for the next link</div>`;
    if (!edit) {
      if (g.m.over && !g.ch.active) body += `<div class="i-hint bad">Game over: undo, edit the board, or start a new game from the menu</div>`;
      if (isPc) {
        const secs = Math.max(0.001, g.playMs / 1000);
        const pps = g.playMs >= 400 ? (p.moves / secs).toFixed(2) : "0.00";
        const big = p.chains.filter((c) => c >= 2);
        const avg = big.length ? (big.reduce((a, b) => a + b, 0) / big.length).toFixed(1) : "—";
        const tiles: [string, string, string?][] = [
          ["Max Chain", String(p.max_chain), p.max_chain >= 4 ? "warn" : ""],
          ["Avg (2+)", avg],
          ["Chains 2+", String(big.length)],
          ["Pairs", String(p.moves)],
          ["Pairs/s", pps],
          ["Time", formatTimeMs(g.playMs)],
          ["Popped", String(g.totalBlobsPopped)],
          ["Sent", fmt(p.sent)],
          ["All Clears", String(p.all_clears), p.all_clears > 0 ? "good" : ""],
        ];
        if (p.pending > 0) tiles.push(["Incoming", String(p.pending), "bad"]);
        body += `<div class="i-title">Statistics</div><div class="stat-grid">` +
          tiles.map(([k, v, cls]) => `<div class="stat-tile ${cls || ""}"><span>${k}</span><b>${v}</b></div>`).join("") +
          `</div>`;
        body += `<div class="kb-bar"><b>Keys:</b> A/D move · ←/→ rotate · S soft · W drop · U/Y undo/redo · Space/B bot · P live/paused · E edit · N next link · F2/R new game</div>`;
      } else {
        body += `<div class="i-stats"><span>Max chain <b>${p.max_chain}</b></span><span>Pairs <b>${p.moves}</b></span>` +
          `<span>Sent <b>${fmt(p.sent)}</b></span><span>All clears <b>${p.all_clears}</b></span>` +
          (p.pending ? `<span class="bad">Incoming <b>${p.pending}</b></span>` : "") + `</div>`;
      }
    } else if (g.editState === "editing") {
      body += `<div class="i-hint">${isPc ? "Click" : "Tap"} or drag on the board to paint; clicking a blob with its own colour erases it. Click the queue to recolour pairs.</div>`;
    }
    this.infoBody.innerHTML = body;
    // follow a chain while it plays
    if (live >= 0) this.infoBody.scrollTop = this.infoBody.scrollHeight;

    // garbage icons under the garbage line
    const slot = this.infoBody.querySelector(".i-icons-slot");
    const show = garbage > 0 && !!slot;
    if (slot) slot.append(this.iconCv);
    if (show) {
      const [ctx, w, h] = this.canvas(this.iconCv);
      const cell = Math.min(h / 0.9, w / 7);
      drawGarbageIndicator(ctx, { x: 0, y: (h - cell * 0.84) / 2, w: Math.min(w, cell * 7), h: cell * 0.84 }, garbage, 0, cell);
    }
  }
}
