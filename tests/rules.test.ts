/** Rules that decide how much garbage falls and when. */
import { describe, it, expect } from "vitest";
import { Match, Player } from "../src/puyo/engine";
import { FPS, defaultRules, makeSequence, targetAt } from "../src/puyo/rules";
import { TetrisPlayer } from "../src/tetris/engine";

describe("the pair sequence", () => {
  it("opens with three colours, and the pairs after the opening are not skewed by it", () => {
    // the colour left out of the opening used to be moved into the third pair (77% of its first puyo)
    let n = 0;
    const leftOut = [0, 0, 0, 0]; // how often puyos 5 to 8 (pairs 3 and 4) have that colour
    for (let seed = 0; seed < 4000; seed++) {
      const s = makeSequence(seed, 4);
      const seen = new Set(s.subarray(0, 4));
      expect(seen.size).toBeLessThanOrEqual(3);
      if (seen.size === 3) {
        n++;
        for (let k = 0; k < 4; k++) if (!seen.has(s[4 + k])) leftOut[k]++;
      }
      if (seed < 50) for (const c of [1, 2, 3, 4]) expect(Math.abs(s.filter((v) => v === c).length - 64)).toBeLessThanOrEqual(4);
    }
    for (const c of leftOut) expect(Math.abs(c / n - 0.25)).toBeLessThan(0.04);
  });

  it("leaves the opening alone when it is not limited", () => {
    const four = Array.from({ length: 200 }, (_, seed) => new Set(makeSequence(seed, 4, 128, 0).subarray(0, 4)).size);
    expect(Math.max(...four)).toBe(4);
  });
});

describe("garbage rules", () => {
  it("margin time: the points per garbage shrink every 16 seconds as in Tsu", () => {
    const r = { ...defaultRules(), target_points: 70, margin_time: 96 };
    const at = (s: number) => targetAt(r, s * FPS);
    expect([0, 95, 96, 112, 128, 144, 160, 176, 192, 208].map(at)).toEqual([70, 70, 52, 35, 26, 17, 13, 8, 6, 4]);
    expect(at(96 + 13 * 16)).toBe(at(100000)); // 14 steps, then it stays
    expect(targetAt({ ...r, margin_time: 0 }, 1e6)).toBe(70);
  });

  it("a Tetris attack is on its way for 40 frames before it can fall on a Puyo player", () => {
    const m = new Match({ seed: 1, kinds: ["tetris", "puyo"] });
    const [t, p] = m.players as [TetrisPlayer, Player];
    m.advance();
    t.gauge = 40;
    m.onTetrisLock(t, 0, 0, 0); // a lock without a clear ends the combo and sends the gauge
    const sent = p.incoming;
    expect(sent).toBeGreaterThan(0);
    expect(p.pending).toBe(0);
    const from = m.frame;
    while (p.pending === 0 && m.frame < from + 100) m.tick();
    expect(m.frame - from).toBe(40);
    expect([p.incoming, p.pending]).toEqual([0, sent]);
  });
});
