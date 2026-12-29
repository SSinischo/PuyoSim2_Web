/** Options of Puyo Lab, stored in this browser. */
import { storage } from "../util/storage";
import { loadNoAnimations } from "../util/animations";
import { clampBoardSize } from "./customPuyo";
import { DEFAULT_PUYO_CHALLENGE, PuyoChallengeConfig, PuyoChallengeId } from "./challenges";

export type Mode = "live" | "paused" | "edit";

export interface SimSettings {
  mode: Mode;
  cols: number; // 4..12 (Classic 6, Tiny Puyo 10)
  rows: number; // 6..20 visible rows (Classic 12, Tiny Puyo 18)
  colors: number; // 3..5
  next_visible: number; // next pairs shown, 0..5
  target_points: number; // score per garbage
  fever: boolean; // Fever garbage rule instead of Tsu
  first3: number; // opening pairs limited to 3 colours
  chain_speed: number; // multiplier for chain animations; 0 = instant
  no_animations: boolean; // pops, clears, falls and the next piece take no time, in challenges too (shared with the VS page)
  step_chains: boolean; // stop after every link until tapped (Live and Paused)
  fall_interval: number; // frames per row in Live mode
  das_delay: number; // frames before a held left/right repeats
  das_repeat: number; // frames between repeats
  ghost: boolean; // landing ghost under the falling pair
  pop_preview: boolean; // glow on blobs the falling pair would pop
  popups: boolean; // "3-chain!" text
  edit_preview: boolean; // glow on what pops first while editing
  tap_move: boolean; // tap a column to move the pair there (tap its column again to drop, Paused)
  seed: number | null; // fixed sequence seed, or null for a new one each game
  hints: string; // bot hints on the board: "off", "move" (next placement) or "plan" (its planned placements, numbered)
  bot_button: boolean; // show the "Bot move" button
  bot_fire: string; // when the bot fires: "extend" (builds as high as it can) or "asap" (fires its current chain at once)
  challenge: PuyoChallengeConfig;
}

export const DEFAULT_SETTINGS: SimSettings = {
  mode: "paused",
  cols: 6,
  rows: 12,
  colors: 4,
  next_visible: 2,
  target_points: 70,
  fever: false,
  first3: 2,
  chain_speed: 1,
  no_animations: false,
  step_chains: false,
  fall_interval: 16,
  das_delay: 8,
  das_repeat: 2,
  ghost: true,
  pop_preview: true,
  popups: true,
  edit_preview: true,
  tap_move: true,
  seed: null,
  hints: "off",
  bot_button: true,
  bot_fire: "extend",
  challenge: { ...DEFAULT_PUYO_CHALLENGE },
};

const KEY = "sim:settings";
const VALID_CHALLENGES: PuyoChallengeId[] = ["free", "score_rush", "chain_crucible", "pop_blitz", "chain_ladder", "fever_frenzy", "garbage_gauntlet"];

export function loadSettings(): SimSettings {
  const d = storage.get<Partial<SimSettings>>(KEY, {});
  const s: any = { ...DEFAULT_SETTINGS, challenge: { ...DEFAULT_PUYO_CHALLENGE } };
  for (const k of Object.keys(s)) {
    if (k === "challenge") continue;
    if (d && (d as any)[k] !== undefined && typeof (d as any)[k] === typeof s[k]) s[k] = (d as any)[k];
  }
  if (d && d.challenge && typeof d.challenge === "object") {
    s.challenge = { ...DEFAULT_PUYO_CHALLENGE, ...d.challenge };
    if (!VALID_CHALLENGES.includes(s.challenge.id)) s.challenge.id = "free";
    s.challenge.time_limit = Math.max(15, Math.min(3600, Math.round(Number(s.challenge.time_limit) || 120)));
    s.challenge.target_blobs = Math.max(20, Math.min(5000, Math.round(Number(s.challenge.target_blobs) || 150)));
    s.challenge.ladder_budget = Math.max(5, Math.min(600, Math.round(Number(s.challenge.ladder_budget) || 45)));
    if (s.challenge.ladder_style !== "timed" && s.challenge.ladder_style !== "pieces") s.challenge.ladder_style = "timed";
    if (!["gentle", "normal", "intense"].includes(s.challenge.intensity)) s.challenge.intensity = "normal";
    s.challenge.target_garbage = Math.max(0, Math.min(1000, Math.round(Number(s.challenge.target_garbage) || 0)));
  }
  if (d && typeof d.seed === "number") s.seed = d.seed;
  s.no_animations = loadNoAnimations();
  if (!["live", "paused", "edit"].includes(s.mode)) s.mode = "paused";
  [s.cols, s.rows] = clampBoardSize(s.cols, s.rows);
  s.colors = Math.max(3, Math.min(5, Math.round(s.colors)));
  s.next_visible = Math.max(0, Math.min(5, Math.round(s.next_visible)));
  if (!["off", "move", "plan"].includes(s.hints)) s.hints = "off";
  if (!["extend", "asap"].includes(s.bot_fire)) s.bot_fire = "extend";
  return s;
}

export function saveSettings(s: SimSettings) {
  storage.set(KEY, s);
}
