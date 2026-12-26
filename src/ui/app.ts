/** Main window: tabs (Play, AI Personalities, Neural Bots, Replays), Settings and Controls (port of ui/app.py). */
import { Settings, HUMAN } from "../settings";
import { PlayPage } from "./play";
import { PersonalitiesTabs } from "./personalities";
import { ReplaysPage } from "./replays";
import { BotsPage } from "./bots";
import { showSettings } from "./settingsDialog";
import { showControls, normKey } from "./controls";
import { h, installTooltips, showHelp } from "./dom";
import type { PersonalityKind } from "../ai/personality";
import { storage } from "../util/storage";
import { PC_VIEW_KEY, isTablet } from "../util/device";

const ABOUT = `<p><b>PuyoSim2</b> is a trainer for 6x12 four-colour chain-battle puzzle play and a falling-block game with the
rules and timing of Puyo Puyo Tetris 2. The two games play each other: each seat plays Puyo or Tetris, against you or any
AI of either game.</p>
<p><b>Rules.</b> Pairs spawn in the third column, 4+ connected blobs pop, chains score by chain power + colour bonus +
group bonus, score converts to garbage at 70 points each, garbage can be offset, margin time, all-clear bonus and a
shared seeded pair sequence. Garbage follows Tsu rules by default (Settings switches to Fever rules).</p>
<p><b>Search AI.</b> Simulates every placement with the real rules kernel, searches the three visible pairs exactly, then
beam-searches several randomly sampled futures and averages them. A decision layer chooses between building, firing,
countering, killing and surviving, and checks the opponent's best answer before firing first. Its difficulty runs from
1 to 10 in even steps; personalities override any setting.</p>
<p><b>Tetris AI.</b> A beam search over the known pieces with a Cold-Clear-style evaluation, styles for T-spins,
Tetrises, 4-wide combos and perfect clears, and an opening book of named openers (TKI, DT Cannon, PCO, MKO...).</p>
<p><b>Training aids.</b> Hints (dashed ghosts, numbered with plan preview, improving while you wait), the chain trigger
view (the chain that is ready and how many of the next pairs would fire it), undo, pause and step, untimed mode.</p>
<p>The AIs think in background workers, so the game stays smooth; they need Safari 16.4, Chrome 91, Firefox 89 or newer.
Everything is stored in this browser: settings, personalities and replays.</p>`;

export class App {
  settings = new Settings();
  play: PlayPage;
  pers: PersonalitiesTabs;
  replays: ReplaysPage;
  bots: BotsPage;
  pages: HTMLDivElement[] = [];
  tabs: HTMLButtonElement[] = [];
  current = 0;
  ctrlBtn: HTMLButtonElement;
  modalOpen = 0;

  constructor(root: HTMLElement) {
    installTooltips();
    this.play = new PlayPage(this.settings, () => this.showControls());
    this.pers = new PersonalitiesTabs((kind, spec, watch) => this.playPersonality(kind, spec, watch), () => this.play.reloadChoices());
    this.replays = new ReplaysPage();
    this.bots = new BotsPage();
    const names = ["Play", "AI Personalities", "Neural Bots", "Replays"];
    const els = [this.play.el, this.pers.el, this.bots.el, this.replays.el];
    const tabbar = h("div", { class: "tabs" });
    names.forEach((n, i) => {
      const b = h("button", { class: "tab", onclick: () => this.showTab(i) }, n);
      this.tabs.push(b);
      tabbar.append(b);
      this.pages.push(h("div", { class: "page" }, els[i]));
    });
    this.ctrlBtn = h("button", { onclick: () => this.showControls(), tip: "See and change every key binding" }, "Controls");
    const top = h("div", { class: "topbar" }, h("div", { class: "brand" }, "PuyoSim", h("span", {}, "2")), tabbar, h("div", { class: "topbtns" },
      h("button", { onclick: () => this.showSettings(), tip: "Rules, timing, hints and recording" }, "Settings"), this.ctrlBtn,
      h("button", { onclick: () => showHelp("About PuyoSim2", ABOUT) }, "About"),
      h("button", { onclick: () => this.openLab("puyo"), tip: "Single-player Puyo Lab: Live/Paused/Edit, custom board sizes (Tiny Puyo), challenges, high scores and AI hints" }, "Puyo Lab"),
      h("button", { onclick: () => this.openLab("tetris"), tip: "Single-player Tetris Lab: Live/Paused/Edit, Opening Trainer, challenges, high scores and AI hints" }, "Tetris Lab")));
    root.append(top, ...this.pages);
    this.showTab(0);
    this.updateControlsButton();
    window.addEventListener("keydown", (e) => this.onKey(e, true));
    window.addEventListener("keyup", (e) => this.onKey(e, false));
  }

  /** Open Puyo Lab or Tetris Lab, keeping PC view if already in PC view on a tablet. */
  openLab(game: "puyo" | "tetris") {
    storage.set("lab:last-game", game);
    location.href = game === "tetris" ? "./tlab.html" : "./sim.html";
  }

  showTab(i: number) {
    this.current = i;
    this.pages.forEach((p, k) => p.classList.toggle("active", k === i));
    this.tabs.forEach((t, k) => t.classList.toggle("active", k === i));
    this.play.active = i === 0;
    if (i === 0) {
      this.play.last = performance.now();
      this.play.view.focus();
    } else this.play.pause();
    if (i === 3) this.replays.reload();
    if (i === 2) this.bots.refresh();
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    if (this.current !== 0 || document.querySelector(".modal-back")) return;
    const t = e.target as HTMLElement;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || (t.tagName === "SELECT" && down && /^Arrow/.test(e.key)))) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (down && e.repeat) {
      if (this.play.keymap.has(normKey(e.key))) e.preventDefault();
      return;
    }
    if (this.play.onKey(normKey(e.key), down)) {
      e.preventDefault();
      if (t && t.tagName === "SELECT") this.play.view.focus();
    }
  }

  showSettings() {
    const was = this.pauseHumanGame();
    showSettings(this.settings, () => {
      this.play.loadFromSettings();
      this.play.newGame();
    });
    void was;
  }

  showControls() {
    const was = this.pauseHumanGame();
    const s = this.play.session;
    showControls(this.settings, () => {
      this.play.reloadControls();
      this.updateControlsButton();
    }, () => {
      if (was && this.play.session === s && s?.paused) this.play.togglePause();
      this.play.view.focus();
    });
  }

  private pauseHumanGame(): boolean {
    const s = this.play.session;
    const running = !!s && !s.paused && s.human !== null && !s.match.over;
    if (running) this.play.togglePause();
    return running;
  }

  updateControlsButton() {
    this.ctrlBtn.textContent = "Controls" + this.play.keyHint("help");
  }

  /** "Play against it" / "Watch vs Strong" from the personalities page. */
  playPersonality(kind: PersonalityKind, spec: string, watch: boolean) {
    const s = this.settings;
    s.d.p1_game = kind.game;
    s.d.p2_game = kind.game;
    s.d.p1 = watch ? kind.watchSpec : HUMAN;
    s.d.p2 = spec;
    s.save();
    this.play.reloadChoices();
    this.play.loadFromSettings();
    this.play.newGame();
    this.showTab(0);
  }
}
