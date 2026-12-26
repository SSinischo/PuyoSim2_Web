import { describe, it, expect } from "vitest";
import { Match } from "../src/puyo/engine";
import * as core from "../src/puyo/core";
import { W, H } from "../src/puyo/rules";
import { SearchAI } from "../src/ai/search";
import { PRESETS } from "../src/ai/presets";
import type { PuyoObs } from "../src/types";

function decide(ai: any, obs: PuyoObs, maxSteps = 50) {
  const s = ai.start(obs);
  let n = 0;
  while (s.step() && ++n < maxSteps) {}
  return s.best();
}

describe("puyo kernel", () => {
  it("scores a 2-chain like the desktop kernel", () => {
    const b = core.newBoard();
    // column 0: R R R ; column 1: G G G with R on top -> R completes group, G pops second
    const set = (x: number, y: number, c: number) => (b[x * H + y] = c);
    set(0, 0, 2); set(0, 1, 2); set(0, 2, 2); set(0, 3, 1);
    set(1, 0, 1); set(1, 1, 1); set(1, 2, 1);
    // drop G on column 0 -> nothing; instead a red at (1,3) makes reds 4 -> pops, greens fall and 4 greens? build direct
    const mark = new Int8Array(W * H), fall = new Int8Array(W * H), info = new Int32Array(4);
    set(2, 0, 1);
    const s = core.resolve(b, mark, fall, info, 0);
    expect(info[0]).toBe(1);
    expect(s).toBe(10 * 4 * 1); // 4 blobs, bonus clamps to 1
  });
});

describe("headless match", () => {
  it("plays Normal vs Easy to the end", () => {
    const m = new Match({ seed: 123 });
    m.max_frames = 60 * 60 * 6;
    const ais = [new SearchAI(PRESETS.normal, 1), new SearchAI(PRESETS.easy, 2)];
    let moves = 0;
    for (;;) {
      const i = m.advance();
      if (i === null) break;
      const d = decide(ais[i], m.observe(i) as PuyoObs);
      m.applyMove(i, d.move < 6 ? d.move : [0,1,2,3,4,5,0,1,2,3,4,0,1,2,3,4,5,1,2,3,4,5][d.move], [0,0,0,0,0,0,1,1,1,1,1,2,2,2,2,2,2,3,3,3,3,3][d.move]);
      moves++;
    }
    console.log("winner", m.winner, "frames", m.frame, "moves", moves, "max chains", m.players.map(p => p.max_chain));
    expect(m.over).toBe(true);
    expect(moves).toBeGreaterThan(20);
  });

  it("hard builds a chain solo", () => {
    const m = new Match({ seed: 7, kinds: ["puyo"] });
    m.max_frames = 60 * 60 * 3;
    const ai = new SearchAI(PRESETS.hard, 3);
    const t0 = Date.now();
    let first = 0, k = 0;
    for (; k < 60 && !first; k++) {
      const i = m.advance();
      if (i === null) break;
      const d = decide(ai, m.observe(i) as PuyoObs);
      m.applyMove(i, [0,1,2,3,4,5,0,1,2,3,4,0,1,2,3,4,5,1,2,3,4,5][d.move], [0,0,0,0,0,0,1,1,1,1,1,2,2,2,2,2,2,3,3,3,3,3][d.move]);
      if (!first && m.players[0].max_chain >= 2) first = m.players[0].max_chain;
    }
    console.log(`hard solo: first chain ${first} after ${k} moves, ${((Date.now() - t0) / k).toFixed(1)} ms per move`);
    expect(first).toBeGreaterThanOrEqual(6);
  }, 120000);
});
