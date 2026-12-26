/** The search AIs decide what the desktop app's decide: the same move, value, plan and reasons on stored positions, with the
 * same random numbers, and whole games run the same (tools/decisions_from_desktop.py). */
import { describe, it, expect } from "vitest";
import { buildAgent } from "../src/ai/thinker";
import { resolveSpec } from "../src/ai/agents";
import { KERNEL_SOURCE } from "../src/ai/kernelData";
import { Match } from "../src/puyo/engine";
import { MOVE_ROT, MOVE_X } from "../src/puyo/rules";
import { TSCALE } from "../src/tetris/presets";
import { tmoveFromList } from "../src/types";
// @ts-expect-error (a script without types)
import { sourceHash } from "../tools/build_kernel.mjs";
import type { AnyDecision, Game, Obs, TMove } from "../src/types";
import positions from "./data/positions.json";
import decisions from "./data/decisions.json";

type Stored = [any, string, number, string, any[], number[]]; // move, intent, value, note, plan, values of the candidates

function observation(d: any): Obs {
  const field = (kind: string | null, b: number[]) => (kind === "tetris" ? Uint16Array : Int8Array).from(b);
  return { ...d, board: field(d.kind, d.board), opp_board: d.opp_board && field(d.kind === "puyo" ? "puyo" : d.opp_kind, d.opp_board) };
}

function agent(game: Game, name: string, seed: number) {
  const kind = (game === "tetris" ? "t" : "") + (name.includes("builtin-") ? "custom" : "search");
  const cfg = resolveSpec(`${kind}:${name}`, game);
  return buildAgent(cfg.game === "tetris" ? { ...cfg, preset: { ...cfg.preset, noise: 0 } } : cfg, seed); // (as recorded)
}

function decide(ai: ReturnType<typeof buildAgent>, o: Obs): AnyDecision {
  const s = ai.start(o);
  let more = true;
  let d: AnyDecision | null = null;
  while (more) {
    more = s.step();
    d = s.best(); // (the desktop decides after every step, and a decision draws random numbers)
  }
  return d!;
}

/** A number that changes with any cell of a field. */
const check = (b: ArrayLike<number>) => Array.from(b).reduce((h, v) => (h * 31 + v) % 1000003, 7);

function compare(d: AnyDecision, want: Stored, where: string) {
  const move = (m: number | TMove) => (typeof m === "number" ? m : [+m.hold, m.x, m.y, m.rot, m.spin]);
  const values = d.candidates.map((c) => c[1]);
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
  expect(values.length, where).toBe(want[5].length);
  expect(values.every((v, i) => near(v, want[5][i])) && near(d.value, want[2]), `${where}: values ${values} instead of ${want[5]}`).toBe(true);
  if (d.kind === "tetris" && values[0] === values[1]) return; // equally good: the desktop may name another one first
  expect([move(d.move), d.intent, d.note, d.plan.map(move)], where).toEqual([want[0], want[1], want[3], want[4]]);
}

describe("the same AIs as the desktop app", () => {
  it("has the kernel of the sources in kernel/", () => {
    expect(KERNEL_SOURCE, "run: npm run kernel").toBe(sourceHash());
  });

  for (const game of ["puyo", "tetris"] as const) {
    for (const [name, list] of Object.entries(decisions[game])) {
      it(`${game}: ${name}`, () => {
        list.forEach((want, i) => compare(decide(agent(game, name, 1000 + i), observation(positions[game][i])), want as any as Stored, `position ${i}`));
      });
    }
  }

  for (const [name, { seed, moves }] of Object.entries(decisions.openings)) {
    it(`tetris: ${name} remembers what it is building`, () => {
      const ai = agent("tetris", name, seed);
      moves.forEach(([o, want], i) => compare(decide(ai, observation(o)), want as any as Stored, `piece ${i + 1}`));
    });
  }

  for (const g of decisions.games) {
    const kinds = g.kinds as Game[];
    it(`a whole game, ${kinds.join(" against ")}: the same fields, garbage, scores, moves and winner`, () => {
      const m = new Match({ seed: g.seed, kinds });
      const ais = kinds.map((k, i) => agent(k, g.level, g.seed * 2 + i));
      g.moves.forEach(([state, move, value]: any, k) => {
        const i = m.advance()!;
        const o = m.observe(i);
        const incoming = o.incoming_final || (o.kind === "tetris" && o.incoming) || 0;
        expect([i, m.frame, check(o.board), check(o.opp_board!), o.pending, incoming, o.opp_pending, o.score, o.opp_score], `move ${k + 1}`).toEqual(state);
        const d = decide(ais[i], o);
        expect(d.value, `move ${k + 1}`).toBeCloseTo(value, 3);
        if (d.kind === "tetris") m.applyTMove(i, tmoveFromList(move), TSCALE.find(g.level)!.delay);
        else m.applyMove(i, MOVE_X[move], MOVE_ROT[move]);
      });
      expect([m.advance(), m.winner]).toEqual([null, g.winner]);
    });
  }
});
