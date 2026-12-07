/** The strongest search bot (the Maximum preset) thinking in a background worker about the position the player
 * is looking at, for hints, the plan preview and the instant "Bot move". Loaded only when a bot feature is on. */
import { AgentProxy, ThinkJob, WEB_THINK_SCALE } from "../ai/controller";
import { resolveSpec } from "../ai/agents";
import { PRESETS } from "../ai/search";
import { summary } from "../ai/base";
import { randomSeed } from "../util/rng";
import type { Decision, Obs } from "../types";

export const BOT_PRESET = "max";

export class SimBot {
  readonly label = PRESETS[BOT_PRESET].label;
  /** A move is played once the search has run at least this long (the preset's own thinking time), or finished. */
  readonly minMs = PRESETS[BOT_PRESET].think_ms * WEB_THINK_SCALE;
  private agent: AgentProxy | null = null;
  job: ThinkJob | null = null;
  key = "";
  private started = 0;

  /** Think about a new position (key identifies it; the same key keeps the running search). */
  think(key: string, obs: () => Obs, seconds: number) {
    if (key === this.key) return;
    this.key = key;
    this.job?.cancel();
    if (!this.agent) this.agent = new AgentProxy(resolveSpec(`search:${BOT_PRESET}`, "puyo"), randomSeed());
    // think() scales the budget for the browser; pass the time the user chose in real seconds
    this.job = this.agent.think(obs(), (Math.max(this.minMs, seconds * 1000)) / WEB_THINK_SCALE, true);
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

  text(): string {
    const d = this.decision();
    return d ? summary(d) : "";
  }
}
