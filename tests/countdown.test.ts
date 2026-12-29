import { describe, expect, it } from "vitest";
import { SimGame } from "../src/sim/game";
import { DEFAULT_SETTINGS } from "../src/sim/settings";
import { TLabGame } from "../src/tlab/game";
import { DEFAULT_TLAB_SETTINGS } from "../src/tlab/settings";
import { COUNTDOWN_FRAMES, GO_FRAMES } from "../src/util/countdown";
import { deepClone } from "../src/util/clone";

const FRAME = 1000 / 60 + 1e-6;
const LABS: [string, (mode?: string) => SimGame | TLabGame, string][] = [
  ["Puyo Lab", (mode = "paused") => new SimGame({ ...deepClone(DEFAULT_SETTINGS), mode } as any), "score_rush"],
  ["Tetris Lab", (mode = "paused") => new TLabGame({ ...deepClone(DEFAULT_TLAB_SETTINGS), mode } as any), "ultra_surge"],
];

describe.each(LABS)("countdown of the %s", (_, make, challenge) => {
  const run = (g: SimGame | TLabGame, frames: number) => {
    for (let i = 0; i < frames; i++) g.update(FRAME);
  };

  it("runs before an untouched game goes live, and the game stands still", () => {
    const g = make();
    expect(g.countdown.text()).toBeNull(); // paused: the piece waits anyway
    g.setMode("live");
    expect(g.countdown.text()).toEqual(["3", 0]);
    const frame = g.m.frame, x = g.p.piece!.x;
    run(g, 70);
    expect(g.countdown.text()![0]).toBe("2");
    // no key, tap or bot move gets in early
    g.press("left");
    g.release("left");
    g.press("hard");
    expect(g.moveTo(0)).toBe(false);
    run(g, COUNTDOWN_FRAMES - 70);
    expect(g.countdown.text()).toEqual(["GO!", 0]);
    expect(g.m.frame).toBe(frame);
    run(g, GO_FRAMES);
    expect(g.countdown.text()).toBeNull();
    expect(g.m.frame).toBe(frame + GO_FRAMES);
    expect(g.p.moves).toBe(0);
    expect(g.p.piece!.x).toBe(x);
  });

  it("runs again for a new game, but not after a pause", () => {
    const g = make("live");
    expect(g.countdown.left).toBe(COUNTDOWN_FRAMES);
    run(g, COUNTDOWN_FRAMES + 5);
    g.setMode("paused");
    g.setMode("live");
    expect(g.countdown.left).toBe(0);
    g.newGame();
    run(g, 30);
    g.newGame();
    expect(g.countdown.left).toBe(COUNTDOWN_FRAMES);
    g.setMode("paused");
    expect(g.countdown.text()).toBeNull();
    // a piece placed while paused: the game has started
    g.press("hard");
    run(g, 200);
    expect(g.p.moves).toBe(1);
    g.setMode("live");
    expect(g.countdown.left).toBe(0);
  });

  it("does not run for a saved game that has started, and does for an untouched one", () => {
    const g = make();
    const fresh = g.serialize() as any;
    g.press("hard");
    run(g, 200);
    const saved = g.serialize() as any;
    expect(saved.moves).toBe(1);
    const later = make("live");
    expect(later.restoreSaved(saved)).toBe(true);
    expect(later.countdown.left).toBe(0);
    expect(later.restoreSaved(fresh)).toBe(true);
    expect(later.countdown.left).toBe(COUNTDOWN_FRAMES);
  });

  it("holds the clock of a challenge", () => {
    const g = make();
    (g.s.challenge as any).id = challenge;
    g.newGame();
    const left = g.ch.remainingMs;
    run(g, COUNTDOWN_FRAMES);
    expect([g.ch.remainingMs, g.ch.elapsedMs, g.playMs]).toEqual([left, 0, 0]);
    run(g, 2);
    expect(g.ch.remainingMs).toBeLessThan(left);
  });
});
