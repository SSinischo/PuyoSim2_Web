/** Thinking jobs on workers and input-level control of pieces (port of chainbot/ai/controller.py and
 * chainbot/tetris/steer.py). AIs never teleport pieces: a Steer presses left/right/rotate/down like a player,
 * re-planning against the real piece mechanics every time it acts. */
import { AgentConfig, buildAgent } from "./agents";
import type { Agent } from "./base";
import { fallbackDecision } from "./base";
import { fallbackTDecision } from "../tetris/search";
import type { Obs, AnyDecision, TMove, Game } from "../types";
import type { Match, AnyPlayer } from "../puyo/engine";
import { PH_FALL, planInputs, fits } from "../puyo/engine";
import { planPath } from "../tetris/engine";
import * as pcore from "../puyo/core";
import * as tc from "../tetris/core";
import { MOVE_X, MOVE_ROT } from "../puyo/rules";

/** The web build searches 2-3x slower than the desktop's compiled threads: allow a bit more thinking time. */
export const WEB_THINK_SCALE = 1.5;

let jobSeq = 0;

export class ThinkJob {
  decision: AnyDecision | null = null;
  done = false;
  cancelled = false;
  error: string | null = null;
  elapsed = 0;
  readonly id = ++jobSeq;
  constructor(public owner: AgentProxy, public obs: Obs, public budgetMs: number, public deep = false) {}
  cancel() {
    if (this.done || this.cancelled) return;
    this.cancelled = true;
    this.owner.cancel(this);
  }
}

/** An agent living in a worker. Name, pace and game come from a local copy built from the same config. */
export class AgentProxy {
  name: string;
  kind: string;
  game: Game;
  think_ms: number;
  delay_frames: number;
  fast_delay_frames: number;
  private worker: Worker | null;
  private jobs = new Map<number, ThinkJob>();
  private local: Agent | null = null;

  constructor(public cfg: AgentConfig, seed: number, opener?: string) {
    const meta = buildAgent(cfg, seed);
    this.name = meta.name;
    this.kind = meta.kind;
    this.game = meta.game;
    this.think_ms = meta.think_ms;
    this.delay_frames = meta.delay_frames || 0;
    this.fast_delay_frames = meta.fast_delay_frames ?? this.delay_frames;
    try {
      this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (ev) => this.onMessage(ev.data);
      this.worker.onerror = () => this.failWorker();
      this.worker.postMessage({ t: "init", cfg, seed, opener });
    } catch {
      this.worker = null;
      this.local = meta;
      if (opener !== undefined && meta.set_opener) meta.set_opener(opener);
    }
  }

  private failWorker() {
    this.worker = null;
    for (const j of this.jobs.values()) this.finishFallback(j, "worker failed");
    this.jobs.clear();
  }

  private finishFallback(j: ThinkJob, why: string) {
    j.error = why;
    j.decision = j.decision || (j.obs.kind === "tetris" ? fallbackTDecision(j.obs, `fallback: ${why}`) : fallbackDecision(j.obs, `fallback: ${why}`));
    j.done = true;
  }

  private onMessage(m: any) {
    if (m.t !== "dec") return;
    const j = this.jobs.get(m.job);
    if (!j) return;
    if (m.d) j.decision = m.d;
    j.elapsed = m.elapsed / 1000;
    if (m.done) {
      j.done = true;
      j.error = m.error || null;
      this.jobs.delete(m.job);
    }
  }

  setOpener(choice: string) {
    if (this.worker) this.worker.postMessage({ t: "opener", choice });
    else if (this.local?.set_opener) this.local.set_opener(choice);
  }

  think(obs: Obs, budgetMs: number, deep = false): ThinkJob {
    const j = new ThinkJob(this, obs, budgetMs * WEB_THINK_SCALE, deep);
    if (this.worker) {
      this.jobs.set(j.id, j);
      this.worker.postMessage({ t: "think", job: j.id, obs, budget: j.budgetMs, deep });
    } else {
      // no workers: think synchronously within the budget
      try {
        const s = this.local!.start(obs, deep);
        const t = performance.now() + j.budgetMs;
        while (s.step() && performance.now() < t) {}
        j.decision = s.best();
        j.done = true;
      } catch (e: any) {
        this.finishFallback(j, String(e?.message || e));
      }
    }
    return j;
  }

  cancel(j: ThinkJob) {
    if (this.worker && this.jobs.has(j.id)) {
      this.worker.postMessage({ t: "cancel", job: j.id });
      this.jobs.delete(j.id);
    }
  }

  close() {
    this.worker?.terminate();
    this.worker = null;
    this.jobs.clear();
  }
}

/** Moves a Puyo pair to a target (column, rotation) with real inputs. */
export class Steer {
  target: [number, number] | null = null;
  cool = 0;
  failed = false;
  constructor(public interval = 3, public hardDrop = false, public softDrop = true) {
    this.interval = Math.max(1, interval);
  }
  setTarget(x: number, rot: number) {
    this.target = [x, rot];
    this.cool = 0;
    this.failed = false;
  }
  clear() {
    this.target = null;
  }
  update(player: AnyPlayer) {
    if (player.kind !== "puyo") return;
    const pc = player.piece;
    const inp = player.inp;
    if (pc === null || this.target === null || player.phase !== PH_FALL) return;
    const [tx, trot] = this.target;
    if (pc.x === tx && pc.rot === trot) {
      if (this.hardDrop && player.m.rules.hard_drop) inp.hard = true;
      else if (this.softDrop) inp.down = true;
      return;
    }
    this.cool--;
    if (this.cool > 0) return;
    const path = planInputs(player.board, pc.x, pc.y, pc.rot, tx, trot, pc.armed);
    if (path === null) {
      this.failed = true;
      this.target = [pc.x, pc.rot];
      return;
    }
    const act = path[0];
    if (act === "L") inp.left = true;
    else if (act === "R") inp.right = true;
    else if (act === "B") inp.cw = true;
    else inp.ccw = true;
    this.cool = this.interval;
  }
}

/** Steers a falling-block piece to a placement (hold, shifts, rotations, soft and hard drop). */
export class TSteer {
  target: TMove | null = null;
  cool = 0;
  failed = false;
  turn = -1;
  holdingDown = false;
  constructor(public interval = 2) {
    this.interval = Math.max(1, interval);
  }
  setTarget(mv: TMove) {
    this.target = mv;
    this.cool = 0;
    this.failed = false;
    this.turn = -1;
  }
  clear() {
    this.target = null;
  }
  update(player: AnyPlayer) {
    if (player.kind !== "tetris") return;
    const pc = player.piece;
    const inp = player.inp;
    const mv = this.target;
    if (pc === null || mv === null || player.phase !== PH_FALL) return;
    if (this.turn !== player.turn_id) this.turn = player.turn_id;
    if (mv.hold && !player.turn_held) {
      if (player.can_hold && player.rules.hold) {
        inp.hold = true;
        this.cool = this.interval;
        return;
      }
      this.failed = true;
    }
    this.cool--;
    if (this.cool > 0) {
      if (this.holdingDown) inp.down = true;
      return;
    }
    const flag = pc.rotated ? (pc.kick === 4 ? 2 : 1) : 0;
    let path = this.failed ? null : planPath(player.board, pc.type, pc.x, pc.y, pc.rot, [mv.x, mv.y, mv.rot, mv.spin],
      player.rules.tspin_minis, flag);
    if (path && path.length && pc.resets >= player.m.ttiming.move_resets - 2) path = null;
    this.holdingDown = false;
    if (path === null) {
      this.failed = true;
      inp.hard = player.rules.hard_drop;
      inp.down = !player.rules.hard_drop;
      return;
    }
    if (!path.length || (path.length === 1 && path[0] === "D")) {
      if (player.rules.hard_drop) inp.hard = true;
      else inp.down = true;
      return;
    }
    const act = path[0];
    if (act === "L") inp.left = true;
    else if (act === "R") inp.right = true;
    else if (act === "B") inp.cw = true;
    else if (act === "A") inp.ccw = true;
    else {
      inp.down = true;
      this.holdingDown = true;
      return;
    }
    this.cool = this.interval;
  }
}

/** Plays one side of a real-time match with an agent. */
export class AIController {
  steer: Steer | TSteer;
  turn = -1;
  job: ThinkJob | null = null;
  decision: AnyDecision | null = null;
  newDecision = false;
  constructor(public agent: AgentProxy, public idx: number, interval = 3, public thinkMs: number | null = null,
    public kind: Game = "puyo") {
    this.steer = kind === "tetris" ? new TSteer(interval) : new Steer(interval);
  }

  reset() {
    this.job?.cancel();
    this.job = null;
    this.turn = -1;
    this.steer.clear();
  }

  /** True while the piece should hover: still thinking and about to be hemmed in or to land. */
  wantsHold(m: Match): boolean {
    const p = m.players[this.idx];
    if (p.phase !== PH_FALL || p.piece === null || this.job === null || this.job.done) return false;
    if (p.kind === "tetris") {
      const pc = p.piece;
      return !tc.fits(p.board, pc.type, pc.rot, pc.x, pc.y - 1);
    }
    const pc = p.piece;
    pcore.getHeights(p.board, p.hs);
    let mx = 0;
    for (let i = 0; i < 6; i++) mx = Math.max(mx, p.hs[i]);
    return pc.y <= Math.max(mx + 1, 6) || !fits(p.board, pc.x, pc.y - 1, pc.rot);
  }

  update(m: Match) {
    const p = m.players[this.idx];
    p.inp.clear();
    if (p.phase !== PH_FALL || p.piece === null) return;
    if (p.turn_id !== this.turn) {
      this.turn = p.turn_id;
      this.job?.cancel();
      const budget = this.thinkMs !== null ? this.thinkMs : this.agent.think_ms || 150;
      this.job = this.agent.think(m.observe(this.idx), budget);
      this.steer.clear();
      this.decision = null;
    }
    if (this.kind === "tetris" && p.kind === "tetris") {
      let wait = this.agent.delay_frames || 0;
      const job = this.job;
      if (job && job.done && job.decision && (job.decision.extra || {}).fast) wait = Math.min(wait, this.agent.fast_delay_frames);
      wait += Math.trunc(m.ttiming.ai_delay);
      if (m.frame - p.spawn_frame < wait) return;
    }
    if (this.steer.target === null) {
      if (this.job === null || !this.job.done) return;
      const d = this.job.decision!;
      this.decision = d;
      this.newDecision = true;
      if (d.kind === "tetris") (this.steer as TSteer).setTarget(d.move);
      else (this.steer as Steer).setTarget(MOVE_X[d.move], MOVE_ROT[d.move]);
    }
    this.steer.update(p);
  }
}
