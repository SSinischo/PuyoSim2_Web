/** The Tetris search AI's levels: presets, evaluation weights, playing styles and the difficulty scale (port of the
 * tables of chainbot/tetris/search.py). The numbers come from the desktop app (src/data/levels.json, written by
 * tools/export_from_desktop.py), where they were measured. */
import data from "../data/levels.json";
import { Dither, Scale } from "../ai/levels";

const D = data.tetris;

export interface TPreset {
  key: string;
  label: string;
  about: string;
  width: number; // beam width
  depth: number; // pieces searched (current + queue)
  futures: number; // sampled continuations beyond the queue, averaged (0 = queue only)
  extend: number; // pieces added by each of them
  think_ms: number;
  noise: number; // evaluation noise (weaker play)
  blunder: number; // chance of a next-best placement
  use_hold: boolean;
  delay: number; // reaction time: frames it waits before moving each new piece
  style: string;
  tuned: boolean; // judge positions by the weights tuned on matches
  weights: Record<string, number>;
  variety: number; // picks at random among placements within this share of the best value
  cheat: boolean; // peek further ahead in the real queue
  book: string; // the opening book: "off", "suited" (when the first bag suits an opener) or "always"
  book_names: string[]; // its openers (empty = the classical ones of the Hard Drop wiki)
  fast_delay: number; // reaction time for a placement it knows without searching (-1 = a third of delay)
  builder: string; // a pattern it builds by rule before searching: "fourwide"
  dither: Dither[]; // settings raised on a share of the moves (ai/levels.ts)
}

export const TPRESETS: Record<string, TPreset> = Object.fromEntries(
  D.presets.map((p) => [p.key, { ...D.defaults, ...p } as any as TPreset]));
export const TPRESET_ORDER = D.order;

/** What a playing style changes on a preset of any difficulty. */
const restyle = (p: TPreset, s: TPreset): Partial<TPreset> => ({ style: s.style, weights: s.weights, book: s.book,
  book_names: s.book_names, builder: s.builder, tuned: p.tuned && s.tuned });

export const TSCALE = new Scale(TPRESETS, D.scale.ladder, D.scale.knots, D.scale.styles, restyle, D.ints);

// ----------------------------------------------------------------------------- evaluation weights
export const WEIGHT_NAMES = D.names;
const STYLES: Record<string, Record<string, number>> = D.styles;

/** puyo: the weights for a game against a Puyo player. */
export function weightVector(overrides: Record<string, number>, style = "standard", tuned = false, puyo = false): Float64Array {
  const d: Record<string, number> = { ...D.weights, ...(tuned ? (puyo ? D.vs_puyo : D.tuned) : {}), ...STYLES[style], ...overrides };
  return Float64Array.from(WEIGHT_NAMES, (n) => d[n] ?? 0);
}
