/** A running game without any drawing: the match, human input, AI controllers, hints, undo, pause/step,
 * untimed mode, the decision log and replay recording (port of chainbot/session.py). */
import { Match, PH_FALL, PH_POP, PH_DROP, AnyPlayer, Player } from "./puyo/engine";
import { findTrigger, Trigger } from "./ai/trigger";
import { AIController, AgentProxy, ThinkJob, Steer, TSteer } from "./ai/controller";
import { resolveSpec, specGame } from "./ai/agents";
import { Recorder } from "./replay";
import { Settings, HUMAN, NOBODY } from "./settings";
import { describeClear } from "./tetris/engine";
import { playerRows } from "./gamestats";
import { summary } from "./ai/base";
import { deepClone } from "./util/clone";
import { Inputs } from "./puyo/phases";
import { W, H, MOVE_X, MOVE_ROT } from "./puyo/rules";
import type { AnyDecision, Game, PuyoObs, TObs, TMove } from "./types";
import { randomSeed } from "./util/rng";
import { STILL_POPUP } from "./util/animations";
import { COUNTDOWN_FRAMES, GO_FRAMES, countdownStep } from "./util/countdown";

export type LogEntry = [number, number, number, string]; // frame, player (-1 = game), level, text

function puyoPopOrigin(board: Int8Array, mark: Int8Array): [number | null, number | null, number | null] {
  const counts = new Map<number, number>();
  const coords = new Map<number, [number, number][]>();
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      if (mark[x * H + y] === 1) {
        const c = board[x * H + y];
        if (c >= 1 && c <= 5) {
          counts.set(c, (counts.get(c) || 0) + 1);
          if (!coords.has(c)) coords.set(c, []);
          coords.get(c)!.push([x, y]);
        }
      }
    }
  }
  if (!counts.size) return [null, null, null];
  let primary = -1;
  for (const c of [...counts.keys()].sort((a, b) => a - b)) if (primary < 0 || counts.get(c)! > counts.get(primary)!) primary = c;
  const pts = coords.get(primary)!;
  return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length, primary];
}

/** Keyboard state -> per-frame inputs, with delayed auto-repeat for held left/right. */
export class HumanInput {
  held = new Set<string>();
  queue: string[] = [];
  dasDir: string | null = null;
  dasT = 0;
  constructor(public delay = 9, public repeat = 2) {
    this.repeat = Math.max(1, repeat);
  }
  press(action: string) {
    if (action === "left" || action === "right" || action === "down") this.held.add(action);
    if (action !== "down") this.queue.push(action);
  }
  release(action: string) {
    this.held.delete(action);
  }
  reset() {
    this.held.clear();
    this.queue = [];
    this.dasDir = null;
  }
  /** Fill the frame's inputs. Returns true if the player steered manually this frame. */
  apply(inp: Inputs, tetris: boolean): boolean {
    inp.clear();
    let manual = this.queue.length > 0;
    for (const a of this.queue) {
      if (a === "hold" && !tetris) continue;
      if (a in inp) (inp as any)[a] = true;
    }
    this.queue = [];
    const left = this.held.has("left"), right = this.held.has("right");
    const d = left && !right ? "left" : right && !left ? "right" : null;
    if (d !== this.dasDir) {
      this.dasDir = d;
      this.dasT = 0;
    } else if (d !== null) {
      this.dasT++;
      if (this.dasT >= this.delay && (this.dasT - this.delay) % this.repeat === 0) {
        (inp as any)[d] = true;
        manual = true;
      }
    }
    inp.down = this.held.has("down");
    return manual;
  }
}

function parsePopMoves(v: any): number | "full" {
  if (typeof v === "string" && v.trim().toLowerCase() === "full") return "full";
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

export class GameSession {
  match: Match;
  kinds: Game[];
  mode: string;
  human: number | null;
  untimed: boolean;
  untimedAiMoves: number;
  untimedPopMoves: number | "full";
  untimedAiBudget = 0;
  wasAiBusy = false;
  specs: string[] = [];
  ctrl: (AIController | null)[] = [];
  names: string[] = [];
  seatNo: number[];
  winHist: [number, number, number][][];
  countdownTotal: number;
  countdown: number;
  keys: HumanInput;
  auto: Steer | TSteer;
  humanTetris: boolean;
  autoPending = false;
  hintAgent: AgentProxy | null = null;
  hintJob: ThinkJob | null = null;
  undoStack: [Match, number][] = [];
  paused = false;
  stepping = false;
  stepSig = "";
  holding = false;
  log: LogEntry[] = [];
  logVersion = 0;
  analysis: (AnyDecision | null)[];
  trigger: (Trigger | null)[];
  popups: any[];
  noAnimations: boolean;
  private fxNow = 0; // display clock in frames; it also runs while an untimed game waits
  finished = false;
  result = "";
  replayKey: string | null = null;
  recorder: Recorder;
  onFinish: ((s: GameSession) => void) | null = null;

  constructor(public s: Settings, players?: string[], seed?: number | null, kinds?: Game[]) {
    let specs: string[];
    if (players && players.length) {
      specs = [...players];
      if (!kinds) kinds = specs.map((sp) => specGame(sp) || "puyo");
    } else {
      const sg = s.seatGames();
      specs = sg.map(([sp]) => sp);
      if (!kinds) kinds = sg.map(([, g]) => g);
    }
    this.kinds = [...kinds];
    const n = specs.length;
    this.mode = n === 2 ? "versus" : "solo";
    const [timing, ttiming] = s.gameTiming();
    this.noAnimations = timing.instant;
    this.match = new Match({ rules: s.rules(), timing, seed: seed === undefined ? s.seed() : seed, record_locks: true,
      kinds: this.kinds, trules: s.trules(), ttiming });
    this.human = specs.includes(HUMAN) ? specs.indexOf(HUMAN) : null;
    this.untimed = !!s.d.untimed && this.human !== null;
    this.untimedAiMoves = Math.max(0, Number(s.d.untimed_ai_moves) || 1);
    this.untimedPopMoves = parsePopMoves(s.d.untimed_pop_moves);
    if (players && players.length) this.seatNo = specs.map((_, i) => i + 1);
    else {
      this.seatNo = [1, 2].filter((k) => !["", NOBODY].includes((s.d as any)[`p${k}`])).slice(0, n);
      if (!this.seatNo.length) this.seatNo = [1];
      while (this.seatNo.length < n) this.seatNo.push(this.seatNo.length + 1);
    }
    this.winHist = specs.map(() => []);
    for (let i = 0; i < n; i++) {
      if (i === this.human) {
        this.specs.push(HUMAN);
        this.ctrl.push(null);
        this.names.push("You");
        this.match.players[i].gravity = !this.untimed;
      } else {
        const opener = this.kinds[i] === "tetris" ? this.openerChoice(i) : undefined;
        const agent = new AgentProxy(resolveSpec(specs[i], this.kinds[i]), randomSeed(), opener);
        this.specs.push(specs[i]);
        const interval = this.kinds[i] === "tetris" ? ttiming.ai_input_interval : timing.ai_input_interval;
        this.ctrl.push(new AIController(agent, i, interval, this.kinds[i], this.untimed));
        this.names.push(agent.name);
      }
    }
    this.countdownTotal = this.human !== null ? COUNTDOWN_FRAMES : 0;
    this.countdown = this.countdownTotal;
    this.humanTetris = this.human !== null && this.kinds[this.human] === "tetris";
    if (this.humanTetris) {
      this.keys = new HumanInput(ttiming.das, ttiming.arr);
      this.auto = new TSteer(2);
    } else {
      this.keys = new HumanInput(s.d.das_delay, s.d.das_repeat);
      this.auto = new Steer(2);
    }
    this.analysis = specs.map(() => null);
    this.trigger = specs.map(() => null);
    this.popups = specs.map(() => null);
    const info = specs.map((_, i) => i === this.human ? { kind: "human", name: "You", game: this.kinds[i] }
      : { kind: this.ctrl[i]!.agent.kind, name: this.ctrl[i]!.agent.name, bot_id: null, game: this.kinds[i] });
    this.recorder = new Recorder(this.match, info, this.mode);
  }

  movesBy(idx: number): number {
    return this.recorder.data.moves.filter((m: any) => m.p === idx).length;
  }

  // ------------------------------------------------------------------ controls
  press(action: string) {
    if (this.human !== null && !this.paused) this.keys.press(action);
  }
  release(action: string) {
    this.keys.release(action);
  }
  togglePause() {
    this.paused = !this.paused;
    this.stepping = false;
    this.keys.reset();
  }
  step() {
    if (!this.paused) this.paused = true;
    this.stepping = true;
    this.stepSig = this.sig();
  }
  private sig(): string {
    return this.match.players.map((p) => `${p.phase},${p.moves},${p.chain}`).join("|");
  }

  countdownText(): [string, number] | null {
    return countdownStep(this.countdown, this.countdownTotal ? this.match.frame : GO_FRAMES);
  }

  hintDecision(): AnyDecision | null {
    return this.hintJob !== null ? this.hintJob.decision : null;
  }
  hintSpec(): string {
    return this.humanTetris ? this.s.d.t_hint_source : this.s.d.hint_source;
  }
  private hintSource(): AgentProxy {
    if (this.hintAgent === null) {
      const game: Game = this.humanTetris ? "tetris" : "puyo";
      const opener = game === "tetris" ? this.openerChoice(this.human) : undefined;
      this.hintAgent = new AgentProxy(resolveSpec(this.hintSpec(), game), randomSeed(), opener);
    }
    return this.hintAgent;
  }
  private openerChoice(idx: number | null): string {
    return idx === null ? "" : this.s.opener(this.seatNo[idx]);
  }

  setOpener(idx: number, choice: string) {
    const c = this.ctrl[idx];
    if (c) c.agent.setOpener(choice);
    if (idx === this.human && this.hintAgent !== null) {
      this.hintAgent.setOpener(choice);
      if (this.s.d.hints) this.startHint();
    }
  }

  startHint() {
    if (this.human === null) return;
    const p = this.match.players[this.human];
    if (p.phase !== PH_FALL || p.piece === null) return;
    this.hintJob?.cancel();
    this.hintJob = this.hintSource().think(this.match.observe(this.human), this.s.d.hint_seconds * 1000, true);
  }

  setHints(on: boolean) {
    this.s.d.hints = on;
    if (on) this.startHint();
    else if (this.hintJob !== null && !this.autoPending) {
      this.hintJob.cancel();
      this.hintJob = null;
    }
  }

  /** Change the difficulty of an AI player during the game, from its next piece on. */
  setLevel(idx: number, spec: string) {
    const agent = this.ctrl[idx]?.agent;
    if (!agent) return;
    agent.setConfig(resolveSpec(spec, this.kinds[idx]));
    this.specs[idx] = spec;
    this.names[idx] = agent.name;
    this.recorder.data.players[idx].name = agent.name;
  }

  setHintSource(spec: string) {
    if (this.humanTetris) this.s.d.t_hint_source = spec;
    else this.s.d.hint_source = spec;
    this.hintAgent?.close();
    this.hintAgent = null;
    if (this.s.d.hints) this.startHint();
  }

  playHint() {
    if (this.human === null || this.match.over) return;
    if (this.hintJob === null) this.startHint();
    this.autoPending = true;
  }

  setUntimedAiMoves(v: number) {
    this.untimedAiMoves = Math.max(0, v);
  }
  setUntimedPopMoves(v: any) {
    this.untimedPopMoves = parsePopMoves(v);
  }

  private humanPopping(): boolean {
    if (!this.untimed || this.human === null || this.untimedPopMoves !== "full") return false;
    const hp = this.match.players[this.human];
    return hp.kind === "puyo" && (hp.phase === PH_POP || hp.phase === PH_DROP);
  }

  private aiBusy(): boolean {
    if (!this.untimed) return false;
    for (const c of this.ctrl) {
      if (c === null) continue;
      const p = this.match.players[c.idx];
      if (p.alive && (p.phase !== PH_FALL || this.untimedAiBudget >= 1 - 1e-9)) return true;
    }
    return false;
  }

  /** Go back to the start of the previous human turn (both boards are restored). */
  undo(): boolean {
    if (!this.undoStack.length) return false;
    if (this.undoStack.length >= 2) this.undoStack.pop();
    const [snap, budget] = this.undoStack[this.undoStack.length - 1];
    this.match = deepClone(snap);
    this.untimedAiBudget = budget;
    this.wasAiBusy = false;
    for (const c of this.ctrl) c?.reset();
    this.auto.clear();
    this.autoPending = false;
    this.keys.reset();
    this.recorder.truncate(this.match.frame);
    this.winHist = this.winHist.map((h) => h.filter((e) => e[0] <= this.match.frame));
    this.finished = false;
    this.result = "";
    this.popups = this.match.players.map(() => null);
    this.logLine(-1, 1, "undo");
    this.refreshTrigger();
    if (this.s.d.hints) this.startHint();
    return true;
  }

  // ------------------------------------------------------------------ frame loop
  update(frames: number) {
    if (this.paused && !this.stepping) return;
    for (let k = 0; k < Math.max(0, frames); k++) {
      if (!this.tick()) break;
      if (this.stepping && this.sig() !== this.stepSig) {
        this.stepping = false;
        break;
      }
    }
  }

  tick(): boolean {
    const m = this.match;
    if (m.over) return false;
    if (this.countdown > 0) {
      this.countdown--;
      this.keys.queue = [];
      return true;
    }
    this.holding = false;
    const humanPopping = this.humanPopping();
    const aiCanMove = !this.untimed || humanPopping || this.untimedAiBudget >= 1 - 1e-9;
    for (const c of this.ctrl) {
      if (c === null) continue;
      const p = m.players[c.idx];
      if (this.untimed && !aiCanMove && p.phase === PH_FALL) {
        p.gravity = false;
        p.inp.clear();
        continue;
      }
      const hold = c.wantsHold(m);
      p.gravity = !hold;
      this.holding = this.holding || hold;
      c.update(m);
      if (c.newDecision) {
        c.newDecision = false;
        this.onDecision(c.idx, c.decision!);
      }
    }
    const h = this.human;
    if (h !== null) {
      const p = m.players[h];
      const manual = this.keys.apply(p.inp, p.kind === "tetris");
      if (this.autoPending && this.hintJob !== null && this.hintJob.decision !== null && p.phase === PH_FALL) {
        const d = this.hintJob.decision;
        if (d.kind === "tetris") (this.auto as TSteer).setTarget(d.move);
        else (this.auto as Steer).setTarget(MOVE_X[d.move], MOVE_ROT[d.move]);
        this.autoPending = false;
      }
      if (this.auto.target !== null) {
        if (manual || p.phase !== PH_FALL) this.auto.clear();
        else {
          p.inp.clear();
          this.auto.update(p);
        }
      }
      const aiBusy = this.aiBusy();
      if (this.untimed && this.wasAiBusy && !aiBusy && p.phase === PH_FALL) {
        const top = this.undoStack[this.undoStack.length - 1];
        if (top && top[0].players[h].moves === p.moves) this.undoStack[this.undoStack.length - 1] = [deepClone(m), this.untimedAiBudget];
        if (this.s.d.hints && !this.autoPending && this.auto.target === null) this.startHint();
      }
      this.wasAiBusy = aiBusy;
      if (this.untimed && !aiBusy && p.phase === PH_FALL && !(p.inp.down || p.inp.hard)) {
        m.idleInputs(h);
        return true;
      }
    }
    m.tick();
    this.events();
    return true;
  }

  /** Without animations a popup is taken away after a moment, whatever the game's clock does. */
  advanceFx(frames: number) {
    this.fxNow += frames;
    if (this.noAnimations) this.popups = this.popups.map((pop) => (pop && this.fxNow - pop.shown < STILL_POPUP ? pop : null));
  }

  // ------------------------------------------------------------------ bookkeeping
  logLine(player: number, level: number, text: string) {
    this.log.push([this.match.frame, player, level, text]);
    if (this.log.length > 400) this.log.splice(0, this.log.length - 400);
    this.logVersion++;
  }

  private onDecision(idx: number, d: AnyDecision) {
    this.analysis[idx] = d;
    if (d.win !== null && d.win !== undefined) this.winHist[idx].push([this.match.frame, this.match.players[idx].moves, d.win]);
    const text = summary(d) + (d.note ? ` - ${d.note}` : "");
    this.logLine(idx, ["fire", "kill", "counter", "survive", "harass", "fallback"].includes(d.intent) ? 1 : 2, text);
    if (d.candidates && d.candidates.length) {
      this.logLine(idx, 3, "   candidates: " + d.candidates.map(([, val, lab]) =>
        `${lab} (${Math.abs(val) < 10 ? val.toFixed(2) : Math.round(val).toLocaleString("en-US")})`).join(", "));
    }
  }

  refreshTrigger() {
    const colors = this.match.rules.colors;
    this.match.players.forEach((p, i) => {
      this.trigger[i] = p.kind === "puyo" ? safeTrigger(p.board, colors) : null;
    });
  }

  private events() {
    const m = this.match;
    if (!m.events.length) return;
    const events = m.events;
    m.events = [];
    let humanSpawn = false;
    for (const [frame, idx, kind, data] of events) {
      if (kind === "lock") {
        if (this.untimed && this.human !== null) {
          if (idx === this.human) this.untimedAiBudget += this.untimedAiMoves;
          else {
            this.untimedAiBudget = Math.max(0, this.untimedAiBudget - 1);
            if (this.untimedAiBudget < 1e-9) this.untimedAiBudget = 0;
          }
        }
        const c = this.ctrl[idx];
        if (m.players[idx].kind === "tetris") {
          const [mv, obs] = data as [TMove, TObs];
          this.recorder.addTetris(idx, obs, mv, c ? c.decision : null);
        } else {
          const [x, rot, obs] = data as [number, number, PuyoObs];
          this.recorder.add(idx, obs, x, rot, c ? c.decision : null);
        }
      } else if (kind === "clear") {
        const text = describeClear(data);
        if (data.lines || data.spin) {
          this.popups[idx] = { lines: data.lines | 0, spin: data.spin | 0, b2b: !!data.b2b, combo: data.combo ?? -1, pc: !!data.pc, frame };
          const lvl = data.attack >= 2 || data.pc || data.spin ? 1 : 2;
          this.logLine(idx, lvl, text + (data.attack ? `: ${data.attack} line${data.attack !== 1 ? "s" : ""} of attack` : ""));
        }
      } else if (kind === "attack") {
        if (m.players[idx].kind === "tetris" && m.players.length === 2 && m.players[1 - idx].kind === "puyo")
          this.logLine(idx, 1, `attack sent: ${data} nuisance`);
      } else if (kind === "dead") {
        if (data) this.logLine(idx, 1, `topped out (${data})`);
      } else if (kind === "chain") {
        const [n] = data as [number, number];
        const pl = m.players[idx] as Player;
        // (without animations the chain is over by now: there is no popping group left to show it at)
        const [col, row, color] = this.noAnimations ? [null, null, null] : puyoPopOrigin(pl.board, pl.mark);
        this.popups[idx] = { text: n > 1 ? `${n}-chain!` : "1-chain", frame, chain: n, col, row, color };
        if (this.untimed && idx === this.human && typeof this.untimedPopMoves === "number") this.untimedAiBudget += this.untimedPopMoves;
      } else if (kind === "chain_end") {
        const [n, score, sent] = data as [number, number, number];
        this.logLine(idx, 1, `${n}-chain finished: ${score.toLocaleString("en-US")} pts, ${sent} garbage generated`);
      } else if (kind === "garbage") {
        const tetris = m.players[idx].kind === "tetris";
        const unit = tetris ? ` line${data !== 1 ? "s" : ""}` : "";
        this.logLine(idx, 1, `${data}${unit} garbage ${unit ? "rises" : "falls"}`);
      } else if (kind === "all_clear") {
        this.popups[idx] = { text: "ALL CLEAR", frame, col: null, row: null, color: null };
        this.logLine(idx, 1, "all clear");
      } else if (kind === "spawn") {
        this.trigger[idx] = m.players[idx].kind === "puyo" ? safeTrigger(m.players[idx].board, m.rules.colors) : null;
        if (idx === this.human) humanSpawn = true;
      } else if (kind === "over") {
        this.finish();
      }
    }
    for (const pop of this.popups) if (pop) pop.shown ??= this.fxNow;
    if (humanSpawn && !m.over) {
      this.undoStack.push([deepClone(m), this.untimedAiBudget]);
      if (this.undoStack.length > 60) this.undoStack.shift();
      this.auto.clear();
      if (this.s.d.hints || this.autoPending) this.startHint();
      else this.hintJob = null;
    }
  }

  private finish() {
    const m = this.match;
    this.finished = true;
    if (m.players.length === 1) {
      const p = m.players[0];
      this.result = p.kind === "tetris"
        ? `Game over - ${p.score.toLocaleString("en-US")} pts, ${p.lines} lines, attack ${p.chains.reduce((s, v) => s + v, 0)}, best combo ${p.max_chain}`
        : `Game over - ${p.score.toLocaleString("en-US")} pts, best chain ${p.max_chain}`;
    } else if (m.winner === -1) this.result = "Draw";
    else if (this.human !== null) this.result = m.winner === this.human ? "You win!" : "You lose";
    else this.result = `${this.names[m.winner!]} wins`;
    this.logLine(-1, 1, this.result);
    m.players.forEach((p: AnyPlayer, i) => {
      const r = playerRows(p, m.frame);
      const keys = p.kind === "tetris" ? ["Pieces", "Attack", "T-spins", "Tetrises", "Best combo"] : ["Pairs", "Chains (2+)", "Best chain", "Sent"];
      this.logLine(i, 1, "game stats: " + keys.filter((k) => k in r).map((k) => `${k.toLowerCase()} ${r[k]}`).join(", "));
    });
    this.recorder.finish(m);
    if (this.s.d.save_replays) {
      this.recorder.save(this.replayKey || undefined).then((k) => {
        if (k) this.replayKey = k;
        this.onFinish?.(this);
      }).catch((e) => this.logLine(-1, 1, `could not save replay: ${e}`));
    } else this.onFinish?.(this);
  }

  close() {
    for (const c of this.ctrl) {
      if (c) {
        c.reset();
        c.agent.close();
      }
    }
    this.hintJob?.cancel();
    this.hintAgent?.close();
  }
}

function safeTrigger(board: Int8Array, colors: number): Trigger | null {
  try {
    return findTrigger(board, colors);
  } catch {
    return null;
  }
}
