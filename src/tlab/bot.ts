/** Background Tetris search AI worker for Tetris Lab hints, plan preview and instant Bot move. */
import { AgentProxy, ThinkJob } from "../ai/controller";
import { resolveSpec } from "../ai/agents";
import { TPRESETS, moveLabel } from "../tetris/search";
import { randomSeed } from "../util/rng";
import type { TDecision, TObs } from "../types";

export const BOT_STYLES: [string, string][] = [
  ["strong", "Strong (All-round)"],
  ["tspin", "T-Spin Specialist"],
  ["tetris", "Tetris Stacker"],
  ["pc", "Perfect-Clear Hunter"],
  ["4wide", "4-Wide Combo"],
  ["openers", "Opener Master"],
];

const THINK_MS = 1800;

export class TLabBot {
  private agent: AgentProxy | null = null;
  job: ThinkJob | null = null;
  key = "";
  private style = "";
  private lastObs: TObs | null = null;

  get label(): string {
    return TPRESETS[this.style]?.label || "Strong";
  }

  think(key: string, obs: () => TObs, style = "strong") {
    if (style !== this.style) {
      this.close();
      this.style = style;
    }
    if (key === this.key) return;
    this.key = key;
    this.job?.cancel();
    if (!this.agent) this.agent = new AgentProxy(resolveSpec(`tsearch:${this.style}`, "tetris"), randomSeed());
    const o = obs();
    this.lastObs = o;
    this.job = this.agent.think(o, THINK_MS, true);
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

  decision(): TDecision | null {
    const d = this.job?.decision;
    return d && d.kind === "tetris" ? d : null;
  }

  thinking(): boolean {
    return !!this.job && !this.job.done;
  }

  text(): string {
    const d = this.decision();
    if (!d) return "";
    const mv = this.lastObs ? moveLabel(this.lastObs, d.move) : "";
    const parts = [d.intent[0].toUpperCase() + d.intent.slice(1)];
    if (mv) parts.push(mv);
    if (d.extra?.opener) parts.push(String(d.extra.opener));
    else if (d.note) parts.push(d.note);
    return parts.join(" · ");
  }
}
