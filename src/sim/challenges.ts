/** Challenge mode definitions and canonical modifier builders for Puyo Lab and Tetris Lab. */
import { MetricKind, canonicalKey, formatDuration } from "./highscores";

export type PuyoChallengeId =
  | "free"
  | "score_rush"
  | "chain_crucible"
  | "pop_blitz"
  | "chain_ladder"
  | "fever_frenzy"
  | "garbage_gauntlet";

export type TetrisChallengeId =
  | "free"
  | "flash_sprint"
  | "ultra_surge"
  | "line_harvest"
  | "cheese_carver"
  | "spin_doctor"
  | "combo_tower"
  | "marathon_ascent";

export interface ChallengeMeta<Id extends string> {
  id: Id;
  name: string;
  tagline: string;
  description: string;
  metric: MetricKind;
  lowerIsBetter: boolean;
  /** Whether the mode uses a countdown timer configured by time_limit. */
  timed?: boolean;
}

export interface PuyoChallengeConfig {
  id: PuyoChallengeId;
  time_limit: number; // seconds (Score Rush, Chain Crucible, Fever Frenzy)
  target_blobs: number; // Pop Blitz target coloured blobs popped
  ladder_style: "timed" | "pieces"; // Chain Ladder constraint
  ladder_budget: number; // initial seconds (timed) or pairs per rung (pieces)
  intensity: "gentle" | "normal" | "intense"; // Fever Frenzy nuisance trickle
  target_garbage: number; // Garbage Gauntlet target (0 = endless)
}

export const DEFAULT_PUYO_CHALLENGE: PuyoChallengeConfig = {
  id: "free",
  time_limit: 120,
  target_blobs: 150,
  ladder_style: "timed",
  ladder_budget: 45,
  intensity: "normal",
  target_garbage: 30,
};

export const PUYO_CHALLENGES: ChallengeMeta<PuyoChallengeId>[] = [
  {
    id: "free",
    name: "Free Play",
    tagline: "Sandbox, editor & bot",
    description: "Unrestricted Live, Paused and Edit modes with undo, chain breakdowns and bot hints.",
    metric: "score",
    lowerIsBetter: false,
  },
  {
    id: "score_rush",
    name: "Score Rush",
    tagline: "Timed high score",
    description: "Rack up the highest total score before the clock hits zero.",
    metric: "score",
    lowerIsBetter: false,
    timed: true,
  },
  {
    id: "chain_crucible",
    name: "Chain Crucible",
    tagline: "Biggest single chain",
    description: "Build and fire the largest single chain before time runs out (ties break on chain score).",
    metric: "chain",
    lowerIsBetter: false,
    timed: true,
  },
  {
    id: "pop_blitz",
    name: "Pop Blitz",
    tagline: "Fastest blob sprint",
    description: "Race the clock to pop the target number of coloured blobs as fast as you can.",
    metric: "time_ms",
    lowerIsBetter: true,
  },
  {
    id: "chain_ladder",
    name: "Chain Ladder",
    tagline: "Climb 1 → 2 → 3 → …",
    description: "Fire a 1-chain, then a 2-chain, then a 3-chain and keep climbing! Each rung grants extra time or fresh pairs.",
    metric: "rung",
    lowerIsBetter: false,
  },
  {
    id: "fever_frenzy",
    name: "Fever Frenzy",
    tagline: "Survive nuisance rain",
    description: "Nuisance trickles in periodically — offset with big chains and survive to maximize your score before time expires.",
    metric: "score",
    lowerIsBetter: false,
    timed: true,
  },
  {
    id: "garbage_gauntlet",
    name: "Garbage Gauntlet",
    tagline: "Dig through nuisance",
    description: "Carve through layers of nuisance blobs. Fixed target races for fastest time; Endless scores total garbage cleared.",
    metric: "time_ms",
    lowerIsBetter: true,
  },
];

export interface TetrisChallengeConfig {
  id: TetrisChallengeId;
  time_limit: number; // seconds (Ultra Surge, Line Harvest, Spin Doctor, Combo Tower)
  target_lines: number; // 40-Line Flash, Cheese Carver, Marathon Ascent (0 = endless for Marathon)
  cheese_height: number; // active garbage height maintained in Cheese Carver (4..10)
}

export const DEFAULT_TETRIS_CHALLENGE: TetrisChallengeConfig = {
  id: "free",
  time_limit: 120,
  target_lines: 40,
  cheese_height: 6,
};

export const TETRIS_CHALLENGES: ChallengeMeta<TetrisChallengeId>[] = [
  {
    id: "free",
    name: "Free Play",
    tagline: "Sandbox, editor & opener trainer",
    description: "Unrestricted Live, Paused, Edit and Opening Trainer modes with undo and Tetris AI hints.",
    metric: "score",
    lowerIsBetter: false,
  },
  {
    id: "flash_sprint",
    name: "40-Line Flash",
    tagline: "Fastest line sprint",
    description: "Clear the target number of lines (20, 40, 100 or custom) as fast as possible.",
    metric: "time_ms",
    lowerIsBetter: true,
  },
  {
    id: "ultra_surge",
    name: "Ultra Surge",
    tagline: "Timed score attack",
    description: "Score as many points as possible before the countdown ends.",
    metric: "score",
    lowerIsBetter: false,
    timed: true,
  },
  {
    id: "line_harvest",
    name: "Line Harvest",
    tagline: "Most lines on the clock",
    description: "Clear as many lines as you can before time runs out.",
    metric: "lines",
    lowerIsBetter: false,
    timed: true,
  },
  {
    id: "cheese_carver",
    name: "Cheese Carver",
    tagline: "Downstack sprint",
    description: "Dig through messy single-hole garbage lines that keep rising until the full target is cleared.",
    metric: "time_ms",
    lowerIsBetter: true,
  },
  {
    id: "spin_doctor",
    name: "Spin Doctor",
    tagline: "Timed attack & style",
    description: "Maximize VS attack sent (T-Spins, Tetrises, Back-to-Backs, Combos and Perfect Clears) before time expires.",
    metric: "attack",
    lowerIsBetter: false,
    timed: true,
  },
  {
    id: "combo_tower",
    name: "Combo Tower",
    tagline: "Longest combo chain",
    description: "Stack up and unleash the longest consecutive line-clear combo before time expires (ties break on attack).",
    metric: "combo",
    lowerIsBetter: false,
    timed: true,
  },
  {
    id: "marathon_ascent",
    name: "Marathon Ascent",
    tagline: "Classic speed climb",
    description: "Gravity ramps up every 10 lines from Level 1 upward. Survive to the target (or endlessly) for top score.",
    metric: "score",
    lowerIsBetter: false,
  },
];

export function puyoChallengeMeta(id: PuyoChallengeId, cfg?: PuyoChallengeConfig): ChallengeMeta<PuyoChallengeId> {
  const base = PUYO_CHALLENGES.find((c) => c.id === id) || PUYO_CHALLENGES[0];
  if (id === "garbage_gauntlet" && cfg && cfg.target_garbage <= 0) {
    return { ...base, metric: "garbage", lowerIsBetter: false };
  }
  return base;
}

export function tetrisChallengeMeta(id: TetrisChallengeId): ChallengeMeta<TetrisChallengeId> {
  return TETRIS_CHALLENGES.find((c) => c.id === id) || TETRIS_CHALLENGES[0];
}

export function puyoChallengeName(cfg: PuyoChallengeConfig): string {
  if (cfg.id === "pop_blitz") return `Pop Blitz (${cfg.target_blobs})`;
  if (cfg.id === "garbage_gauntlet") return cfg.target_garbage > 0 ? `Garbage Gauntlet (${cfg.target_garbage})` : "Garbage Gauntlet (Endless)";
  return puyoChallengeMeta(cfg.id, cfg).name;
}

export function tetrisChallengeName(cfg: TetrisChallengeConfig): string {
  if (cfg.id === "flash_sprint") return `${cfg.target_lines}-Line Flash`;
  if (cfg.id === "cheese_carver") return `Cheese Carver (${cfg.target_lines}L)`;
  if (cfg.id === "marathon_ascent") return cfg.target_lines > 0 ? `Marathon (${cfg.target_lines}L)` : "Marathon (Endless)";
  return tetrisChallengeMeta(cfg.id).name;
}

/** Build the exact modifier map and label for a Puyo challenge run so high scores stay strictly scoped. */
export function puyoModifierScope(
  cfg: PuyoChallengeConfig,
  rules: { cols: number; rows: number; colors: number; first3: number; target_points: number; fever: boolean; fall_interval: number; no_animations?: boolean },
): { mods: Record<string, string | number | boolean>; label: string; key: string } {
  const mods: Record<string, string | number | boolean> = {
    board: `${rules.cols}x${rules.rows}`,
    colors: rules.colors,
    first3: rules.first3,
    target_points: rules.target_points,
    fever: rules.fever,
    fall_interval: rules.fall_interval,
  };
  const bits: string[] = [];
  if (cfg.id === "score_rush" || cfg.id === "chain_crucible" || cfg.id === "fever_frenzy") {
    mods.time_limit = cfg.time_limit;
    bits.push(formatDuration(cfg.time_limit));
  }
  if (cfg.id === "pop_blitz") {
    mods.target_blobs = cfg.target_blobs;
    bits.push(`${cfg.target_blobs} blobs`);
  }
  if (cfg.id === "chain_ladder") {
    mods.ladder_style = cfg.ladder_style;
    mods.ladder_budget = cfg.ladder_budget;
    bits.push(cfg.ladder_style === "timed" ? `${cfg.ladder_budget}s start` : `${cfg.ladder_budget} pairs/rung`);
  }
  if (cfg.id === "fever_frenzy") {
    mods.intensity = cfg.intensity;
    bits.push(cfg.intensity[0].toUpperCase() + cfg.intensity.slice(1));
  }
  if (cfg.id === "garbage_gauntlet") {
    mods.target_garbage = cfg.target_garbage;
    bits.push(cfg.target_garbage > 0 ? `${cfg.target_garbage} garbage` : "Endless");
  }
  bits.push(`${rules.cols}×${rules.rows}`);
  bits.push(`${rules.colors}c`);
  if (rules.fever) bits.push("Fever");
  if (rules.target_points !== 70) bits.push(`TP ${rules.target_points}`);
  bits.push(`fall ${rules.fall_interval}f`);
  if (rules.no_animations) {
    // (only named when on: older records keep their key)
    mods.no_animations = true;
    bits.push("No animations");
  }
  return { mods, label: bits.join(" · "), key: canonicalKey("puyo", cfg.id, mods) };
}

/** Build the exact modifier map and label for a Tetris challenge run so high scores stay strictly scoped. */
export function tetrisModifierScope(
  cfg: TetrisChallengeConfig,
  rules: { randomizer: string; hold: boolean; next_count: number; gravity: number; tspin_minis: boolean; b2b_bonus: number; combo_table: string; no_animations?: boolean },
): { mods: Record<string, string | number | boolean>; label: string; key: string } {
  const mods: Record<string, string | number | boolean> = {
    randomizer: rules.randomizer,
    hold: rules.hold,
    next_count: rules.next_count,
    tspin_minis: rules.tspin_minis,
    b2b_bonus: rules.b2b_bonus,
    combo_table: rules.combo_table,
  };
  if (cfg.id !== "marathon_ascent") mods.gravity = Math.round(rules.gravity * 10) / 10;
  const bits: string[] = [];
  if (cfg.id === "ultra_surge" || cfg.id === "line_harvest" || cfg.id === "spin_doctor" || cfg.id === "combo_tower") {
    mods.time_limit = cfg.time_limit;
    bits.push(formatDuration(cfg.time_limit));
  }
  if (cfg.id === "flash_sprint" || cfg.id === "cheese_carver" || cfg.id === "marathon_ascent") {
    mods.target_lines = cfg.target_lines;
    bits.push(cfg.target_lines > 0 ? `${cfg.target_lines} lines` : "Endless");
  }
  if (cfg.id === "cheese_carver") {
    mods.cheese_height = cfg.cheese_height;
    bits.push(`height ${cfg.cheese_height}`);
  }
  bits.push(rules.randomizer === "bag" ? "7-bag" : "Random");
  if (!rules.hold) bits.push("No hold");
  if (rules.next_count !== 5) bits.push(`${rules.next_count} next`);
  if (cfg.id !== "marathon_ascent" && Math.round(rules.gravity) !== 36) bits.push(`grav ${Math.round(rules.gravity)}f`);
  if (rules.no_animations) {
    // (only named when on: older records keep their key)
    mods.no_animations = true;
    bits.push("No animations");
  }
  return { mods, label: bits.join(" · "), key: canonicalKey("tetris", cfg.id, mods) };
}

/** Standard Marathon gravity (frames per row) by level (1..20). */
export function marathonGravity(level: number): number {
  const table = [48, 43, 38, 33, 28, 23, 18, 13, 8, 6, 5, 5, 5, 4, 4, 4, 3, 3, 2, 1];
  return table[Math.max(0, Math.min(table.length - 1, level - 1))];
}
