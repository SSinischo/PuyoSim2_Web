/** AI personalities: a search AI at some difficulty plus the player's own settings for tactics and style (ports of
 * chainbot/ai/personality.py and chainbot/tetris/tpersonality.py; the settings, their texts and the built-in
 * personalities are exported from there). Saved in the browser (localStorage). */
import data from "../data/personalities.json";
import { OPENER_NAMES } from "./forms";
import type { Scale } from "./levels";
import { PRESETS, Preset, SCALE, presetWeights } from "./presets";
import { TPRESETS, TPreset, TSCALE, WEIGHT_NAMES, weightVector } from "../tetris/presets";
import { openerNames, openerSetMask } from "../tetris/openers";
import { NAMES as BOOK_NAMES } from "../tetris/openbook";
import { storage } from "../util/storage";

export interface Param {
  key: string;
  label: string;
  group: string;
  kind: "int" | "float" | "bool" | "choice";
  lo: number;
  hi: number;
  step: number;
  tip: string;
  suffix: string;
  options: [string, string][];
}

export interface Personality {
  id: string;
  name: string;
  /** The search AI it starts from: a level or difficulty ("strong", "aggressive:6.5"). */
  base: string;
  about: string;
  /** Param key -> value, only what differs from the base. */
  values: Record<string, any>;
  builtin?: boolean;
}

/** The two personality families share one shape. */
export interface PersonalityKind {
  game: "puyo" | "tetris";
  spec: string; // player spec prefix
  watchSpec: string; // the opponent of "Watch vs Strong"
  storeKey: string;
  columns: string[][]; // the editor's groups, column by column
  params: Param[];
  builtins: Personality[];
  tactics: string;
  scale: Scale<any>;
  defaultValue(base: string, key: string): any;
}

const builtins = (list: any[]): Personality[] => list.map((p) => ({ ...p, builtin: true }));

/** The settings (not weights) a personality changes on its base. */
function ownSettings(kind: PersonalityKind, p: Personality): Record<string, any> {
  const out: Record<string, any> = {};
  for (const { key, kind: type } of kind.params) {
    if (!(key in p.values) || type === "choice" || isWeight(key)) continue;
    const v = p.values[key];
    out[key] = type === "bool" ? !!v : type === "int" ? Math.round(v) : Number(v);
  }
  return out;
}

/** "w2" is evaluation weight 2 of the Puyo AI, "w:attack" the Tetris AI's weight "attack". */
const isWeight = (key: string) => /^w(\d+$|:)/.test(key);

// ----------------------------------------------------------------------------- Puyo
const puyoBase = (base: string): Preset => SCALE.find(base) || PRESETS.strong;

export const PUYO_KIND: PersonalityKind = {
  game: "puyo", spec: data.puyo.spec, watchSpec: data.puyo.watch, storeKey: "personalities", columns: data.puyo.columns,
  params: data.puyo.params as any as Param[], builtins: builtins(data.puyo.builtins), tactics: data.puyo.tactics, scale: SCALE,
  defaultValue(base, key) {
    const p = puyoBase(base);
    if (isWeight(key)) return presetWeights(p)[Number(key.slice(1))];
    if (key === "opener") return p.openers.length > 1 ? "random" : p.openers[0] || "";
    return (p as any)[key];
  },
};

export function puyoPreset(p: Personality): Preset {
  const base = puyoBase(p.base);
  const own = ownSettings(PUYO_KIND, p);
  const op = p.values.opener;
  if (op !== undefined) own.openers = op === "random" ? OPENER_NAMES : OPENER_NAMES.filter((n) => n === op);
  // a setting the user chose holds for every move
  return { ...base, ...own, dither: base.dither.filter(([k]) => !(k in own)), key: `custom:${p.id}`, label: p.name, about: p.about || base.about };
}

export function puyoWeights(p: Personality): Float64Array {
  const w = presetWeights(puyoBase(p.base));
  for (const [k, v] of Object.entries(p.values)) if (isWeight(k)) w[Number(k.slice(1))] = Number(v);
  return w;
}

// ----------------------------------------------------------------------------- Tetris
const tetrisBase = (base: string): TPreset => TSCALE.find(base) || TPRESETS.strong;
/** Opener strength when a personality turns openers on over a level without them. */
const OPENER_DEFAULT = 150;

export const TETRIS_KIND: PersonalityKind = {
  game: "tetris", spec: data.tetris.spec, watchSpec: data.tetris.watch, storeKey: "tetris_personalities",
  columns: data.tetris.columns, params: data.tetris.params as any as Param[], builtins: builtins(data.tetris.builtins),
  tactics: data.tetris.tactics, scale: TSCALE,
  defaultValue(base, key) {
    const p = tetrisBase(base);
    const weight = (name: string) => weightVector(p.weights, p.style, p.tuned)[WEIGHT_NAMES.indexOf(name)];
    if (key === "opener") {
      if (weight("opener") <= 0) return "off";
      const names = openerNames(weight("opener_set"));
      return names.length === 1 ? names[0] : "all";
    }
    if (!isWeight(key)) return (p as any)[key];
    const v = weight(key.slice(2));
    return key === "w:wide_target" && v <= 0 ? 16 : v; // (the search reads 0 as 16)
  },
};

export function tetrisPreset(p: Personality): TPreset {
  const base = tetrisBase(p.base);
  const own = ownSettings(TETRIS_KIND, p);
  const weights = { ...base.weights };
  for (const [k, v] of Object.entries(p.values)) if (isWeight(k)) weights[k.slice(2)] = Number(v);
  // the opening book follows the opener too: none, any opener the bag suits, or one opener every game
  const op = p.values.opener;
  if (op === "off") {
    weights.opener = 0;
    own.book = "off";
  } else if (op !== undefined) {
    weights.opener_set = op === "all" ? 0 : openerSetMask([op]);
    if (personalityValue(TETRIS_KIND, p, "w:opener") <= 0) weights.opener = OPENER_DEFAULT;
    own.book = op !== "all" ? "always" : base.book !== "off" ? base.book : "suited";
    own.book_names = op !== "all" ? [op] : BOOK_NAMES;
  }
  return { ...base, ...own, weights, dither: base.dither.filter(([k]) => !(k in own)), key: `tcustom:${p.id}`, label: p.name,
    about: p.about || base.about };
}

// ----------------------------------------------------------------------------- storage
export function loadAll(kind: PersonalityKind, userList?: Personality[]): Personality[] {
  const raw = userList ?? (storage.get(kind.storeKey, []) as any[]);
  const out = [...kind.builtins];
  for (const d of Array.isArray(raw) ? raw : []) {
    if (!d || !d.id || String(d.id).startsWith(kind.game === "tetris" ? "tbuiltin-" : "builtin-")) continue;
    const vals: Record<string, any> = {};
    for (const [k, v] of Object.entries(d.values || {})) if (kind.params.some((p) => p.key === k)) vals[k] = v;
    out.push({ id: String(d.id), name: String(d.name || "Unnamed"), base: String(d.base || "strong"), about: String(d.about || ""), values: vals });
  }
  return out;
}

export function saveUser(kind: PersonalityKind, list: Personality[]) {
  storage.set(kind.storeKey, list.filter((p) => !p.builtin).map(({ id, name, base, about, values }) => ({ id, name, base, about, values })));
}

export function findPersonality(kind: PersonalityKind, id: string, userList?: Personality[]): Personality | null {
  return loadAll(kind, userList).find((p) => p.id === id) || null;
}

export function newId(): string {
  const a = new Uint8Array(4);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function personalityValue(kind: PersonalityKind, p: Personality, key: string): any {
  return key in p.values ? p.values[key] : kind.defaultValue(p.base, key);
}
