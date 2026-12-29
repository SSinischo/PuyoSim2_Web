/** User settings, persisted in the browser (port of chainbot/settings.py). Keys use KeyboardEvent.key names. */
import { Rules, Timing, defaultRules, defaultTiming, rulesFrom, timingFrom, withoutAnimations } from "./puyo/rules";
import { TetrisRules, TetrisTiming, defaultTetrisRules, defaultTetrisTiming, tetrisRulesFrom, tetrisTimingFrom, withoutTetrisAnimations } from "./tetris/rules";
import { storage } from "./util/storage";
import { loadNoAnimations } from "./util/animations";
import { crc32 } from "./util/rng";
import type { Game } from "./types";

export const CONTROLS: [string, string, string[]][] = [
  ["left", "Move left", ["a"]],
  ["right", "Move right", ["d"]],
  ["down", "Soft drop", ["s"]],
  ["cw", "Rotate clockwise", ["ArrowRight"]],
  ["ccw", "Rotate counter-clockwise", ["ArrowLeft"]],
  ["hard", "Instant drop (falling blocks; Puyo when enabled)", ["w"]],
  ["hold", "Hold piece (falling blocks)", ["Shift"]],
  ["hint", "Play the suggested move", [" "]],
  ["toggle_hints", "Hints on/off", ["h"]],
  ["toggle_plan", "Plan preview on/off", ["g"]],
  ["toggle_trigger", "Chain trigger view on/off", ["t"]],
  ["pause", "Pause / resume", ["p", "Escape"]],
  ["step", "Step (while paused)", ["n"]],
  ["undo", "Undo", ["Backspace", "u"]],
  ["new_game", "New game", ["F2", "r"]],
  ["faster", "Game speed up", ["+", "="]],
  ["slower", "Game speed down", ["-", "_"]],
  ["untimed", "Untimed mode (next game)", ["m"]],
  ["log_detail", "Cycle log detail", ["l"]],
  ["help", "Open the controls window", ["F1"]],
];
export const CONTROL_SLOTS = 2;
export const PLAY_ACTIONS = ["left", "right", "down", "cw", "ccw", "hard", "hold"];
/** Bumped when defaults change in a way saved settings should pick up once (see Settings.load). */
export const SETTINGS_VERSION = 2;
/** Actions whose default keys changed in version 2 (A/D move, Left/Right rotate, W/S drop, Shift hold, Space hint). */
const V2_KEY_ACTIONS = [...PLAY_ACTIONS, "hint"];

export const HUMAN = "human";
export const NOBODY = "none";
export const GAMES: Game[] = ["puyo", "tetris"];
export const GAME_LABELS: Record<string, string> = { puyo: "Puyo", tetris: "Tetris" };

export interface SettingsData {
  p1: string;
  p2: string;
  p1_game: Game;
  p2_game: Game;
  p1_opener: string;
  p2_opener: string;
  trules: TetrisRules;
  ttiming: TetrisTiming;
  t_hint_source: string;
  rules: Rules;
  timing: Timing;
  seed: string;
  speed: number;
  untimed: boolean;
  untimed_ai_moves: number;
  untimed_pop_moves: number | "full";
  hints: boolean;
  hint_source: string;
  hint_plan: boolean;
  hint_seconds: number;
  trigger_view: boolean;
  log_detail: number;
  save_replays: boolean;
  das_delay: number;
  das_repeat: number;
  controls: Record<string, string[]>;
  settings_version: number;
}

export function defaults(): SettingsData {
  return {
    p1: HUMAN,
    p2: "search:normal",
    p1_game: "puyo",
    p2_game: "puyo",
    p1_opener: "",
    p2_opener: "",
    trules: defaultTetrisRules(),
    ttiming: defaultTetrisTiming(),
    t_hint_source: "tsearch:strong",
    rules: defaultRules(),
    timing: defaultTiming(),
    seed: "",
    speed: 1.0,
    untimed: false,
    untimed_ai_moves: 1.0,
    untimed_pop_moves: 0.0,
    hints: false,
    hint_source: "search:strong",
    hint_plan: false,
    hint_seconds: 4.0,
    trigger_view: true,
    log_detail: 2,
    save_replays: true,
    das_delay: 8,
    das_repeat: 2,
    controls: Object.fromEntries(CONTROLS.map(([a, , keys]) => [a, [...keys]])),
    settings_version: SETTINGS_VERSION,
  };
}

export const SPEEDS = [0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 4.0, 8.0, 16.0];
export const UNTIMED_RATIOS: [number, string, string][] = [
  [0.25, "4:1", "4:1  (1 AI / 4 moves)"],
  [0.5, "2:1", "2:1  (1 AI / 2 moves)"],
  [1.0, "1:1", "1:1  (1 AI / move)"],
  [1.5, "2:3", "2:3  (3 AI / 2 moves)"],
  [2.0, "1:2", "1:2  (2 AI / move)"],
  [3.0, "1:3", "1:3  (3 AI / move)"],
  [4.0, "1:4", "1:4  (4 AI / move)"],
];
export const UNTIMED_POP_MODES: [number | "full", string][] = [
  [0.0, "None (0 / pop)"],
  [0.5, "0.5 / pop"],
  [1.0, "1 / pop"],
  [1.5, "1.5 / pop"],
  [2.0, "2 / pop"],
  [3.0, "3 / pop"],
  ["full", "Full speed while popping"],
];
export const FALLBACK_AI = "search:normal";
export const FALLBACK_TETRIS_AI = "tsearch:normal";
export const fallbackAi = (game: Game) => (game === "tetris" ? FALLBACK_TETRIS_AI : FALLBACK_AI);

export function untimedRatioTag(val: number): string {
  for (const [v, tag] of UNTIMED_RATIOS) if (Math.abs(val - v) < 1e-6) return tag;
  return `1:${val}`;
}

/** [(spec, game)] of the players of a game; empty seats dropped, at most one human. */
export function seatGames(p1: string, p2: string, g1: Game = "puyo", g2: Game = "puyo"): [string, Game][] {
  const ok = (g: Game) => (GAMES.includes(g) ? g : "puyo");
  let out: [string, Game][] = ([[p1, g1], [p2, g2]] as [string, Game][])
    .filter(([s]) => s && s !== NOBODY)
    .map(([s, g]) => [s, ok(g)]);
  if (!out.length) out = [[HUMAN, ok(g1)]];
  if (out.filter(([s]) => s === HUMAN).length > 1) out[1] = [fallbackAi(out[1][1]), out[1][1]];
  return out;
}

export function seats(p1: string, p2: string): string[] {
  return seatGames(p1, p2).map(([s]) => s);
}

/** Seat choices after the user set seat `changed`: two humans or two empty seats give way. */
export function fixSeats(p1: string, p2: string, changed: number): [string, string] {
  let mine = changed === 1 ? p1 : p2;
  let other = changed === 1 ? p2 : p1;
  if (mine === HUMAN && other === HUMAN) other = FALLBACK_AI;
  else if (mine === NOBODY && other === NOBODY) other = HUMAN;
  return changed === 1 ? [mine, other] : [other, mine];
}

function merge(base: any, over: any): any {
  const out: any = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (!(k in out)) continue;
    if (out[k] && typeof out[k] === "object" && !Array.isArray(out[k]) && v && typeof v === "object" && !Array.isArray(v))
      out[k] = merge(out[k], v);
    else out[k] = v;
  }
  return out;
}

export class Settings {
  d: SettingsData;
  listeners: (() => void)[] = [];
  constructor() {
    this.d = defaults();
    this.load();
  }
  load() {
    const raw = storage.get<any>("settings", null);
    this.d = raw ? merge(defaults(), raw) : defaults();
    this.d.controls = { ...defaults().controls, ...(raw?.controls || {}) };
    if (raw && !(Number(raw.settings_version) >= 2)) {
      // saved before version 2: take the new play keys and the hints / plan preview off by default
      const def = defaults();
      for (const a of V2_KEY_ACTIONS) this.d.controls[a] = [...def.controls[a]];
      const taken = new Set(V2_KEY_ACTIONS.flatMap((a) => def.controls[a]));
      for (const [a, keys] of Object.entries(this.d.controls))
        if (!V2_KEY_ACTIONS.includes(a)) this.d.controls[a] = keys.filter((k) => !taken.has(k.length === 1 ? k.toLowerCase() : k));
      this.d.hints = def.hints;
      this.d.hint_plan = def.hint_plan;
      this.d.settings_version = SETTINGS_VERSION;
      this.save();
    }
  }
  save() {
    storage.set("settings", this.d);
  }
  rules(): Rules {
    return rulesFrom(this.d.rules);
  }
  timing(): Timing {
    return timingFrom(this.d.timing);
  }
  trules(): TetrisRules {
    return tetrisRulesFrom(this.d.trules);
  }
  ttiming(): TetrisTiming {
    return tetrisTimingFrom(this.d.ttiming);
  }
  /** The timing a game is played with: the saved one, without its animations if those are off. timing() and ttiming()
   * are what the user set and what is saved. */
  gameTiming(): [Timing, TetrisTiming] {
    const t = this.timing(), tt = this.ttiming();
    return loadNoAnimations() ? [withoutAnimations(t), withoutTetrisAnimations(tt)] : [t, tt];
  }
  game(seat: number): Game {
    const g = (this.d as any)[`p${seat}_game`];
    return GAMES.includes(g) ? g : "puyo";
  }
  seatGames(): [string, Game][] {
    return seatGames(this.d.p1, this.d.p2, this.game(1), this.game(2));
  }
  opener(seat: number): string {
    return String((this.d as any)[`p${seat}_opener`] || "");
  }
  seed(): number | null {
    const s = String(this.d.seed || "").trim();
    if (!s) return null;
    if (/^-?\d+$/.test(s)) return Number(s);
    return crc32(s) & 0x7fffffff;
  }
}
