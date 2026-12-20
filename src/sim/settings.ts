/** Options of the mobile sim, stored in this browser. */
import { storage } from "../util/storage";

export type Mode = "live" | "paused" | "edit";

export interface SimSettings {
  mode: Mode;
  colors: number; // 3..5
  next_visible: number; // next pairs shown, 0..5
  target_points: number; // score per garbage
  fever: boolean; // Fever garbage rule instead of Tsu
  first3: number; // opening pairs limited to 3 colours
  chain_speed: number; // multiplier for chain animations; 0 = instant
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
}

export const DEFAULT_SETTINGS: SimSettings = {
  mode: "paused",
  colors: 4,
  next_visible: 2,
  target_points: 70,
  fever: false,
  first3: 2,
  chain_speed: 1,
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
};

const KEY = "sim:settings";

export function loadSettings(): SimSettings {
  const d = storage.get<Partial<SimSettings>>(KEY, {});
  const s: any = { ...DEFAULT_SETTINGS };
  for (const k of Object.keys(s)) if (d && (d as any)[k] !== undefined && typeof (d as any)[k] === typeof s[k]) s[k] = (d as any)[k];
  if (d && typeof d.seed === "number") s.seed = d.seed;
  if (!["live", "paused", "edit"].includes(s.mode)) s.mode = "paused";
  s.colors = Math.max(3, Math.min(5, Math.round(s.colors)));
  s.next_visible = Math.max(0, Math.min(5, Math.round(s.next_visible)));
  if (!["off", "move", "plan"].includes(s.hints)) s.hints = "off";
  if (!["extend", "asap"].includes(s.bot_fire)) s.bot_fire = "extend";
  return s;
}

export function saveSettings(s: SimSettings) {
  storage.set(KEY, s);
}
