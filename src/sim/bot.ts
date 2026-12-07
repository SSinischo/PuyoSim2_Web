/** The strongest search bot (Maximum's search as a solo builder: it never fires by choice) thinking in a background
 * worker about the position the player is looking at, continuously until the position changes. Used for hints, the
 * plan preview and the instant "Bot move". Loaded only when a bot feature is on. */
import { AgentProxy, ThinkJob, WEB_THINK_SCALE } from "../ai/controller";
import { resolveSpec } from "../ai/agents";
import { SIM_PRESETS } from "../ai/search";
import { randomSeed } from "../util/rng";
import type { Decision, Obs } from "../types";

export const BOT_PRESET = "solo";
/** No time limit: the search samples futures until the position changes (or its sample cap, about half an hour). */
const ENDLESS_MS = 60 * 60 * 1000;

export class SimBot {
  readonly label = "Maximum";
  /** A move is played once the search has run at least this long (the preset's own thinking time), or finished. */
  readonly minMs = SIM_PRESETS[BOT_PRESET].think_ms * WEB_THINK_SCALE;
  private agent: AgentProxy | null = null;
  job: ThinkJob | null = null;
  key = "";
  private started = 0;

  /** Think about a new position (key identifies it; the same key keeps the running search). */
  think(key: string, obs: () => Obs) {
    if (key === this.key) return;
    this.key = key;
    this.job?.cancel();
    if (!this.agent) this.agent = new AgentProxy(resolveSpec(`search:${BOT_PRESET}`, "puyo"), randomSeed());
    this.job = this.agent.think(obs(), ENDLESS_MS, true);
    this.started = performance.now();
  }

  stop() {
    this.job?.cancel();
    this.job = null;
    this.key = "";
  }

  close() {
    this.stop();
    this.agent?.close();
    this.agent = null;
  }

  decision(): Decision | null {
    const d = this.job?.decision;
    return d && d.kind === "puyo" ? d : null;
  }

  thinking(): boolean {
    return !!this.job && !this.job.done;
  }

  /** Good enough to play now. */
  ready(): boolean {
    return !!this.decision() && (!!this.job?.done || performance.now() - this.started >= this.minMs);
  }

  /** Sampled futures behind the current answer. */
  futures(): number {
    const d = this.decision();
    return d ? Math.max(0, d.work - 1) : 0;
  }

  text(): string {
    const d = this.decision();
    if (!d) return "";
    let t = d.intent === "build" ? "Building" : d.intent === "fire" ? "Fires" : d.intent[0].toUpperCase() + d.intent.slice(1);
    if (d.chain) t += ` · ${d.chain}-chain`;
    if (d.score) t += ` · ${d.score.toLocaleString("en-US")} pts`;
    return t;
  }
}
