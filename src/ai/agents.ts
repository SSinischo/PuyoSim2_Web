/** Player specs ("search:<preset>", "custom:<id>", "tsearch:<preset>", "tcustom:<id>") -> agent configs that
 * can be sent to a worker, and the agents built from them (session.make_agent). */
import { PRESETS, SIM_PRESETS, SearchAI } from "./search";
import { TPRESETS, TetrisSearchAI } from "../tetris/search";
import { Personality, PUYO_KIND, TETRIS_KIND, findPersonality, puyoAgent, tetrisAgent } from "./personality";
import type { Agent } from "./base";
import type { Game } from "../types";

export type AgentConfig =
  | { type: "search"; key: string }
  | { type: "custom"; p: Personality }
  | { type: "tsearch"; key: string }
  | { type: "tcustom"; p: Personality };

/** The config for a spec; unknown specs give the normal search AI of the game. */
export function resolveSpec(spec: string, game: Game = "puyo"): AgentConfig {
  const [kind, ...rest] = (spec || "").split(":");
  const arg = rest.join(":");
  if (kind === "custom") {
    const p = findPersonality(PUYO_KIND, arg);
    if (p && game === "puyo") return { type: "custom", p };
  }
  if (kind === "tcustom") {
    const p = findPersonality(TETRIS_KIND, arg);
    if (p && game === "tetris") return { type: "tcustom", p };
  }
  if (game === "tetris") return { type: "tsearch", key: kind === "tsearch" && arg in TPRESETS ? arg : "normal" };
  return { type: "search", key: kind === "search" && (arg in PRESETS || arg in SIM_PRESETS) ? arg : "normal" };
}

export function buildAgent(cfg: AgentConfig, seed?: number | null): Agent {
  switch (cfg.type) {
    case "custom":
      return puyoAgent(cfg.p, seed);
    case "tcustom":
      return tetrisAgent(cfg.p, seed);
    case "tsearch":
      return new TetrisSearchAI(TPRESETS[cfg.key] || TPRESETS.normal, seed);
    default:
      return new SearchAI(PRESETS[cfg.key] || SIM_PRESETS[cfg.key] || PRESETS.normal, seed);
  }
}

export function specGame(spec: string): Game | null {
  const kind = (spec || "").split(":")[0];
  if (kind === "tsearch" || kind === "tcustom") return "tetris";
  if (kind === "search" || kind === "custom") return "puyo";
  return null;
}

export function specLabel(spec: string): string {
  const [kind, ...rest] = (spec || "").split(":");
  const arg = rest.join(":");
  if (kind === "custom") {
    const p = findPersonality(PUYO_KIND, arg);
    return p ? `Custom AI (${p.name})` : "missing personality";
  }
  if (kind === "search" && arg in PRESETS) return `Search AI (${PRESETS[arg].label})`;
  if (kind === "tsearch") return arg in TPRESETS ? `Tetris AI (${TPRESETS[arg].label})` : "Tetris AI (Normal)";
  if (kind === "tcustom") {
    const p = findPersonality(TETRIS_KIND, arg);
    return p ? `Custom Tetris AI (${p.name})` : "missing personality";
  }
  return "Search AI (Normal)";
}
