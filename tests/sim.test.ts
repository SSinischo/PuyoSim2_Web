import { describe, it, expect } from "vitest";
import * as core from "../src/puyo/core";
import { W, H, VIS } from "../src/puyo/rules";
import { PH_FALL } from "../src/puyo/engine";
import { Rng } from "../src/util/rng";
import { analyzeChain, encodePosition, decodePosition, firstPops } from "../src/sim/chain";
import { SimGame } from "../src/sim/game";
import { DEFAULT_SETTINGS, SimSettings } from "../src/sim/settings";

const settings = (o: Partial<SimSettings> = {}): SimSettings => ({ ...DEFAULT_SETTINGS, seed: 12345, ...o });
const set = (b: Int8Array, x: number, y: number, c: number) => (b[x * H + y] = c);

/** Column 0: R R R G; column 1: G G R G. The four reds pop, then the four greens meet and pop: a 2-chain. */
function twoChain(): Int8Array {
  const b = core.newBoard();
  set(b, 0, 0, 1); set(b, 0, 1, 1); set(b, 0, 2, 1); set(b, 0, 3, 2);
  set(b, 1, 0, 2); set(b, 1, 1, 2); set(b, 1, 2, 1); set(b, 1, 3, 2);
  return b;
}

function runFrames(g: SimGame, n: number) {
  for (let i = 0; i < n; i++) g.update(1000 / 60);
}

describe("sim chain analysis", () => {
  it("matches the rules kernel on random boards", () => {
    const rng = new Rng(7);
    const mark = new Int8Array(W * H), fall = new Int8Array(W * H), info = new Int32Array(4);
    let chains = 0;
    for (let t = 0; t < 400; t++) {
      const b = core.newBoard();
      for (let x = 0; x < W; x++) {
        const h = rng.integers(0, VIS + 1);
        for (let y = 0; y < h; y++) b[x * H + y] = rng.random() < 0.08 ? 6 : 1 + rng.integers(0, 4);
      }
      const ref = b.slice();
      const score = core.resolve(ref, mark, fall, info, 0);
      const r = analyzeChain(b, 70);
      expect(r.score).toBe(score);
      expect(r.chain).toBe(info[0]);
      expect(core.boardToString(r.board)).toBe(core.boardToString(ref));
      if (r.chain > 1) chains++;
    }
    expect(chains).toBeGreaterThan(5);
  });

  it("breaks a 2-chain into links with bonuses and garbage", () => {
    const r = analyzeChain(twoChain(), 70);
    expect(r.chain).toBe(2);
    expect(r.links[0]).toMatchObject({ n: 1, popped: 4, cp: 0, cb: 0, gb: 0, bonus: 1, score: 40 });
    expect(r.links[1]).toMatchObject({ n: 2, popped: 4, cp: 8, bonus: 8, score: 320, total: 360 });
    expect(r.garbage).toBe(5);
    expect(r.leftover).toBe(360 - 5 * 70);
    expect(r.links[1].groups).toEqual([{ color: 2, size: 4 }]);
  });

  it("highlights the first pops", () => {
    const m = firstPops(twoChain())!;
    expect(m[0 * H + 0] + m[0 * H + 1] + m[0 * H + 2] + m[1 * H + 2]).toBe(4);
    expect(m[1 * H + 0]).toBe(0);
  });

  it("encodes and decodes positions", () => {
    const pos = { board: core.boardToString(twoChain()), queue: [[1, 2], [3, 3]] as [number, number][] };
    const back = decodePosition("#" + encodePosition(pos))!;
    expect(back).toEqual(pos);
    expect(decodePosition("#b=9&q=")).toBeNull();
  });
});

describe("sim game", () => {
  it("drops the pair in Paused mode, and undo/redo step through placements", () => {
    const g = new SimGame(settings({ mode: "paused", chain_speed: 0 }));
    expect(g.p.phase).toBe(PH_FALL);
    runFrames(g, 30);
    expect(g.p.moves).toBe(0); // the pair waits
    g.press("left");
    g.release("left");
    g.press("hard");
    runFrames(g, 3);
    expect(g.p.moves).toBe(1);
    expect(core.countBlobs(g.p.board)).toBe(2);
    expect(g.p.board[1 * H]).not.toBe(0);
    g.press("hard");
    runFrames(g, 3);
    expect(g.p.moves).toBe(2);
    expect(g.canUndo()).toBe(true);
    g.undo();
    expect(g.p.moves).toBe(1);
    expect(core.countBlobs(g.p.board)).toBe(2);
    g.undo();
    expect(g.p.moves).toBe(0);
    expect(g.canUndo()).toBe(false);
    g.redo();
    g.redo();
    expect(g.p.moves).toBe(2);
    expect(core.countBlobs(g.p.board)).toBe(4);
  });

  it("simulates an edited chain, steps link by link and goes back", () => {
    const g = new SimGame(settings({ mode: "edit", chain_speed: 0 }));
    g.editBoard.set(twoChain());
    g.run(true);
    runFrames(g, 2);
    expect(g.halted).toBe(true); // stopped before link 1
    expect(g.ep!.chain).toBe(0);
    g.resume();
    runFrames(g, 2);
    expect(g.halted).toBe(true); // stopped before link 2
    expect(g.ep!.chain).toBe(1);
    g.resume();
    runFrames(g, 2);
    expect(g.editState).toBe("done");
    expect(g.editReport!.chain).toBe(2);
    expect(g.editReport!.done).toBe(true);
    expect(g.ep!.chain_score).toBe(360);
    expect(g.p.score).toBe(0); // the simulation does not touch the game
    g.back();
    expect(g.editState).toBe("editing");
    expect(core.boardToString(g.editBoard)).toBe(core.boardToString(twoChain()));
    g.undo(); // nothing to undo in the edit history: stays
    expect(core.boardToString(g.editBoard)).toBe(core.boardToString(twoChain()));
  });

  it("paints with strokes and undoes them", () => {
    const g = new SimGame(settings({ mode: "edit" }));
    g.brush = 3;
    g.beginStroke(0, 0);
    g.strokeAt(1, 0);
    g.endStroke();
    expect(g.editBoard[0]).toBe(3);
    expect(g.editBoard[H]).toBe(3);
    g.beginStroke(0, 0); // same colour: erases
    g.endStroke();
    expect(g.editBoard[0]).toBe(0);
    g.undo();
    expect(g.editBoard[0]).toBe(3);
    g.undo();
    expect(core.countBlobs(g.editBoard)).toBe(0);
    g.redo();
    expect(core.countBlobs(g.editBoard)).toBe(2);
    g.paintQueue(0, 1);
    expect(g.m.pair(g.p.pair_idx)[1]).toBe(3);
  });

  it("plays on from the edited board", () => {
    const g = new SimGame(settings({ mode: "edit", chain_speed: 0 }));
    g.editBoard.set(twoChain());
    g.setMode("paused");
    runFrames(g, 2);
    expect(g.p.phase).toBe(PH_FALL);
    expect(g.report!.chain).toBe(2);
    expect(g.p.score).toBe(360);
    expect(core.countBlobs(g.p.board)).toBe(0);
  });

  it("stops between links in play when stepping through chains", () => {
    const g = new SimGame(settings({ mode: "edit", chain_speed: 4, step_chains: true }));
    g.editBoard.set(twoChain());
    g.setMode("paused");
    runFrames(g, 5);
    expect(g.halted).toBe(true);
    expect(g.p.chain).toBe(0);
    g.resume();
    runFrames(g, 60);
    expect(g.halted).toBe(true);
    expect(g.p.chain).toBe(1);
    expect(g.report!.chain).toBe(2);
    g.resume();
    runFrames(g, 120);
    expect(g.halted).toBe(false);
    expect(g.p.phase).toBe(PH_FALL);
    expect(g.p.score).toBe(360);
  });

  it("plays a move index at once (the bot's move)", () => {
    const g = new SimGame(settings({ mode: "paused", chain_speed: 0 }));
    const [a, c] = g.m.pair(0);
    expect(g.playMove(6 + 4)).toBe(true); // axis in column 4, partner to its right
    runFrames(g, 3);
    expect(g.p.moves).toBe(1);
    expect(g.p.board[4 * H]).toBe(a);
    expect(g.p.board[5 * H]).toBe(c);
    expect(g.p.phase).toBe(PH_FALL);
    expect(g.playMove(99)).toBe(false);
    g.setMode("edit");
    expect(g.playMove(0)).toBe(false);
  });

  it("saves and restores a game", () => {
    const g = new SimGame(settings({ mode: "paused", chain_speed: 0 }));
    for (let i = 0; i < 3; i++) {
      g.press("hard");
      runFrames(g, 3);
    }
    const saved = JSON.parse(JSON.stringify(g.serialize()));
    const h = new SimGame(settings({ mode: "paused" }));
    expect(h.restoreSaved(saved)).toBe(true);
    expect(core.boardToString(h.p.board)).toBe(core.boardToString(g.p.board));
    expect(h.p.pair_idx).toBe(g.p.pair_idx);
    expect(h.p.piece!.ca).toBe(g.p.piece!.ca);
    expect(h.restoreSaved({ ...saved, colors: 5 })).toBe(false);
  });
});
