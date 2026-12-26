/** Difficulty as a number (port of chainbot/ai/levels.py): the AI levels blended into one continuous scale.
 *
 * The named levels of a game (Beginner ... Maximum) are points on a line; everything between two of them is a blend of
 * their settings. Scale then spaces the line so that every step of difficulty is about the same gain in strength. Some
 * settings only come in whole numbers or are on or off: between two of them the AI uses the higher one for a share of
 * its moves (preset.dither) that grows with the difficulty. */

/** A setting raised on a share of the moves: name, value, share. */
export type Dither = [string, any, number];

export interface LevelPreset {
  key: string;
  label: string;
  about: string;
  dither: Dither[];
}

export const LOWEST = 1;
export const HIGHEST = 10;

const RATIO = new Set(["width", "think_ms", "resp_width"]); // sizes: half-way between 16 and 64 is 32
const DITHER = new Set(["lookahead", "depth", "futures", "extend", "use_hold", // whole numbers and
  "counter", "kill", "verify", "garbage_sim", "tetris_defence"]); // rules used on a share of the moves

const same = (a: any, b: any) => a === b || (typeof a === "object" && JSON.stringify(a) === JSON.stringify(b));

/** Python's round(): halves go to the even neighbour. */
export function roundEven(v: number): number {
  const f = Math.floor(v);
  const d = v - f;
  return d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f;
}

/** The settings p uses for one move: some levels think further ahead only on a share of them. */
export function thisMove<P extends LevelPreset>(p: P, rng: { random(): number }): P {
  if (!p.dither.length) return p;
  const r = rng.random();
  const q: any = { ...p };
  for (const [name, high, share] of p.dither) if (r < share) q[name] = high;
  return q;
}

export function clamp(level: number): number {
  return Math.round(Math.min(Math.max(level, LOWEST), HIGHEST) * 100) / 100;
}

/** Straight lines through (x, y) points sorted by x. */
function line(x: number, points: number[][]): number {
  let k = 0;
  while (k < points.length - 2 && x > points[k + 1][0]) k++;
  const [[x0, y0], [x1, y1]] = [points[k], points[k + 1]];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/** Difficulty 1-10 for one game. */
export class Scale<P extends LevelPreset> {
  /** ladder: the keys of the levels on the line, weakest first (level k is at position k). knots: [difficulty, position]
   * pairs with straight lines between them. styles: the playing styles that can be had at any difficulty; restyle(level,
   * style) returns the settings a style changes on a level. ints: the settings that are whole numbers. */
  constructor(public presets: Record<string, P>, public ladder: string[], public knots: number[][], public styles: string[],
    private restyle: (level: P, style: P) => Partial<P>, private ints: string[]) {}

  /** The preset a share f (0-1) of the way from a to b. */
  private blend(a: P, b: P, f: number): P {
    const out: any = { ...a };
    const dither: Dither[] = [];
    for (const name of Object.keys(a)) {
      const x = (a as any)[name], y = (b as any)[name];
      if (same(x, y)) continue;
      if (DITHER.has(name)) {
        const v = Number(x) + (Number(y) - Number(x)) * f;
        const low = Math.floor(v), share = v - low;
        const kind = (n: number) => (typeof x === "boolean" ? n !== 0 : n);
        out[name] = kind(low);
        if (share > 1e-9) dither.push([name, kind(low + 1), share]);
      } else if (name === "fire_score" && !(x && y)) { // 0 is not a small score but "judge when to fire"
        if (f > 1e-9) dither.push([name, y, f]);
      } else if (typeof x !== "number") out[name] = f < 0.5 ? x : y;
      else {
        const v = RATIO.has(name) && x > 0 && y > 0 ? x * (y / x) ** f : x + (y - x) * f;
        out[name] = this.ints.includes(name) ? roundEven(v) : v;
      }
    }
    out.dither = dither;
    return out;
  }

  /** The preset of a difficulty, optionally in a playing style. */
  at(level: number, style = ""): P {
    level = clamp(level);
    const pos = line(level, this.knots);
    const k = Math.min(Math.trunc(pos), this.ladder.length - 2);
    let p = this.blend(this.presets[this.ladder[k]], this.presets[this.ladder[k + 1]], pos - k);
    let key = String(level), label = `level ${level}`, about = `Difficulty ${level} of 10.`;
    if (style) {
      const s = this.presets[style];
      p = { ...p, ...this.restyle(p, s) };
      [key, label, about] = [`${style}:${key}`, `${s.label}, ${label}`, `${s.about} ${about}`];
    }
    return { ...p, key, label, about };
  }

  /** The difficulty (to a tenth) that a named level stands at. */
  number(key: string): number {
    return Math.round(line(this.ladder.indexOf(key), this.knots.map(([level, pos]) => [pos, level])) * 10) / 10;
  }

  /** "6.5" -> ["", 6.5], "aggressive:4" -> ["aggressive", 4]; named levels and bare styles give the difficulty they
   * correspond to; null for anything else (the Cheater, an unknown name). */
  split(arg: string): [string, number] | null {
    if (this.ladder.includes(arg)) return ["", this.number(arg)];
    if (this.styles.includes(arg)) return [arg, this.number("strong")]; // the styles are built on Strong's search
    const cut = arg.lastIndexOf(":");
    const style = cut < 0 ? "" : arg.slice(0, cut);
    const num = arg.slice(cut + 1).trim();
    const level = Number(num);
    if (!num || !Number.isFinite(level) || (style && !this.styles.includes(style))) return null;
    return [style, clamp(level)];
  }

  /** The preset for the second part of a player spec: a named preset or a difficulty; null if neither. */
  find(arg: string): P | null {
    if (Object.hasOwn(this.presets, arg)) return this.presets[arg];
    const got = this.split(arg);
    return got && this.at(got[1], got[0]);
  }
}
