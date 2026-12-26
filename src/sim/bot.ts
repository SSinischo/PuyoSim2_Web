/** The strongest search bot (Maximum's search as a solo builder, ignoring garbage) thinking in a background
 * worker about the position the player is looking at, continuously until the position changes. Used for hints, the
 * plan preview and the instant "Bot move". Loaded only when a bot feature is on. */
import { AgentProxy, ThinkJob } from "../ai/controller";
import { resolveSpec } from "../ai/agents";
import { randomSeed } from "../util/rng";
import type { Decision, Obs } from "../types";

/** Search preset per "when to fire" choice: extend the chain as high as it can, or fire it as soon as it can. */
export const BOT_PRESETS: Record<string, string> = { extend: "solo", asap: "solo_asap" };
/** No time limit: the search samples futures until the position changes (or its sample cap, about half an hour). */
const ENDLESS_MS = 60 * 60 * 1000;

export class SimBot {
  readonly label = "Maximum";
  private agent: AgentProxy | null = null;
  job: ThinkJob | null = null;
  key = "";
  private preset = "";

  /** Think about a new position (key identifies it; the same key keeps the running search). style: a BOT_PRESETS key. */
  think(key: string, obs: () => Obs, style = "extend") {
    const preset = BOT_PRESETS[style] || BOT_PRESETS.extend;
    if (preset !== this.preset) {
      this.close();
      this.preset = preset;
    }
    if (key === this.key) return;
    this.key = key;
    this.job?.cancel();
    if (!this.agent) this.agent = new AgentProxy(resolveSpec(`search:${this.preset}`, "puyo"), randomSeed());
    this.job = this.agent.think(obs(), ENDLESS_MS, true);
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
    return d && d.kind === "puyo" && !this.job!.error ? d : null; // (after an error it is just any legal move)
  }

  thinking(): boolean {
    return !!this.job && !this.job.done;
  }

  /** Sampled futures behind the current answer. */
  futures(): number {
    const d = this.decision();
    return d ? Math.max(0, d.work - 1) : 0;
  }

  text(): string {
    const d = this.decision();
    if (!d) return this.job?.error ?? "";
    let t = d.intent === "build" ? "Building" : d.intent === "fire" ? "Fires" : d.intent[0].toUpperCase() + d.intent.slice(1);
    if (d.chain) t += ` · ${d.chain}-chain`;
    if (d.score) t += ` · ${d.score.toLocaleString("en-US")} pts`;
    return t;
  }
}
