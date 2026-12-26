/** The play screen: the boards, game controls, training aids, analysis, statistics and the decision log
 * (port of ui/play.py). */
import { GameSession } from "../session";
import { PH_FALL, Player } from "../puyo/engine";
import { H, VIS, MOVE_X, MOVE_ROT } from "../puyo/rules";
import { TetrisPlayer } from "../tetris/engine";
import {
  Settings, SPEEDS, UNTIMED_RATIOS, UNTIMED_POP_MODES, untimedRatioTag, PLAY_ACTIONS, HUMAN, NOBODY, GAMES, GAME_LABELS,
  seats, fixSeats, fallbackAi, defaults,
} from "../settings";
import { SCALE } from "../ai/presets";
import { TSCALE } from "../tetris/presets";
import { moveLabel, clearText } from "../tetris/decision";
import { PUYO_KIND, TETRIS_KIND, loadAll } from "../ai/personality";
import { specGame, splitLevel } from "../ai/agents";
import * as obook from "../tetris/openbook";
import { summary } from "../ai/base";
import { playerRows } from "../gamestats";
import type { AnyDecision, Game, TObs } from "../types";
import { theme, INTENT_COLOR, font, roundRect, textIn, rgba, linear, hexRgb, Rect } from "./draw";
import { drawPlayer, drawNextQueue, drawGarbageIndicator, drawNameHeader, drawScoreFooter, planCells, NEXT_PAIR_RIGHT } from "./board";
import { drawTetrisPlayer, drawTetrisSide, drawGauge, tplanCells, tetrisStatsLine, HOLD_LEFT, NEXT_RIGHT } from "./tboard";
import { h, section, select, setValue, optionValue, checkbox, setEnabled, escapeHtml, AutoCanvas } from "./dom";
import { PlayerPicker, levelChoices } from "./picker";
import { keyName, buildKeymap } from "./controls";

const GAME_HELP = `<p><b>Player 1 / Player 2.</b> First choose what the seat plays, <b>Puyo</b> (the chain puzzle) or <b>Tetris</b>
(falling blocks), then who plays it: you, any AI of that game, or None for a solo game. <b>Difficulty</b> sets how strong
a search AI plays, from 1 to 10; it can be changed during a game and counts from the AI's next piece. Every step is about
the same gain in strength, and the styles (Aggressive, T-spin...) have it too. Puyo and Tetris players can play each
other: Tetris attacks reach a Puyo field as nuisance and Puyo attacks reach a Tetris field as garbage lines. Only one seat
can be human (there is one keyboard); if you pick a combination that cannot be played, the other seat changes and says
so.</p>
<p>Keys (change them in Controls): A / D move, Left / Right rotate, S soft drop, W hard drop, Shift hold (falling blocks), Space plays the suggested move.</p>
<p><b>Speed</b> scales the whole game. <b>Untimed</b> stops your pieces from falling on their own, so the game waits for
you (it starts a new game). <b>Turn ratio</b> sets how many pieces the AI places per piece you place in untimed mode.
<b>On pop</b> sets how many extra moves the AI gets per Puyo chain pop, or lets it build at full speed while your puyos
are popping.</p>
<p><b>Pause</b>, then <b>Step</b> to advance one move at a time. <b>Undo</b> takes back your last placement (games with
a human only). Every key can be changed in Controls.</p>`;

const AIDS_HELP = `<p><b>Hints</b> show where the AI would place the current piece as a dashed outline — for you (from the
chosen hint AI, which keeps improving for a few seconds) and for any AI playing in the match.</p>
<p><b>Plan preview</b> also shows the AI's planned follow-up placements, numbered in order.</p>
<p><b>Chain trigger view</b> outlines the chain that is ready in your field and the blobs it still needs (marked +).
The line under the field gives the chain length, its score, the blobs it needs and how many of the equally likely
next pairs would fire it.</p>
<p><b>Play suggestion</b> places your piece where the hint shows.</p>
<p><b>Playing Tetris:</b> hints come from a Tetris AI; the dashed outline shows where it would put the piece (holding
first if the plan says so). The chain trigger view is for Puyo only.</p>`;

const ANALYSIS_HELP = `<p>What each AI player is doing right now, and the suggestion for you when hints are on.</p>
<p>The coloured first line is its intent: <b style='color:#5b9df5'>build</b> (grow a chain),
<b style='color:#f0b74a'>fire</b> or <b style='color:#f0b74a'>harass</b> (send garbage),
<b style='color:#4fc48a'>counter</b> (answer incoming garbage) and <b style='color:#ef6464'>kill</b> or
<b style='color:#ef6464'>survive</b>. Then the placement and the AI's own note on why.</p>
<p>The decision log below keeps a history; its detail level is set in the box above it.</p>`;

const STATS_HELP = `<p>Live statistics of the game, one column per player.</p>
<p><b>Tetris:</b> pieces placed and pieces per second; lines cleared; attack (lines sent against Tetris before
offsetting, per minute and per piece); T-spins; Tetrises; back-to-back clears; the best combo; perfect clears; garbage
sent (lines against Tetris, nuisance against Puyo) and received.</p>
<p><b>Puyo:</b> pairs placed and pairs per second; chains of two or more; the best and the average chain; all clears;
nuisance sent and received; score.</p>`;

/** [(spec, label)] for every AI of a game that can be a player or hint source; a spec ending in ":" still needs a
 * difficulty (PlayerPicker adds it). */
export function playerChoices(game: Game): [string, string][] {
  const [kind, name] = game === "tetris" ? [TETRIS_KIND, "Custom Tetris AI"] : [PUYO_KIND, "Custom AI"];
  return [...levelChoices(game), ...loadAll(kind).map((p) => [`${kind.spec}:${p.id}`, `${name} - ${p.name}`] as [string, string])];
}

export function seatChoices(game: Game): [string, string][] {
  return [[HUMAN, "Human (you)"], ...playerChoices(game), [NOBODY, "None (solo game)"]];
}

function patternText(extra: any): string | null {
  if (extra && extra.opener) {
    const name = String(extra.opener).replace(" (mirrored)", "");
    const [done, total] = extra.progress || [0, 0];
    return total ? `${name}  ${done}/${total}` : name;
  }
  return (extra && extra.pattern) || null;
}

export class PlayPage {
  el: HTMLDivElement;
  view: HTMLDivElement;
  canvas: AutoCanvas;
  session: GameSession | null = null;
  acc = 0;
  last = performance.now();
  keymap = new Map<string, string>();
  uiTick = 0;
  active = true;
  private logVersion = -1;
  private analysisHtml = "";
  private statsHtml = "";
  // widgets
  p1!: PlayerPicker; p2!: PlayerPicker; g1!: HTMLSelectElement; g2!: HTMLSelectElement;
  o1!: HTMLSelectElement; o2!: HTMLSelectElement; speed!: HTMLSelectElement; seatNote!: HTMLDivElement;
  untimed!: HTMLInputElement; untimedLab!: HTMLLabelElement; ratio!: HTMLSelectElement; ratioLab!: HTMLSpanElement;
  pop!: HTMLSelectElement; popLab!: HTMLSpanElement; btnNew!: HTMLButtonElement; btnPause!: HTMLButtonElement;
  btnStep!: HTMLButtonElement; btnUndo!: HTMLButtonElement; hints!: HTMLInputElement; hintsLab!: HTMLLabelElement;
  plan!: HTMLInputElement; planLab!: HTMLLabelElement; trigger!: HTMLInputElement; triggerLab!: HTMLLabelElement;
  hintSrc!: PlayerPicker; btnHint!: HTMLButtonElement; analysis!: HTMLDivElement; stats!: HTMLDivElement;
  detail!: HTMLSelectElement; logbox!: HTMLDivElement;

  constructor(public settings: Settings, public showControls: () => void) {
    this.view = h("div", { class: "view", tabindex: "0" });
    this.canvas = new AutoCanvas(this.view);
    const side = this.buildSide();
    this.el = h("div", { class: "play" }, this.view, side);
    this.reloadControls();
    this.reloadChoices();
    this.loadFromSettings();
    this.newGame();
    this.view.addEventListener("mousedown", () => this.view.focus());
    window.addEventListener("blur", () => this.session?.keys.reset());
    requestAnimationFrame(this.frame);
  }

  private buildSide(): HTMLDivElement {
    const s = this.settings;
    const g = section("Game", GAME_HELP, "Seats, speed and the game buttons");
    const mkGame = () => select(GAMES.map((x) => [x, GAME_LABELS[x]] as [any, string]));
    this.g1 = mkGame();
    this.g2 = mkGame();
    this.g1.onchange = () => this.onGame(1);
    this.g2.onchange = () => this.onGame(2);
    this.g1.dataset.tip = this.g2.dataset.tip = "What this seat plays: Puyo (chain puzzle) or Tetris (falling blocks).";
    this.o1 = select(obook.choiceItems());
    this.o2 = select(obook.choiceItems());
    this.o1.onchange = () => this.onOpener(1);
    this.o2.onchange = () => this.onOpener(2);
    this.o1.dataset.tip = this.o2.dataset.tip = "Tetris opener for this seat (TKI, DT Cannon, PCO, MKO...). Bot's choice: the AI's own. For a human seat, the hints follow it.";
    [this.p1, this.p2] = ([1, 2] as const).map((seat) => new PlayerPicker(
      "Human (you), any AI of the seat's game, or None for a solo game. Only one seat can be human.",
      () => this.onSeat(seat), () => this.onLevel(seat)));
    this.seatNote = h("div", { class: "note", style: { gridColumn: "1 / -1", display: "none" } });
    this.speed = select(SPEEDS.map((v) => [v, `${v}x`] as [any, string]), s.d.speed, (v) => this.setOpt("speed", v));
    this.speed.dataset.tip = "Game speed (keys + and - change it while playing)";
    [this.untimedLab, this.untimed] = checkbox("Untimed", s.d.untimed, (v) => this.setOpt("untimed", v, true),
      "Your pieces do not fall on their own: the game waits for you. Changing it starts a new game.");
    this.ratio = select(UNTIMED_RATIOS.map(([v, , l]) => [v, l] as [any, string]), s.d.untimed_ai_moves, (v) => {
      s.d.untimed_ai_moves = v;
      s.save();
      this.session?.setUntimedAiMoves(v);
    });
    this.pop = select(UNTIMED_POP_MODES.map(([v, l]) => [v, l] as [any, string]), s.d.untimed_pop_moves, (v) => {
      s.d.untimed_pop_moves = v;
      s.save();
      this.session?.setUntimedPopMoves(v);
    });
    this.ratioLab = h("span", {}, "Turn ratio");
    this.popLab = h("span", {}, "On pop");
    this.btnNew = h("button", { class: "primary", onclick: () => this.newGame() }, "New game");
    this.btnPause = h("button", { onclick: () => this.togglePause() }, "Pause");
    this.btnStep = h("button", { onclick: () => this.doStep() }, "Step");
    this.btnUndo = h("button", { onclick: () => this.doUndo() }, "Undo");
    const grid = h("div", { class: "grid" },
      h("span", {}, "Player 1"), h("div", { class: "row", style: { gridColumn: "2 / 4" } }, this.g1, this.o1), this.p1.el,
      h("span", {}, "Player 2"), h("div", { class: "row", style: { gridColumn: "2 / 4" } }, this.g2, this.o2), this.p2.el,
      this.seatNote,
      h("span", {}, "Speed"), h("div", { style: { gridColumn: "2 / 4", display: "grid" } }, this.speed),
      h("div", { style: { gridColumn: "1 / -1" } }, this.untimedLab),
      this.ratioLab, h("div", { style: { gridColumn: "2 / 4", display: "grid" } }, this.ratio),
      this.popLab, h("div", { style: { gridColumn: "2 / 4", display: "grid" } }, this.pop),
      h("div", { style: { gridColumn: "1 / -1", display: "grid" } }, this.btnNew),
      this.btnPause, this.btnStep, this.btnUndo);
    this.g1.style.width = this.g2.style.width = "96px";
    this.o1.classList.add("grow");
    this.o2.classList.add("grow");
    g.append(grid);

    const a = section("Training aids", AIDS_HELP, "What the hints and views show");
    [this.hintsLab, this.hints] = checkbox("Hints", s.d.hints, (v) => this.onHints(v), "Show where the AI would place the current piece (for you and for AIs)");
    [this.planLab, this.plan] = checkbox("Plan preview", s.d.hint_plan, (v) => this.setOpt("hint_plan", v), "Also show the AI's planned follow-up placements, numbered");
    [this.triggerLab, this.trigger] = checkbox("Chain trigger view", s.d.trigger_view, (v) => this.setOpt("trigger_view", v),
      "Outline the chain that is ready to fire and the blobs it still needs.");
    const onHintSrc = () => {
      s.d[this.hintKey()] = this.hintSrc.spec;
      s.save();
      this.session?.setHintSource(this.hintSrc.spec);
    };
    this.hintSrc = new PlayerPicker("Which AI the hints come from", onHintSrc, onHintSrc);
    this.btnHint = h("button", { onclick: () => this.doHint(), tip: "Place your piece where the hint shows" }, "Play suggestion");
    a.append(h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr" } },
      this.hintsLab, this.planLab, h("div", { style: { gridColumn: "1 / -1" } }, this.triggerLab),
      h("span", {}, "Hints from"), this.hintSrc.el, h("div", { style: { gridColumn: "1 / -1", display: "grid" } }, this.btnHint)));

    const an = section("Analysis", ANALYSIS_HELP, "What the analysis lines mean");
    this.analysis = h("div", { class: "analysis" });
    an.append(this.analysis);
    const st = section("Statistics", STATS_HELP, "What the statistics count");
    this.stats = h("div", { class: "stats" });
    st.append(this.stats);
    const lg = section("Decision log");
    this.detail = select([[0, "Off"], [1, "Key events"], [2, "Every decision"], [3, "Decisions + candidates"]], s.d.log_detail, (v) => {
      s.d.log_detail = v;
      s.save();
      this.logVersion = -1;
    });
    this.detail.style.width = "100%";
    this.detail.dataset.tip = "How much the log records (key L cycles through the levels)";
    this.logbox = h("div", { class: "log mono" });
    lg.append(this.detail, this.logbox);
    for (const w of [this.p1.el, this.p2.el, this.hintSrc.el, this.g1, this.g2, this.o1, this.o2, this.speed, this.ratio, this.pop, this.detail])
      w.addEventListener("change", () => this.view.focus());
    for (const b of [this.btnNew, this.btnPause, this.btnStep, this.btnUndo, this.btnHint]) b.addEventListener("mouseup", () => this.view.focus());
    return h("div", { class: "side" }, g, a, an, st, lg);
  }

  // ------------------------------------------------------------------ settings <-> widgets
  humanGame(): Game {
    const s = this.settings;
    for (const seat of [1, 2]) if ((s.d as any)[`p${seat}`] === HUMAN) return s.game(seat);
    return "puyo";
  }
  hintKey(): "t_hint_source" | "hint_source" {
    return this.humanGame() === "tetris" ? "t_hint_source" : "hint_source";
  }

  reloadChoices() {
    const s = this.settings;
    const hkey = this.hintKey();
    const hgame = this.humanGame();
    const dd = defaults() as any;
    for (const [picker, key, choices, game] of [[this.p1, "p1", seatChoices(s.game(1)), s.game(1)],
      [this.p2, "p2", seatChoices(s.game(2)), s.game(2)],
      [this.hintSrc, hkey, playerChoices(hgame), hgame]] as [PlayerPicker, string, [string, string][], Game][]) {
      picker.setChoices(choices);
      if (picker.show((s.d as any)[key])) continue;
      if (!picker.show(dd[key])) picker.show(fallbackAi(game));
      (s.d as any)[key] = picker.spec;
    }
  }

  loadFromSettings() {
    const s = this.settings;
    setValue(this.o1, s.opener(1)) || (this.o1.selectedIndex = 0);
    setValue(this.o2, s.opener(2)) || (this.o2.selectedIndex = 0);
    this.p1.show(s.d.p1);
    this.p2.show(s.d.p2);
    setValue(this.g1, s.game(1));
    setValue(this.g2, s.game(2));
    setValue(this.speed, s.d.speed);
    setValue(this.detail, s.d.log_detail);
    this.hintSrc.show(s.d[this.hintKey()]);
    setValue(this.ratio, Number(s.d.untimed_ai_moves)) || setValue(this.ratio, 1.0);
    setValue(this.pop, s.d.untimed_pop_moves) || (this.pop.selectedIndex = 0);
    this.untimed.checked = s.d.untimed;
    this.hints.checked = s.d.hints;
    this.plan.checked = s.d.hint_plan;
    this.trigger.checked = s.d.trigger_view;
    this.updateEnabled();
  }

  updateEnabled() {
    const s = this.settings;
    const st = seats(s.d.p1, s.d.p2);
    const human = st.includes(HUMAN);
    const hasAiOpp = human && st.length === 2;
    for (const w of [this.hintSrc.el, this.btnHint, this.btnUndo]) setEnabled(w, human);
    setEnabled(this.untimedLab, human);
    const ratioOn = hasAiOpp && s.d.untimed;
    setEnabled(this.ratio, ratioOn);
    this.ratioLab.style.opacity = ratioOn ? "1" : "0.45";
    const popOn = ratioOn && this.humanGame() === "puyo";
    setEnabled(this.pop, popOn);
    this.popLab.style.opacity = popOn ? "1" : "0.45";
    setEnabled(this.triggerLab, human && this.humanGame() === "puyo");
    this.o1.style.display = s.game(1) === "tetris" && s.d.p1 !== NOBODY ? "" : "none";
    this.o2.style.display = s.game(2) === "tetris" && s.d.p2 !== NOBODY ? "" : "none";
  }

  setOpt(key: string, value: any, restart = false) {
    (this.settings.d as any)[key] = value;
    this.settings.save();
    this.updateEnabled();
    if (restart) this.newGame();
  }

  onSeat(seat: number) {
    const s = this.settings;
    const want = (seat === 1 ? this.p1 : this.p2).spec;
    const oldOther = seat === 1 ? s.d.p2 : s.d.p1;
    const [p1, p2] = fixSeats(seat === 1 ? want : s.d.p1, seat === 2 ? want : s.d.p2, seat);
    s.d.p1 = p1;
    s.d.p2 = p2;
    s.save();
    this.reloadChoices();
    this.loadFromSettings();
    const changed = (seat === 1 ? p2 : p1) !== oldOther;
    const why = want === HUMAN ? "only one seat can be human (one keyboard)" : "a game needs a player";
    this.seatNote.textContent = changed ? `Player ${3 - seat} changed to ${(seat === 1 ? this.p2 : this.p1).label}: ${why}.` : "";
    this.seatNote.style.display = changed ? "" : "none";
    this.newGame();
  }

  /** A seat's difficulty changed: the game goes on, and the AI plays at it from its next piece. */
  onLevel(seat: 1 | 2) {
    const spec = this[`p${seat}`].spec;
    this.settings.d[`p${seat}`] = spec;
    this.settings.save();
    const s = this.session;
    if (s && s.seatNo.includes(seat)) s.setLevel(s.seatNo.indexOf(seat), spec);
  }

  /** A seat's game changed: its player list changes to that game's (an AI keeps its difficulty, and its style where the
   * other game's AI has it). */
  onGame(seat: number) {
    const s = this.settings;
    const game = optionValue(seat === 1 ? this.g1 : this.g2) as Game;
    if (game === s.game(seat)) return;
    (s.d as any)[`p${seat}_game`] = game;
    const cur = (s.d as any)[`p${seat}`];
    if (cur !== HUMAN && cur !== NOBODY && specGame(cur) !== game) {
      const [kind, scale] = game === "tetris" ? ["tsearch", TSCALE] : ["search", SCALE];
      const arg = cur.split(":").slice(1).join(":");
      const level = splitLevel(cur)?.[1];
      (s.d as any)[`p${seat}`] = scale.find(arg) ? `${kind}:${arg}` : level ? `${kind}:${level}` : fallbackAi(game);
    }
    s.save();
    this.reloadChoices();
    this.loadFromSettings();
    this.newGame();
  }

  onOpener(seat: number) {
    const v = optionValue(seat === 1 ? this.o1 : this.o2);
    (this.settings.d as any)[`p${seat}_opener`] = v;
    this.settings.save();
    const s = this.session;
    if (s && s.seatNo.includes(seat)) s.setOpener(s.seatNo.indexOf(seat), v);
  }

  onHints(v: boolean) {
    this.settings.d.hints = v;
    this.settings.save();
    this.session?.setHints(v);
  }

  // ------------------------------------------------------------------ actions
  newGame() {
    this.session?.close();
    this.session = new GameSession(this.settings);
    this.acc = 0;
    this.last = performance.now();
    this.logVersion = -1;
    this.logbox.textContent = "";
    this.updateKeyLabels();
    this.view.focus();
  }
  togglePause() {
    this.session?.togglePause();
    this.updateKeyLabels();
  }
  doStep() {
    this.session?.step();
    this.updateKeyLabels();
  }
  doUndo() {
    if (this.session && this.session.human !== null) this.session.undo();
  }
  doHint() {
    this.session?.playHint();
    this.view.focus();
  }
  changeSpeed(step: number) {
    const i = Math.max(0, Math.min(SPEEDS.length - 1, this.speed.selectedIndex + step));
    this.speed.selectedIndex = i;
    this.setOpt("speed", SPEEDS[i]);
  }

  firstKey(action: string): string {
    const keys = this.settings.d.controls[action] || [];
    return keys.length ? keyName(keys[0]) : "";
  }
  keyHint(action: string): string {
    const k = this.firstKey(action);
    const short: Record<string, string> = { Backspace: "Bksp", Enter: "Enter", Escape: "Esc" };
    return k ? `  (${short[k] || k})` : "";
  }
  updateKeyLabels() {
    const paused = !!this.session?.paused;
    this.btnNew.textContent = "New game" + this.keyHint("new_game");
    this.btnPause.textContent = (paused ? "Resume" : "Pause") + this.keyHint("pause");
    this.btnStep.textContent = "Step" + this.keyHint("step");
    this.btnUndo.textContent = "Undo" + this.keyHint("undo");
    (this.hintsLab.lastChild as HTMLElement).textContent = "Hints" + this.keyHint("toggle_hints");
    (this.planLab.lastChild as HTMLElement).textContent = "Plan preview" + this.keyHint("toggle_plan");
    (this.triggerLab.lastChild as HTMLElement).textContent = "Chain trigger view" + this.keyHint("toggle_trigger");
    (this.untimedLab.lastChild as HTMLElement).textContent = "Untimed" + this.keyHint("untimed");
    this.btnHint.textContent = "Play suggestion" + this.keyHint("hint");
  }
  reloadControls() {
    this.keymap = buildKeymap(this.settings.d.controls);
    this.session?.keys.reset();
    if (this.btnNew) this.updateKeyLabels();
  }

  /** A key went down or up while the play page is active. Returns true if it was handled. */
  onKey(key: string, down: boolean): boolean {
    const s = this.session;
    if (!s) return false;
    const action = this.keymap.get(key);
    if (!action) return false;
    if (PLAY_ACTIONS.includes(action)) {
      if (down) s.press(action);
      else s.release(action);
      return true;
    }
    if (!down) return true;
    switch (action) {
      case "hint": s.playHint(); break;
      case "toggle_hints": this.hints.checked = !this.hints.checked; this.onHints(this.hints.checked); break;
      case "toggle_plan": this.plan.checked = !this.plan.checked; this.setOpt("hint_plan", this.plan.checked); break;
      case "toggle_trigger": this.trigger.checked = !this.trigger.checked; this.setOpt("trigger_view", this.trigger.checked); break;
      case "pause": this.togglePause(); break;
      case "step": this.doStep(); break;
      case "undo": this.doUndo(); break;
      case "new_game": this.newGame(); break;
      case "faster": this.changeSpeed(1); break;
      case "slower": this.changeSpeed(-1); break;
      case "untimed": this.untimed.checked = !this.untimed.checked; this.setOpt("untimed", this.untimed.checked, true); break;
      case "log_detail":
        this.detail.selectedIndex = (this.detail.selectedIndex + 1) % 4;
        this.settings.d.log_detail = this.detail.selectedIndex;
        this.settings.save();
        this.logVersion = -1;
        break;
      case "help": this.showControls(); break;
      default: return false;
    }
    return true;
  }

  // ------------------------------------------------------------------ frame loop
  frame = (now: number) => {
    requestAnimationFrame(this.frame);
    const dt = Math.min(100, now - this.last);
    this.last = now;
    if (!this.session || !this.active) return;
    this.acc += (dt * 60) / 1000 * Number(this.settings.d.speed);
    const frames = Math.floor(this.acc);
    this.acc -= frames;
    if (frames) this.session.update(Math.min(frames, 600));
    this.paint();
    if (++this.uiTick % 6 === 0) this.refreshSide();
  };

  pause() {
    const s = this.session;
    if (s && !s.paused && s.human !== null && !s.match.over) this.togglePause();
  }

  // ------------------------------------------------------------------ painting (GameView.paintEvent)
  paint() {
    const ac = this.canvas;
    if (!ac.begin()) return;
    const p = ac.ctx, w = ac.w, hgt = ac.h;
    const s = this.session!;
    const m = s.match;
    const n = m.players.length;
    p.fillStyle = (() => {
      const g = p.createRadialGradient(w * 0.5, hgt * 0.42, 0, w * 0.5, hgt * 0.42, Math.max(w, hgt) * 0.72);
      g.addColorStop(0, "#151c29");
      g.addColorStop(1, theme.BG);
      return g;
    })();
    p.fillRect(0, 0, w, hgt);
    let outerL: number, outerR: number, centerBay = 0, totalU: number;
    const t0 = m.players[0].kind === "tetris";
    const t1 = n === 2 && m.players[1].kind === "tetris";
    if (n === 2) {
      outerL = t0 ? 2.45 : 0.4;
      outerR = t1 ? 2.45 : 0.4;
      centerBay = t0 && t1 ? 5.4 : t0 || t1 ? 5.0 : 4.6;
      totalU = outerL + 6 + centerBay + 6 + outerR;
    } else {
      outerL = t0 ? 2.45 : 0.4;
      outerR = t0 ? 3.2 : 3.4;
      totalU = outerL + 6 + outerR;
    }
    const unitsW = totalU + 0.8;
    const showSb = !!(m.rules.score_battle && n === 2);
    const vUnits = showSb ? 20.4 : 19.2;
    const cell = Math.max(11, Math.min(w / unitsW, hgt / vUnits));
    const top = (hgt - (vUnits - 0.4) * cell) / 2 + 3.15 * cell;
    const fieldW = 6 * cell;
    const left = (w - totalU * cell) / 2;
    const scoreY = Math.max(top + H * cell + 9, top + (H + 0.24) * cell);
    const subY = scoreY + 0.9 * cell;
    let xs: number[], nextX: number[], nextToward: number[], info: { x: number; w: number }, infoY: number;
    if (n === 2) {
      const x0 = left + outerL * cell;
      const x1 = x0 + fieldW + centerBay * cell;
      xs = [x0, x1];
      nextX = [x0 + fieldW + (t0 ? NEXT_RIGHT : NEXT_PAIR_RIGHT) * cell, t1 ? x1 + fieldW + NEXT_RIGHT * cell : x1 - 1.65 * cell];
      nextToward = [1, t1 ? 1 : -1];
      info = { x: x0 + fieldW + 0.45 * cell, w: (centerBay - 0.9) * cell };
    } else {
      const x0 = left + outerL * cell;
      xs = [x0];
      nextX = [x0 + fieldW + (t0 ? NEXT_RIGHT : 0.75) * cell];
      nextToward = [1];
      info = { x: x0 + fieldW + 0.45 * cell, w: (outerR - 0.55) * cell };
    }
    infoY = top + (t0 ? 8.5 : 6.5) * cell;
    let sbLeader: number | null = null;
    if (showSb) {
      const diff = m.players[0].score - m.players[1].score;
      sbLeader = diff > 0 ? 0 : diff < 0 ? 1 : null;
    }
    const st = this.settings.d;
    m.players.forEach((pl, i) => {
      const x0 = xs[i];
      const accent = sbLeader === i ? theme.ACCENT : null;
      const result = this.resultFor(i);
      if (pl.kind === "tetris") {
        this.paintTetris(p, i, pl, x0, top, cell, fieldW, nextX[i], scoreY, subY, accent, result);
        return;
      }
      let ghost = null;
      const trig = st.trigger_view && pl.phase === PH_FALL ? s.trigger[i] : null;
      if (st.hints && pl.phase === PH_FALL && pl.piece) {
        const d = i === s.human ? s.hintDecision() : s.ctrl[i]?.decision || null;
        if (d && d.kind === "puyo") {
          let moves = st.hint_plan && d.plan.length ? d.plan : [d.move];
          if (!moves.length || moves[0] !== d.move) moves = [d.move];
          const pairs = moves.map((_, k) => m.pair(pl.pair_idx + k));
          ghost = planCells(pl.board, pairs, moves);
        }
      }
      drawPlayer(p, x0, top, cell, pl, m.frame, { ghost, trigger: trig, popup: s.popups[i], result });
      drawNameHeader(p, x0, top - 3 * cell, fieldW, cell, s.names[i]);
      const d = i !== s.human ? s.analysis[i] : null;
      const ac2 = pl.all_clear ? (d ? "ALL CLEAR" : "ALL CLEAR BONUS") : "";
      this.drawAiStatus(p, x0, top - 1.96 * cell, fieldW, cell, d, ac2);
      drawGarbageIndicator(p, { x: x0, y: top - 1.05 * cell, w: fieldW, h: cell * 0.85 }, pl.pending, pl.incoming, cell);
      drawScoreFooter(p, x0, scoreY, fieldW, cell, pl.score, true, accent);
      if (trig) {
        p.fillStyle = theme.INK2;
        p.font = font(cell * 0.28);
        let text = `${trig.chain}-chain ${trig.score.toLocaleString("en-US")} pts - needs ${trig.need}`;
        if (trig.pair_types) text += ` - ${trig.outs}/${trig.pair_types} pairs`;
        textIn(p, { x: x0, y: subY, w: fieldW, h: cell * 0.85 }, text, "left", "top", true);
      }
      const k0 = pl.pair_idx + (pl.phase === PH_FALL && pl.piece ? 1 : 0);
      drawNextQueue(p, nextX[i], top, cell, [m.pair(k0), m.pair(k0 + 1)], nextToward[i]);
    });
    const cd = s.countdownText();
    if (cd) {
      const [text, prog] = cd;
      const go = text === "GO!";
      const scale = 1.3 - 0.3 * Math.min(1, prog * 4);
      const alpha = prog < 0.7 ? 1 : Math.max(0, 1 - (prog - 0.7) / 0.3);
      for (const x0 of xs) {
        const r = { x: x0, y: top + cell, w: fieldW, h: VIS * cell };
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
    }
    // centre HUD: clock and badges
    const secs = Math.floor(m.frame / 60);
    const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    const pillW = Math.min(info.w, 2.6 * cell), pillH = 0.92 * cell;
    const clockR = { x: info.x + info.w / 2 - pillW / 2, y: infoY, w: pillW, h: pillH };
    p.strokeStyle = "#283347";
    p.lineWidth = Math.max(1, cell * 0.04);
    p.fillStyle = "#121824";
    roundRect(p, clockR, pillH * 0.35);
    p.fill();
    p.stroke();
    p.fillStyle = theme.INK;
    p.font = font(cell * 0.54, true);
    textIn(p, clockR, clock, "center", "middle");
    const badges: [string, string][] = [];
    if (m.rules.score_battle) badges.push([`+${m.rules.score_battle_margin.toLocaleString("en-US")}\nTO WIN`, theme.ACCENT]);
    if (s.untimed) badges.push([n === 2 ? `UNTIMED\n${untimedRatioTag(s.untimedAiMoves)}` : "UNTIMED", theme.INK2]);
    if (s.paused) badges.push(["PAUSED", theme.WARN]);
    let y = clockR.y + clockR.h + 0.25 * cell;
    for (const [text, col] of badges) {
      const lines = text.split("\n").length;
      const bh = (0.42 * lines + 0.2) * cell;
      const br = { x: info.x, y, w: info.w, h: bh };
      const [r, g, b] = hexRgb(col);
      p.strokeStyle = `rgba(${r},${g},${b},0.43)`;
      p.lineWidth = 1;
      p.fillStyle = `rgba(${r},${g},${b},0.1)`;
      roundRect(p, br, cell * 0.22);
      p.fill();
      p.stroke();
      p.fillStyle = col;
      p.font = font(cell * 0.28, true);
      textIn(p, { x: br.x + 4, y: br.y + 2, w: br.w - 8, h: br.h - 4 }, text, "center", "middle", true);
      y += bh + 0.18 * cell;
    }
    let resultY = subY + 0.92 * cell;
    if (showSb) {
      const sbY = subY + 0.92 * cell;
      this.drawScoreBattleBar(p, xs[0], sbY, xs[1] + fieldW - xs[0], cell);
      resultY = sbY + 1.24 * cell;
    }
    if (m.over) {
      const key = this.firstKey("new_game");
      p.fillStyle = theme.INK;
      p.font = font(cell * 0.46, true);
      textIn(p, { x: 8, y: resultY, w: w - 16, h: cell * 0.9 }, s.result + (key ? `   ·   ${key} for a new game` : ""), "center", "middle", true);
    }
  }

  private resultFor(i: number): [string, string] | null {
    const m = this.session!.match;
    if (!m.over) return null;
    if (m.players.length === 1) return ["GAME OVER", theme.INK];
    if (m.winner === -1) return ["DRAW", theme.INK];
    return m.winner === i ? ["WIN", theme.GOOD] : ["LOSE", theme.BAD];
  }

  private paintTetris(p: CanvasRenderingContext2D, i: number, pl: TetrisPlayer, x0: number, top: number, cell: number,
    fieldW: number, nx: number, scoreY: number, subY: number, accent: string | null, result: [string, string] | null) {
    const s = this.session!, st = this.settings.d, m = s.match;
    let ghost = null, target = null;
    const d = i === s.human ? s.hintDecision() : s.ctrl[i]?.decision || null;
    const ex = d ? d.extra || {} : {};
    if (st.hints && pl.phase === PH_FALL && pl.piece && d && d.kind === "tetris") {
      let plan = st.hint_plan && d.plan.length ? d.plan : [d.move];
      const a = plan[0], b = d.move;
      if (!plan.length || !(a.hold === b.hold && a.x === b.x && a.y === b.y && a.rot === b.rot)) plan = [d.move];
      ghost = tplanCells(pl, plan);
      if (st.hint_plan) target = ex.target || null;
    }
    let chip = null;
    if ((i !== s.human || st.hints) && !m.over) {
      const last = d || i === s.human ? d : s.analysis[i];
      chip = patternText(last ? last.extra || {} : {});
    }
    drawTetrisPlayer(p, x0, top, cell, pl, m.frame, { ghost, popup: s.popups[i], result, target, chip });
    drawNameHeader(p, x0, top - 3 * cell, fieldW, cell, s.names[i]);
    this.drawAiStatus(p, x0, top - 1.96 * cell, fieldW, cell, i !== s.human ? s.analysis[i] : null, pl.b2b ? "B2B" : "");
    drawGarbageIndicator(p, { x: x0, y: top - 1.05 * cell, w: fieldW, h: cell * 0.85 }, pl.pending, pl.incoming, cell);
    drawScoreFooter(p, x0, scoreY, fieldW, cell, pl.score, true, accent);
    p.fillStyle = theme.INK2;
    p.font = font(cell * 0.28);
    textIn(p, { x: x0, y: subY, w: fieldW, h: cell * 0.85 }, tetrisStatsLine(pl), "left", "top", true);
    drawTetrisSide(p, nx, x0 - HOLD_LEFT * cell, top, cell, pl);
    const opp = m.opponent(pl);
    if (opp && opp.kind === "puyo" && pl.gauge > 0) {
      p.fillStyle = pl.gauge < 20 ? theme.GOOD : pl.gauge < 40 ? theme.WARN : theme.BAD;
      drawGauge(p, i === 0 ? x0 + fieldW + 0.22 * cell : x0 - 0.38 * cell, top, cell, pl.gauge);
    }
  }

  private fitFont(p: CanvasRenderingContext2D, texts: string[], maxW: number, basePx: number, minPx = 8, gap = 0) {
    let px = Math.max(minPx, basePx);
    while (px > minPx) {
      p.font = font(px, true);
      const total = texts.filter(Boolean).reduce((a, t) => a + p.measureText(t).width, 0) + (texts.filter(Boolean).length > 1 ? gap : 0);
      if (total <= maxW) return;
      px -= 0.5;
    }
    p.font = font(minPx, true);
  }

  private drawAiStatus(p: CanvasRenderingContext2D, x0: number, y: number, width: number, cell: number, d: AnyDecision | null, flag = "") {
    const rowH = cell * 0.44;
    const r1: Rect = { x: x0, y, w: width, h: rowH };
    const r2: Rect = { x: x0, y: y + rowH, w: width, h: rowH };
    const gap = cell * 0.25;
    let primary = "";
    let col = theme.INK2;
    if (d) {
      col = INTENT_COLOR[d.intent] || theme.INK2;
      primary = d.intent.toUpperCase();
      if (d.chain && d.kind === "puyo") primary += `  ${d.chain}-chain`;
      else if (d.kind === "tetris" && clearText(d)) primary += `  ${clearText(d)}`;
    }
    if (primary || flag) {
      this.fitFont(p, [primary, flag], width, cell * 0.32, Math.max(8, cell * 0.2), gap);
      if (primary) {
        p.fillStyle = col;
        textIn(p, r1, primary, "left", "middle");
      }
      if (flag) {
        p.fillStyle = theme.WARN;
        textIn(p, r1, flag, "right", "middle");
      }
    }
    if (!d) return;
    const leftVal = d.score ? `${d.score.toLocaleString("en-US")} pts` : "";
    const right: string[] = [];
    if (d.garbage && d.kind === "puyo") right.push(`${d.garbage.toLocaleString("en-US")} garbage`);
    else if (d.kind === "tetris" && d.attack) right.push(`${d.attack} line${d.attack !== 1 ? "s" : ""}`);
    if (d.win !== null && d.win !== undefined) right.push(`win ${Math.round(d.win * 100)}%`);
    const rightVal = right.join(" · ");
    if (leftVal || rightVal) {
      this.fitFont(p, [leftVal, rightVal], width, cell * 0.28, Math.max(8, cell * 0.19), gap);
      p.fillStyle = col;
      if (leftVal) textIn(p, r2, leftVal, "left", "middle");
      if (rightVal) textIn(p, r2, rightVal, "right", "middle");
    }
  }

  private drawScoreBattleBar(p: CanvasRenderingContext2D, xLeft: number, y: number, totalW: number, cell: number) {
    const s = this.session!, m = s.match;
    const margin = Math.max(1, m.rules.score_battle_margin);
    const diff = m.players[0].score - m.players[1].score;
    const frac = Math.min(1, Math.abs(diff) / margin);
    const pct = Math.round(frac * 100);
    let text: string, col: string;
    if (diff > 0) {
      text = `◀  ${s.names[0]} leads by +${diff.toLocaleString("en-US")} / ${margin.toLocaleString("en-US")} pts (${pct}%)`;
      col = frac >= 1 ? theme.GOOD : frac >= 0.75 ? theme.WARN : theme.ACCENT;
    } else if (diff < 0) {
      text = `${s.names[1]} leads by +${(-diff).toLocaleString("en-US")} / ${margin.toLocaleString("en-US")} pts (${pct}%)  ▶`;
      col = frac >= 1 ? theme.GOOD : frac >= 0.75 ? theme.WARN : theme.ACCENT;
    } else {
      text = `TIED  ·  0 / ${margin.toLocaleString("en-US")} pts to win`;
      col = theme.INK2;
    }
    this.fitFont(p, [text], totalW, cell * 0.34, Math.max(8, cell * 0.22));
    p.fillStyle = col;
    textIn(p, { x: xLeft, y, w: totalW, h: cell * 0.56 }, text, "center", "middle");
    const barH = cell * 0.5;
    const bar = { x: xLeft, y: y + cell * 0.6, w: totalW, h: barH };
    p.strokeStyle = "#2c374c";
    p.lineWidth = Math.max(1, cell * 0.035);
    p.fillStyle = "#111722";
    roundRect(p, bar, barH * 0.45);
    p.fill();
    p.stroke();
    const cx = bar.x + bar.w / 2;
    const half = bar.w / 2 - 2;
    const fw = half * frac;
    if (fw > 1) {
      const fr = diff > 0 ? { x: cx - fw, y: bar.y + 2, w: fw, h: barH - 4 } : { x: cx, y: bar.y + 2, w: fw, h: barH - 4 };
      p.fillStyle = diff > 0 ? linear(p, fr.x + fr.w, fr.y, fr.x, fr.y, [[0, rgba(col, 0.67)], [1, col]]) : linear(p, fr.x, fr.y, fr.x + fr.w, fr.y, [[0, rgba(col, 0.67)], [1, col]]);
      roundRect(p, fr, barH * 0.3);
      p.fill();
    }
    p.strokeStyle = theme.INK;
    p.lineWidth = Math.max(1.5, cell * 0.05);
    p.beginPath();
    p.moveTo(cx, bar.y - 2);
    p.lineTo(cx, bar.y + bar.h + 2);
    p.stroke();
  }

  // ------------------------------------------------------------------ side panel
  refreshSide() {
    const s = this.session!;
    const parts: string[] = [];
    s.match.players.forEach((pl, i) => {
      let d: AnyDecision | null;
      let head: string;
      if (i === s.human) {
        d = this.settings.d.hints ? s.hintDecision() : null;
        head = "Suggestion for you";
        if (d && s.hintJob) head += ` - ${s.hintJob.done ? "final" : "thinking"} (${d.work} pass${d.work !== 1 ? "es" : ""})`;
      } else {
        d = s.analysis[i];
        head = s.names[i];
      }
      let body: string;
      if (!d) body = `<span style="color:${theme.MUTED}">-</span>`;
      else {
        const col = INTENT_COLOR[d.intent] || theme.INK2;
        body = `<span style="color:${col}"><b>${escapeHtml(summary(d))}</b></span>`;
        if (d.kind === "tetris") {
          const job = i !== s.human ? s.ctrl[i]?.job : s.hintJob;
          body += "<br>" + (job ? escapeHtml(moveLabel(job.obs as TObs, d.move)) : `column ${d.move.x + 1}`);
        } else body += `<br>column ${MOVE_X[d.move] + 1}, rotation ${["up", "right", "down", "left"][MOVE_ROT[d.move]]}`;
        if (d.confidence !== null && d.confidence !== undefined) body += ` - instinct ${Math.round(d.confidence * 100)}%`;
        if (d.note) body += `<br><span style="color:${theme.INK2}">${escapeHtml(d.note)}</span>`;
      }
      parts.push(`<b>${escapeHtml(head)}</b><br>${body}`);
    });
    const html = parts.join("<br><br>");
    if (html !== this.analysisHtml) {
      this.analysisHtml = html;
      this.analysis.innerHTML = html;
    }
    const cols = s.match.players.map((p) => playerRows(p, s.match.frame));
    const labels: string[] = [];
    for (const c of cols) for (const k of Object.keys(c)) if (!labels.includes(k)) labels.push(k);
    const names = s.names.map((nm) => (nm.length <= 13 ? nm : nm.slice(0, 12) + "…"));
    const sh = `<table><tr><th></th>${names.map((nm) => `<th>${escapeHtml(nm)}</th>`).join("")}</tr>` +
      labels.map((lab) => `<tr><td>${lab}</td>${cols.map((c) => `<td>${c[lab] ?? ""}</td>`).join("")}</tr>`).join("") + "</table>";
    if (sh !== this.statsHtml) {
      this.statsHtml = sh;
      this.stats.innerHTML = sh;
    }
    if (s.logVersion !== this.logVersion) {
      this.logVersion = s.logVersion;
      const level = this.settings.d.log_detail;
      const lines: string[] = [];
      for (const [frame, player, lv, text] of s.log) {
        if (lv <= level) lines.push(`${String(Math.floor(frame / 60)).padStart(3)}s ${player < 0 ? "  " : `P${player + 1}`} ${text}`);
      }
      this.logbox.textContent = lines.slice(-200).join("\n");
      this.logbox.scrollTop = this.logbox.scrollHeight;
    }
  }
}
