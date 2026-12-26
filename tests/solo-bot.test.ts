import { describe, it, expect } from "vitest";
import { Match, Player } from "../src/puyo/engine";
import { SearchAI } from "../src/ai/search";
import { SIM_PRESETS, makePreset } from "../src/ai/presets";
import { resolveSpec } from "../src/ai/agents";
import { MOVE_X, MOVE_ROT } from "../src/puyo/rules";
import type { PuyoObs } from "../src/types";

/** Play a solo game with an AI until its first chain of 2+ links. */
function firstChain(ai: SearchAI, seed: number, steps: number, maxMoves = 80) {
  const m = new Match({ seed, kinds: ["puyo"] });
  m.rules.margin_time = 0;
  const intents: string[] = [];
  for (let mv = 0; mv < maxMoves; mv++) {
    if (m.advance() === null) break;
    const obs = m.observe(0) as PuyoObs;
    const s = ai.start(obs, true);
    for (let k = 0; k < steps && s.step(); k++) {}
    const d = s.best()!;
    intents.push(d.intent);
    m.applyMove(0, MOVE_X[d.move], MOVE_ROT[d.move]);
    const p = m.players[0] as Player;
    m.advance();
    if (p.max_chain >= 2) return { chain: p.max_chain, moves: p.moves, intents, alive: p.alive };
  }
  return { chain: (m.players[0] as Player).max_chain, moves: m.players[0].moves, intents, alive: m.players[0].alive };
}

describe("solo builder bot", () => {
  it("is reachable by spec and thinks without a fixed end", () => {
    expect(resolveSpec("search:solo").preset).toBe(SIM_PRESETS.solo);
    expect(resolveSpec("search:solo_asap").preset).toBe(SIM_PRESETS.solo_asap);
    const light = makePreset({ ...SIM_PRESETS.solo, key: "t", label: "t", width: 12, depth: 5, futures: 2 });
    const ai = new SearchAI(light, 1);
    const m = new Match({ seed: 3, kinds: ["puyo"] });
    m.advance();
    const s = ai.start(m.observe(0) as PuyoObs, true);
    let n = 0;
    while (s.step() && n < 40) n++;
    expect(n).toBe(40); // still going: without "endless" this search stops after 8 futures
    expect(s.best()!.work).toBeGreaterThan(30);
  });

  it("keeps building, and fires before building would ruin the chain", () => {
    // a lighter search with the same policy, so the test runs quickly
    const p = makePreset({ ...SIM_PRESETS.solo, key: "t", label: "t", width: 24, depth: 7, futures: 3, endless: false });
    const res: Record<number, ReturnType<typeof firstChain>> = {};
    for (const seed of [11, 12]) {
      const r = res[seed] = firstChain(new SearchAI(p, seed), seed, 4);
      console.log(`seed ${seed}: first chain ${r.chain} after ${r.moves} pairs`);
      expect(r.alive).toBe(true);
      expect(r.intents.slice(0, -1).every((i) => i === "build")).toBe(true);
      expect(r.chain).toBeGreaterThanOrEqual(8);
    }
    // seed 11 without the rule: builds on past the point of no return, loses the top of the chain, fires an 8
    const off = firstChain(new SearchAI({ ...p, keep_fire: 0 }, 11), 11, 4);
    const on = res[11];
    console.log(`seed 11: ${off.chain}-chain building on, ${on.chain}-chain firing in time`);
    expect(on.chain).toBeGreaterThan(off.chain);

    // "Fire ASAP" sets off the chain it has as soon as it pops, long before the extending bot would
    const asap = makePreset({ ...SIM_PRESETS.solo_asap, key: "t", label: "t", width: 24, depth: 7, futures: 3, endless: false });
    const fast = firstChain(new SearchAI(asap, 11), 11, 4);
    console.log(`seed 11: fire ASAP ${fast.chain}-chain after ${fast.moves} pairs`);
    expect(fast.alive).toBe(true);
    expect(fast.chain).toBeGreaterThanOrEqual(2);
    expect(fast.moves).toBeLessThan(on.moves);
  }, 240000);
});
