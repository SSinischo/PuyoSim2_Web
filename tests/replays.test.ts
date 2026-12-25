import { describe, expect, it } from "vitest";
import { drawReplaySides, replayGeo } from "../src/ui/replays";

const noCtx = (): any => new Proxy({}, { get: () => () => ({ addColorStop() {}, width: 0 }), set: () => true });
const move: Record<string, any> = {
  tetris: { k: "t", m: [0, 3, 0, 0, 0], pc: 1, h: 0, q: [0, 2, 3, 4, 5] },
  puyo: { x: 2, r: 0, q: [[1, 2], [3, 4], [1, 1]] },
};
/** The page's view on a PC (full size, narrow and very narrow windows) and on iPads that switched to the full app. */
const SIZES = [[2200, 1100], [1190, 647], [740, 385], [460, 360], [360, 700], [800, 665], [870, 499], [724, 618]];

describe("Replays page", () => {
  for (const kinds of [["puyo"], ["tetris"], ["puyo", "puyo"], ["tetris", "puyo"], ["puyo", "tetris"], ["tetris", "tetris"]]) {
    it(`shows the whole queue and hold of whoever moves: ${kinds.join(" vs ")}`, () => {
      for (const [w, h] of SIZES) {
        const g = replayGeo(w, h, kinds), c = g.cell;
        const fields = g.xs.map((x) => [x, x + 6 * c]);
        for (const [l, r] of fields) {
          expect(l).toBeGreaterThanOrEqual(0);
          expect(r).toBeLessThanOrEqual(w);
        }
        expect(g.top - 1.2 * c).toBeGreaterThanOrEqual(0);
        expect(g.top + 13 * c).toBeLessThanOrEqual(h);
        kinds.forEach((kind, i) => {
          const sides = drawReplaySides(noCtx(), g, i, move[kind]);
          expect(sides).toHaveLength(kind === "tetris" ? 6 : 2);
          for (const s of sides) {
            const at = `${kinds} player ${i} in ${w}x${h}`;
            expect(s.x, at).toBeGreaterThanOrEqual(0);
            expect(s.x + s.w, at).toBeLessThanOrEqual(w);
            expect(s.y + s.h, at).toBeLessThan(g.top + 13 * c);
            for (const [l, r] of fields) expect(s.x + s.w < l || s.x > r, at).toBe(true);
          }
        });
      }
    });
  }

  it("keeps two Puyo fields at least as large as when there was no queue", () => {
    for (const [w, h] of SIZES) expect(replayGeo(w, h, ["puyo", "puyo"]).cell).toBeGreaterThanOrEqual(Math.min(w / 17, h / 15.5));
  });

  it("shows an empty hold for replays without one", () => {
    const g = replayGeo(1190, 647, ["tetris"]);
    for (const h of [null, undefined, -1]) expect(() => drawReplaySides(noCtx(), g, 0, { ...move.tetris, h })).not.toThrow();
  });
});
