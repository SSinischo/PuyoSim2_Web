/** One AI and its thinking jobs, worked on step by step (the desktop app's ThinkJob threads). It runs in a worker
 * (worker.ts), or in the page where a browser cannot start one. Messages in: init, level, opener, think, cancel; out: the
 * best decision so far, now and then and at the end of a job. */
import { SearchAI } from "./search";
import { TetrisSearchAI } from "../tetris/search";
import { Agent, fallback } from "./base";
import type { AgentConfig } from "./agents";
import { legalList } from "../puyo/core";
import { tLegalMoves } from "../tetris/engine";
import type { Obs, AnyDecision } from "../types";
import { tmoveKey } from "../types";

export type ThinkerIn =
  | { t: "init"; cfg: AgentConfig; seed: number; opener?: string }
  | { t: "level"; cfg: AgentConfig; seed: number }
  | { t: "opener"; choice: string }
  | { t: "think"; job: number; obs: Obs; budget: number; deep: boolean }
  | { t: "cancel"; job: number };
export interface ThinkerOut {
  job: number;
  d: AnyDecision;
  done: boolean;
  error: string | null;
  elapsed: number; // ms
}

/** How often a job reports while it goes on: about once a frame. */
const REPORT_MS = 16;

export function buildAgent(cfg: AgentConfig, seed?: number | null): Agent {
  const ai = cfg.game === "tetris" ? new TetrisSearchAI(cfg.preset, seed) : new SearchAI(cfg.preset, seed, cfg.weights);
  ai.name = cfg.name;
  return ai;
}

const ch = new MessageChannel();
let wake: (() => void)[] = [];
ch.port1.onmessage = () => {
  const all = wake;
  wake = [];
  for (const w of all) w();
};
/** Yield to the message loop (so cancel messages arrive) without the 4 ms setTimeout clamp. */
const yieldNow = () => new Promise<void>((r) => {
  wake.push(r);
  ch.port2.postMessage(0);
});

/** True if the engine accepts a decision for this position. */
function legality(obs: Obs): (d: AnyDecision) => boolean {
  const moves = new Set<string | number>(obs.kind === "tetris" ? tLegalMoves(obs).map(tmoveKey) : legalList(obs.board, obs.pairs[0]));
  return (d) => !moves.size || moves.has(d.kind === "tetris" ? tmoveKey(d.move) : d.move);
}

export class Thinker {
  private agent: Agent | null = null;
  private failure = "";
  private jobs = new Set<number>();

  constructor(private post: (m: ThinkerOut) => void) {}

  handle(m: ThinkerIn) {
    if (m.t === "init" || m.t === "level") {
      try {
        const next = buildAgent(m.cfg, m.seed);
        if (m.t === "init") next.set_opener?.(m.opener ?? "");
        else if (this.agent) next.succeed?.(this.agent);
        this.agent = next;
      } catch (e: any) {
        this.failure = `this browser cannot run the AI search, which needs Safari 16.4, Chrome 91 or Firefox 89 (${e?.message || e})`;
      }
    } else if (m.t === "opener") this.agent?.set_opener?.(m.choice);
    else if (m.t === "think") void this.think(m.job, m.obs, m.budget, m.deep);
    else this.jobs.delete(m.job);
  }

  private async think(job: number, obs: Obs, budget: number, deep: boolean) {
    this.jobs.add(job);
    const t0 = performance.now();
    let reported = -Infinity;
    let d: AnyDecision | null = null;
    let error: string | null = null;
    try {
      if (!this.agent) throw new Error(this.failure);
      const legal = legality(obs);
      const session = this.agent.start(obs, deep);
      for (;;) {
        const more = session.step();
        const t = performance.now();
        const last = !more || t - t0 >= budget;
        if (last || t - reported >= REPORT_MS) {
          const best = session.best();
          if (best && legal(best)) d = best;
          if (last) break;
          if (d) this.post({ job, d, done: false, error, elapsed: t - t0 });
          reported = t;
        }
        await yieldNow();
        if (!this.jobs.has(job)) return; // cancelled
      }
      if (!d) throw new Error("the search found no legal move");
    } catch (e: any) {
      error = String(e?.message || e);
      d = fallback(obs, `fallback after error: ${error}`);
    }
    this.jobs.delete(job);
    this.post({ job, d, done: true, error, elapsed: performance.now() - t0 });
  }
}
