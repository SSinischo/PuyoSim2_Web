/** Player specs: "search:6.5" and "search:aggressive:6.5" (a difficulty, optionally in a playing style), "search:strong"
 * (a named level), "custom:<id>" (a personality), and "tsearch:" / "tcustom:" for Tetris. This module turns them into data
 * a worker builds the AI from (thinker.ts), so that the page itself does not load the searches. */
import { PRESETS, Preset, SCALE, SIM_PRESETS } from "./presets";
import { TPRESETS, TPreset, TSCALE } from "../tetris/presets";
import { PUYO_KIND, TETRIS_KIND, findPersonality, puyoPreset, puyoWeights, tetrisPreset } from "./personality";
import type { Game } from "../types";

export type AgentConfig =
  | { game: "puyo"; name: string; preset: Preset; weights?: Float64Array }
  | { game: "tetris"; name: string; preset: TPreset };

const parts = (spec: string): [string, string] => {
  const [kind, ...rest] = (spec || "").split(":");
  return [kind, rest.join(":")];
};

export function specGame(spec: string): Game | null {
  const kind = parts(spec)[0];
  return kind === "tsearch" || kind === "tcustom" ? "tetris" : kind === "search" || kind === "custom" ? "puyo" : null;
}

/** "search:aggressive:6.5" -> ["search:aggressive:", 6.5]: an AI whose difficulty can be set, and the difficulty; the
 * first part plus a number is a spec again. null for every other player. */
export function splitLevel(spec: string): [string, number] | null {
  const [kind, arg] = parts(spec);
  const got = kind === "search" ? SCALE.split(arg) : kind === "tsearch" ? TSCALE.split(arg) : null;
  return got && [got[0] ? `${kind}:${got[0]}:` : `${kind}:`, got[1]];
}

/** What plays a spec; unknown specs give the normal search AI of the game. */
export function resolveSpec(spec: string, game: Game = "puyo"): AgentConfig {
  const [kind, arg] = parts(spec);
  const own = kind === "tcustom" || kind === "custom";
  if (game === "tetris") {
    const p = own ? findPersonality(TETRIS_KIND, arg) : null;
    if (p) return { game, name: `Custom Tetris AI (${p.name})`, preset: tetrisPreset(p) };
    const preset = (kind === "tsearch" && TSCALE.find(arg)) || TPRESETS.normal;
    return { game, name: `Tetris AI (${preset.label})`, preset };
  }
  const p = own ? findPersonality(PUYO_KIND, arg) : null;
  if (p) return { game, name: `Custom AI (${p.name})`, preset: puyoPreset(p), weights: puyoWeights(p) };
  const preset = (kind === "search" && (SCALE.find(arg) || SIM_PRESETS[arg])) || PRESETS.normal;
  return { game, name: `Search AI (${preset.label})`, preset };
}
