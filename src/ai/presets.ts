/** The Puyo search AI's levels: presets, evaluation weights and the difficulty scale (port of the tables of
 * chainbot/ai/search.py). The numbers come from the desktop app (src/data/levels.json, written by
 * tools/export_from_desktop.py), where they were measured. */
import data from "../data/levels.json";
import { Dither, Scale } from "./levels";

const D = data.puyo;
/** The constants of the decision rules; what they mean: see SearchSession.decide and chainbot/ai/search.py. */
export const RULES = D.rules;

export interface Preset {
  key: string;
  label: string;
  about: string;
  lookahead: number; // visible pairs it uses (1-3)
  width: number; // beam width
  depth: number; // placements searched in sampled futures (visible + random pairs)
  futures: number; // random futures averaged; 0 = visible pairs only
  think_ms: number; // upper bound on thinking time per move
  fire_score: number; // fire as soon as a chain worth this is available (0 = judge by growth)
  grow_ratio: number; // keep building while the expected chain is this much bigger
  harass: number; // tendency to send small attacks (0-1)
  noise: number; // evaluation noise in points
  blunder: number; // chance of a careless move
  variety: number; // building moves within this share of the best value count as equal
  counter: boolean;
  kill: boolean;
  crowd: number; // fire when this many blobs are on the board
  verify: boolean; // fire first only when the opponent's best answer is not enough
  resp_width: number; // beam width when estimating that answer
  resp_samples: number; // sampled futures for it
  garbage_sim: boolean; // drop the incoming garbage onto the searched boards when it is due
  all_clear_value: number; // points a line that clears the whole field is worth to it (0 = not sought)
  absorb_rows: number; // take incoming garbage up to this many rows instead of countering, while safe
  followup: boolean; // count the garbage already on its way to the opponent
  crush_moves: number; // early crush: in its first N moves, fire a chain the opponent cannot answer
  crush_garbage: number; // ... if it sends at least this much garbage
  ac_caution: number; // 0-1: treat the opponent's all-clear bonus as a threat to stay fire-ready for
  harass_min: number; // smallest harassment worth sending (garbage)
  harass_max_chain: number; // longest chain it fires as harassment
  openers: string[]; // named openers (forms.OPENERS) it may build; one is picked per game
  opener_value: number; // value per cell of the chosen opener while the field is young
  tetris_defence: boolean; // against a Tetris opponent: vertical, spawn-safe building (vs_tetris)
  risk_aversion: number; // -1..1: blends in the worst (> 0) or best (< 0) third of the sampled futures
  cheat: boolean; // peek further ahead in the real queue
  tuned: number; // how far it judges by the tuned weights (0-1)
  dither: Dither[]; // settings raised on a share of the moves (levels.ts)
  // ---- single-player practice (the web version's own; see SIM_PRESETS)
  /** Never fire by choice: build (without popping) as long as some building move survives; fire only when every
   * building move tops out. */
  build_only: boolean;
  /** With build_only: fire the main chain (2+ links) once it is worth more than this fraction of what any building
   * move is expected to keep (averaged over sampled futures, a future that tops out keeping nothing). 0 = off. */
  keep_fire: number;
  /** With build_only: fire the current main chain (2+ links, most of the board's potential) as soon as a placement pops
   * it, now or with the pairs in view, instead of extending it. */
  fire_asap: boolean;
  /** Keep sampling futures until the session is dropped (thinking continuously), instead of stopping at a count. */
  endless: boolean;
}

export function makePreset(o: Partial<Preset> & { key: string; label: string }): Preset {
  return { ...(D.defaults as any), build_only: false, keep_fire: 0, fire_asap: false, endless: false, ...o };
}

export const PRESETS: Record<string, Preset> = Object.fromEntries(D.presets.map((p) => [p.key, makePreset(p as any)]));
export const PRESET_ORDER = D.order;

/** What a playing style changes on a preset of any difficulty. */
function restyle(p: Preset, s: Preset): Partial<Preset> {
  if (s.key === "openers") return { openers: s.openers };
  if (s.key === "builder") return { grow_ratio: s.grow_ratio, crowd: Math.max(p.crowd, s.crowd) };
  return { harass: s.harass, grow_ratio: s.grow_ratio, crowd: Math.min(p.crowd, s.crowd),
    fire_score: p.fire_score || s.fire_score, // (weak levels fire even smaller chains)
    dither: p.dither.map(([k, v, share]) => [k, k === "fire_score" ? s.fire_score : v, share]) };
}

export const SCALE = new Scale(PRESETS, D.scale.ladder, D.scale.knots, D.scale.styles, restyle, D.ints);

// ----------------------------------------------------------------------------- evaluation weights
/** What each weight is for: chainbot/ai/search_core.py, default_weights. */
export const N_WEIGHTS = D.weights.length;
export const W_FIRST_UNSEEN = 14, W_LOG_ABOVE = 17, W_FUTURE_FIRE = 18, W_FAT_LINKS = 24, W_ALL_CLEAR = 25, W_OPENER = 26,
  W_OPENER_ID = 27, W_OPENER_END = 28;

type WeightSet = Record<string, number>;
/** Weights by index that replace the earlier ones as far as a preset is "tuned": found in solo games, and on matches
 * against a Puyo and a Tetris player. */
export const TUNED: WeightSet = D.tuned, VS_PUYO: WeightSet = D.vs_puyo, VS_TETRIS_TUNED: WeightSet = D.vs_tetris_tuned;
/** Against a Tetris player with tetris_defence: weights for every level, and settings. */
export const VS_TETRIS: WeightSet = D.vs_tetris;
export const VS_TETRIS_PRESET: Partial<Preset> = D.vs_tetris_preset;

/** The evaluation weights a preset starts from. tuned: the set they lean towards. */
export function presetWeights(p: Preset, tuned: WeightSet = TUNED): Float64Array {
  const w = Float64Array.from(D.weights);
  for (const [i, v] of Object.entries(tuned)) w[+i] = (1 - p.tuned) * w[+i] + p.tuned * v;
  return w;
}

// ----------------------------------------------------------------------------- single-player practice
/** Maximum's search as a solo builder for the labs (not listed among the opponents). */
export const SIM_PRESETS: Record<string, Preset> = {
  solo: { ...PRESETS.max, key: "solo", label: "Maximum, solo builder", build_only: true, keep_fire: 0.9, endless: true,
    about: "Maximum's search that keeps building as long as the chain can grow and thinks until you move; fires once "
      + "building would cost the chain more than it adds." },
  solo_asap: { ...PRESETS.max, key: "solo_asap", label: "Maximum, solo, fires at once", build_only: true, keep_fire: 0.9,
    fire_asap: true, endless: true,
    about: "Maximum's search that thinks until you move and fires its current chain as soon as it can." },
};
