/** When an AI that is still thinking plays: a Tetris AI once its reaction time is over, a Puyo AI after 6 frames. */
import { describe, it, expect } from "vitest";
import { Match } from "../src/puyo/engine";
import { AIController, AgentProxy, ThinkJob } from "../src/ai/controller";
import { fallback } from "../src/ai/base";
import type { Game, Obs } from "../src/types";

/** Plays the first piece with an AI whose search never ends but has an answer after `answer` frames. */
function firstPiece(kind: Game, answer: number, patient = false) {
  const m = new Match({ seed: 5, kinds: [kind] });
  const agent = {
    kind, delay_frames: 12, fast_delay_frames: 4, think_ms: 1e6, cancel() {},
    think: (o: Obs) => new ThinkJob(agent, o, 1e6),
  } as unknown as AgentProxy;
  const seat = new AIController(agent, 0, 2, kind, patient);
  const p = m.players[0];
  let spawn = -1, decided = -1;
  for (let f = 0; f < 400 && !p.moves; f++) {
    m.tick();
    p.gravity = !seat.wantsHold(m);
    seat.update(m);
    if (seat.job && spawn < 0) spawn = m.frame;
    if (seat.job && m.frame - spawn >= answer) seat.job.decision ??= fallback(seat.job.obs, "best so far");
    if (seat.decision && decided < 0) decided = m.frame - spawn;
  }
  return { decided, placed: p.moves };
}

describe("an AI that has not finished thinking", () => {
  it("Tetris: plays the best placement so far after its reaction time, or its first answer after that", () => {
    const quick = firstPiece("tetris", 3), slow = firstPiece("tetris", 30);
    expect(quick.decided).toBeGreaterThanOrEqual(11);
    expect(quick.decided).toBeLessThanOrEqual(13);
    expect(slow.decided).toBeGreaterThanOrEqual(30);
    expect(slow.decided).toBeLessThanOrEqual(32);
    expect([quick.placed, slow.placed]).toEqual([1, 1]);
  });

  it("Tetris in untimed mode: finishes its search first", () => {
    expect(firstPiece("tetris", 3, true)).toEqual({ decided: -1, placed: 0 });
  });

  it("Puyo: plays the best move so far after 6 frames", () => {
    expect(firstPiece("puyo", 3)).toEqual({ decided: 6, placed: 1 });
    expect(firstPiece("puyo", 20)).toEqual({ decided: 21, placed: 1 }); // (its first answer, seen a frame later)
  });

  it("Puyo in untimed mode: finishes its search, and its pair hovers", () => {
    expect(firstPiece("puyo", 3, true)).toEqual({ decided: -1, placed: 0 });
  });
});
