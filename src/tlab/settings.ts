/** Options of Tetris Lab, stored in this browser. */
import { storage } from "../util/storage";
import { loadNoAnimations } from "../util/animations";
import { DEFAULT_TETRIS_CHALLENGE, TetrisChallengeConfig, TetrisChallengeId } from "../sim/challenges";

export const TLAB_BOT_STYLES: [string, string][] = [
  ["strong", "Strong (All-round)"],
  ["tspin", "T-Spin Specialist"],
  ["tetris", "Tetris Stacker"],
  ["pc", "Perfect-Clear Hunter"],
  ["fourwide", "4-Wide Combo"],
  ["openers", "Opener Master"],
];

export type TLabMode = "live" | "paused" | "edit" | "opener";

export interface TLabSettings {
  mode: TLabMode;
  next_count: number; // 1..6
  hold: boolean;
  randomizer: "bag" | "random";
  gravity: number; // frames per row in Live mode (1..120)
  soft_drop: number; // multiplier (1..40)
  lock_delay: number; // frames (10..120)
  move_resets: number; // max lock resets (0..30)
  das: number; // frames
  arr: number; // frames
  clear_speed: number; // multiplier for line clear delay; 0 = instant
  no_animations: boolean; // pops, clears, falls and the next piece take no time, in challenges too (shared with the VS page)
  tspin_minis: boolean;
  b2b_bonus: number;
  combo_table: "ppt" | "guideline" | "none";
  ghost: boolean;
  popups: boolean;
  tap_move: boolean;
  seed: number | null;
  hints: "off" | "move" | "plan";
  bot_button: boolean;
  bot_style: string; // one of TLAB_BOT_STYLES
  opener_target: string; // opener name from openbook.NAMES or "any"
  opener_guided: boolean; // show remaining opener slots on the board
  opener_smart_bag: boolean; // deal a guaranteed buildable opening bag for the target opener
  challenge: TetrisChallengeConfig;
}

export const DEFAULT_TLAB_SETTINGS: TLabSettings = {
  mode: "paused",
  next_count: 5,
  hold: true,
  randomizer: "bag",
  gravity: 36,
  soft_drop: 20,
  lock_delay: 30,
  move_resets: 15,
  das: 10,
  arr: 2,
  clear_speed: 1,
  no_animations: false,
  tspin_minis: true,
  b2b_bonus: 1,
  combo_table: "ppt",
  ghost: true,
  popups: true,
  tap_move: true,
  seed: null,
  hints: "off",
  bot_button: true,
  bot_style: "strong",
  opener_target: "TKI",
  opener_guided: true,
  opener_smart_bag: true,
  challenge: { ...DEFAULT_TETRIS_CHALLENGE },
};

const KEY = "tlab:settings";
const VALID_MODES: TLabMode[] = ["live", "paused", "edit", "opener"];
const VALID_CHALLENGES: TetrisChallengeId[] = [
  "free", "flash_sprint", "ultra_surge", "line_harvest", "cheese_carver", "spin_doctor", "combo_tower", "marathon_ascent",
];

export function loadTLabSettings(): TLabSettings {
  const d = storage.get<Partial<TLabSettings>>(KEY, {});
  const s: any = { ...DEFAULT_TLAB_SETTINGS, challenge: { ...DEFAULT_TETRIS_CHALLENGE } };
  for (const k of Object.keys(s)) {
    if (k === "challenge") continue;
    if (d && (d as any)[k] !== undefined && typeof (d as any)[k] === typeof s[k]) s[k] = (d as any)[k];
  }
  if (d && d.challenge && typeof d.challenge === "object") {
    s.challenge = { ...DEFAULT_TETRIS_CHALLENGE, ...d.challenge };
    if (!VALID_CHALLENGES.includes(s.challenge.id)) s.challenge.id = "free";
    s.challenge.time_limit = Math.max(15, Math.min(3600, Math.round(Number(s.challenge.time_limit) || 120)));
    s.challenge.target_lines = Math.max(0, Math.min(2000, Math.round(Number(s.challenge.target_lines) || 40)));
    s.challenge.cheese_height = Math.max(3, Math.min(12, Math.round(Number(s.challenge.cheese_height) || 6)));
  }
  if (d && typeof d.seed === "number") s.seed = d.seed;
  s.no_animations = loadNoAnimations();
  if (!VALID_MODES.includes(s.mode)) s.mode = "paused";
  s.next_count = Math.max(1, Math.min(6, Math.round(s.next_count)));
  s.gravity = Math.max(1, Math.min(120, Number(s.gravity) || 36));
  if (s.randomizer !== "bag" && s.randomizer !== "random") s.randomizer = "bag";
  if (!["ppt", "guideline", "none"].includes(s.combo_table)) s.combo_table = "ppt";
  if (!["off", "move", "plan"].includes(s.hints)) s.hints = "off";
  if (s.bot_style === "4wide") s.bot_style = "fourwide"; // (its name in settings saved before 2026-12-26)
  if (!TLAB_BOT_STYLES.some(([k]) => k === s.bot_style)) s.bot_style = "strong";
  return s;
}

export function saveTLabSettings(s: TLabSettings) {
  storage.set(KEY, s);
}
