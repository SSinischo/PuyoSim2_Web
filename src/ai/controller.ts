/** Thinking jobs on workers and input-level control of pieces (port of chainbot/ai/controller.py and
 * chainbot/tetris/steer.py). AIs never teleport pieces: a Steer presses left/right/rotate/down like a player,
 * re-planning against the real piece mechanics every time it acts. */
import type { AgentConfig } from "./agents";
import type { ThinkerIn, ThinkerOut } from "./thinker";
import { fallback } from "./base";
import type { Obs, AnyDecision, TMove, Game } from "../types";
import type { Match, AnyPlayer } from "../puyo/engine";
import { PH_FALL, planInputs, fits } from "../puyo/engine";
import { planPath } from "../tetris/engine";
import * as pcore from "../puyo/core";
import * as tc from "../tetris/core";
import { MOVE_X, MOVE_ROT } from "../puyo/rules";
import { randomSeed } from "../util/rng";

/** The desktop app searches on several threads, the web version on one: allow it a bit more time. */
export const WEB_THINK_SCALE = 1.5;

/** So long a Puyo AI thinks in a live game, at most (its pair falls slowly meanwhile). Any limit from 50 ms to the whole
 * search plays equally well on a fast PC, but where the search takes three times as long, Maximum with a limit of 150 ms beat
 * its whole search 146-26, and limits from 40 to 150 ms were about equal. */
const THINK_FRAMES = 6;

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

/** An AI living in a worker (or, where the browser cannot start one, in this page: thinker.ts). */
export class AgentProxy {
  readonly game: Game;
  readonly kind: string;
  name = "";
  think_ms = 0;
  delay_frames = 0; // Tetris: reaction time before it moves a new piece
  fast_delay_frames = 0; // ... to a placement it knew without searching
  private worker: Worker | null = null;
  private send: (m: ThinkerIn) => void = () => {};
  private setup: ThinkerIn[] = []; // the messages that make the AI what it is
  private jobs = new Map<number, ThinkJob>();
  private closed = false;

  constructor(cfg: AgentConfig, seed: number, opener?: string) {
    this.game = cfg.game;
    this.kind = cfg.game === "tetris" ? "tsearch" : "search";
    try {
      const w = (this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
      w.onmessage = (ev) => this.onMessage(ev.data);
      w.onerror = () => void this.thinkHere();
      this.send = (m) => w.postMessage(m);
    } catch {
      void this.thinkHere();
    }
    this.become(cfg, { t: "init", cfg, seed, opener });
  }

  private become(cfg: AgentConfig, m: ThinkerIn) {
    const p = cfg.preset;
    this.name = cfg.name;
    this.think_ms = p.think_ms;
    if ("delay" in p) {
      this.delay_frames = p.delay;
      this.fast_delay_frames = p.fast_delay >= 0 ? p.fast_delay : Math.max(2, Math.floor(p.delay / 3));
    }
    this.setup.push(m);
    this.send(m);
  }

  /** The worker did not start: think in the page. */
  private async thinkHere() {
    this.worker?.terminate();
    this.worker = null;
    this.send = () => {};
    try {
      const { Thinker } = await import("./thinker");
      const here = new Thinker((m) => this.onMessage(m));
      this.send = (m) => here.handle(m);
    } catch {
      // not even that: any legal move, so that the game goes on
      const error = "the AI could not be loaded: reload the page";
      this.send = (m) => {
        if (m.t === "think") this.onMessage({ job: m.job, d: fallback(m.obs, `fallback: ${error}`), done: true, error, elapsed: 0 });
      };
    }
    if (this.closed) return;
    for (const m of this.setup) this.send(m);
    for (const j of this.jobs.values()) this.submit(j);
  }

  private onMessage(m: ThinkerOut) {
    const j = this.jobs.get(m.job);
    if (!j) return;
    j.decision = m.d;
    j.elapsed = m.elapsed / 1000;
    j.error = m.error;
    if (m.done) {
      j.done = true;
      this.jobs.delete(m.job);
    }
  }

  setOpener(choice: string) {
    const m: ThinkerIn = { t: "opener", choice };
    this.setup.push(m);
    this.send(m);
  }

  /** Another difficulty (or player) from the next job on; it goes on with the opener it is building. */
  setConfig(cfg: AgentConfig) {
    this.become(cfg, { t: "level", cfg, seed: randomSeed() });
  }

  think(obs: Obs, budgetMs: number, deep = false): ThinkJob {
    const j = new ThinkJob(this, obs, budgetMs * WEB_THINK_SCALE, deep);
    this.jobs.set(j.id, j);
    this.submit(j);
    return j;
  }

  private submit(j: ThinkJob) {
    this.send({ t: "think", job: j.id, obs: j.obs, budget: j.budgetMs, deep: j.deep });
  }

  cancel(j: ThinkJob) {
    if (this.jobs.delete(j.id)) this.send({ t: "cancel", job: j.id });
  }

  close() {
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    this.send = () => {};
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
  private since = 0; // frame of the current piece's first update
  /** patient: a Puyo AI finishes its search, however long it takes (nobody is waiting: untimed mode). */
  constructor(public agent: AgentProxy, public idx: number, interval = 3, public kind: Game = "puyo", public patient = false) {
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
    if (p.phase !== PH_FALL || p.piece === null || this.job === null || this.job.done || this.decision) return false;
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
      this.job = this.agent.think(m.observe(this.idx), this.agent.think_ms);
      this.since = m.frame;
      this.steer.clear();
      this.decision = null;
    }
    if (this.kind === "tetris" && p.kind === "tetris") {
      let wait = this.agent.delay_frames;
      const job = this.job;
      if (job && job.done && job.decision && (job.decision.extra || {}).fast) wait = Math.min(wait, this.agent.fast_delay_frames);
      wait += Math.trunc(m.ttiming.ai_delay);
      if (m.frame - p.spawn_frame < wait) return;
    }
    if (this.steer.target === null) {
      // An AI that is still thinking plays the best move it has found: a Tetris AI now that its reaction time is over, a
      // Puyo AI after THINK_FRAMES
      const job = this.job;
      const late = this.kind === "tetris" || (!this.patient && m.frame - this.since >= THINK_FRAMES);
      if (!job?.decision || !(job.done || late)) return;
      job.cancel();
      const d = job.decision;
      this.decision = d;
      this.newDecision = true;
      if (d.kind === "tetris") (this.steer as TSteer).setTarget(d.move);
      else (this.steer as Steer).setTarget(MOVE_X[d.move], MOVE_ROT[d.move]);
    }
    this.steer.update(p);
  }
}
