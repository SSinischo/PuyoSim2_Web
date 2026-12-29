import { beforeEach, describe, expect, it } from "vitest";
import { Match, PH_FALL } from "../src/puyo/engine";
import { H, defaultTiming, linkFrames, withoutAnimations } from "../src/puyo/rules";
import { defaultTetrisTiming, withoutTetrisAnimations, W as TW } from "../src/tetris/rules";
import { puyoModifierScope, tetrisModifierScope, DEFAULT_PUYO_CHALLENGE, DEFAULT_TETRIS_CHALLENGE } from "../src/sim/challenges";
import { SimGame } from "../src/sim/game";
import { DEFAULT_SETTINGS, loadSettings } from "../src/sim/settings";
import { TLabGame } from "../src/tlab/game";
import { DEFAULT_TLAB_SETTINGS, loadTLabSettings } from "../src/tlab/settings";
import { GameSession } from "../src/session";
import { Settings } from "../src/settings";
import { deepClone } from "../src/util/clone";
import { STILL_POPUP, popupFrame, saveNoAnimations } from "../src/util/animations";

const FRAME = 1000 / 60 + 1e-6;
beforeEach(() => saveNoAnimations(false));

/** A pair whose axis pops four on the left wall; the blobs above then make a second link. */
function setUpChain(board: Int8Array, piece: any) {
  const a = piece.ca, c = [1, 2, 3, 4].find((k) => k !== a)!;
  piece.cc = c;
  for (let y = 0; y < 3; y++) board[y] = a;
  board[H] = board[H + 1] = board[2 * H] = c;
  piece.x = 0;
  piece.rot = 0;
}

describe("no animations", () => {
  it("resolves a whole chain in the frame of the lock, with the same result as at the normal pace", () => {
    const run = (instant: boolean) => {
      const t = defaultTiming();
      const m = new Match({ seed: 5, timing: instant ? withoutAnimations(t) : t });
      const p = m.players[0] as any, q = m.players[1] as any;
      m.tick();
      while (p.phase !== PH_FALL) m.tick();
      setUpChain(p.board, p.piece);
      for (let i = 0; i < 200 && p.moves === 0; i++) {
        p.inp.down = true;
        m.tick();
      }
      p.inp.clear();
      const locked = m.frame;
      for (let i = 0; i < 1000 && p.phase !== PH_FALL; i++) m.tick();
      return { frames: m.frame - locked, rest: [p.chains, p.score, p.sent, q.pending + q.incoming, Array.from(p.board), p.pair_idx] };
    };
    const slow = run(false), fast = run(true);
    expect(slow.rest[0]).toEqual([2]);
    expect(fast.rest).toEqual(slow.rest);
    expect(fast.frames).toBe(0);
    expect(slow.frames).toBeGreaterThan(2 * 82);
    expect(linkFrames(withoutAnimations(defaultTiming()))).toBe(1); // 0 would read as "not known"
  });

  it("clears lines and brings garbage and the next piece at once", () => {
    const m = new Match({ seed: 3, kinds: ["tetris", "puyo"], ttiming: withoutTetrisAnimations(defaultTetrisTiming()),
      timing: withoutAnimations(defaultTiming()) });
    const t = m.players[0] as any;
    m.tick();
    t.board[0] = (1 << TW) - 1 - (1 << t.piece.cells()[0][0]);
    t.receive(2, 1, true);
    t.inp.hard = true;
    m.tick();
    expect(t.moves).toBe(1);
    expect(t.received).toBe(2);
    expect(t.phase).toBe(PH_FALL);
    expect(t.piece).not.toBeNull();
  });

  it("is off by default, one switch for every page, and never saved into the timing", () => {
    const s = new Settings();
    expect(s.gameTiming().map((t) => t.instant)).toEqual([false, false]);
    expect(loadSettings().no_animations || loadTLabSettings().no_animations).toBe(false);
    saveNoAnimations(true);
    expect(s.gameTiming().map((t) => t.instant)).toEqual([true, true]);
    expect(loadSettings().no_animations && loadTLabSettings().no_animations).toBe(true);
    expect(s.timing()).toEqual(defaultTiming());
  });

  it("takes popups away on the VS page, also while the game's clock stands still", () => {
    saveNoAnimations(true);
    const s = new Settings();
    Object.assign(s.d, { p1: "human", p2: "none", untimed: true, seed: "7", save_replays: false });
    const g = new GameSession(s);
    g.countdown = 0;
    const p = g.match.players[0] as any;
    for (let i = 0; i < 5; i++) g.tick();
    setUpChain(p.board, p.piece);
    for (let i = 0; i < 60 && p.moves === 0; i++) {
      p.inp.down = true;
      g.press("down");
      g.tick();
    }
    g.release("down");
    expect(p.chains).toEqual([2]);
    expect(p.phase).toBe(PH_FALL);
    expect(g.popups[0].text).toBe("ALL CLEAR"); // (the chain empties the field)
    const frame = g.match.frame;
    for (let i = 0; i < STILL_POPUP; i++) {
      g.tick();
      g.advanceFx(1);
    }
    expect(g.match.frame).toBe(frame);
    expect(g.popups[0]).toBeNull();
    g.close();
  });

  it("draws popups standing still", () => {
    const pop = { frame: 100 };
    expect([100, 120, 144].map((f) => popupFrame(pop, f, true))).toEqual([144, 144, 144]);
    expect(popupFrame(pop, 145, true) - pop.frame).toBeGreaterThan(85);
    expect(popupFrame(pop, 120, false)).toBe(120);
  });

  it.each(["free", "score_rush"])("Puyo Lab: the next pair is there in the frame of the lock (%s)", (challenge) => {
    const g = new SimGame({ ...deepClone(DEFAULT_SETTINGS), mode: "live", no_animations: true } as any);
    g.s.challenge.id = challenge as any;
    g.newGame(5);
    for (let i = 0; i < 400 && g.countdown.text(); i++) g.update(FRAME);
    const p = g.p as any;
    setUpChain(p.board, p.piece);
    g.press("left"); // a short tap in the frame of the lock must not count the chain's time as holding the key
    g.press("hard");
    g.update(FRAME);
    expect(p.chains).toEqual([2]);
    expect(p.moves).toBe(1);
    expect(p.phase).toBe(PH_FALL);
    const x = p.piece.x;
    g.update(FRAME);
    g.release("left");
    g.update(FRAME);
    expect(p.piece.x).toBe(x);
  });

  it("Puyo Lab: stepping through a chain and simulating an edited board still stop where they should", () => {
    const g = new SimGame({ ...deepClone(DEFAULT_SETTINGS), mode: "paused", no_animations: true, step_chains: true } as any);
    g.newGame(5);
    const p = g.p as any;
    setUpChain(p.board, p.piece);
    g.press("hard");
    g.update(FRAME);
    expect(p.chain).toBe(1);
    expect(g.halted).toBe(true);
    g.resume();
    g.update(FRAME);
    expect(p.chains).toEqual([2]);
    expect(p.phase).toBe(PH_FALL);
  });

  it("Tetris Lab: the next piece is there in the frame of the lock, and undo follows the switch", () => {
    const g = new TLabGame({ ...deepClone(DEFAULT_TLAB_SETTINGS), mode: "paused", no_animations: true } as any);
    g.newGame(5);
    g.press("hard");
    g.update(FRAME);
    expect(g.p.moves).toBe(1);
    expect(g.p.phase).toBe(PH_FALL);
    g.s.no_animations = false;
    g.syncRules();
    g.undo();
    expect(g.m.ttiming.are).toBe(7);
    expect(g.m.ttiming.instant).toBe(false);
  });

  it("keeps high scores apart, and older ones where they were", () => {
    const pr = { cols: 6, rows: 12, colors: 4, first3: 2, target_points: 70, fever: false, fall_interval: 16 };
    const tr = { randomizer: "bag", hold: true, next_count: 5, gravity: 36, tspin_minis: true, b2b_bonus: 1, combo_table: "ppt" };
    const pc = { ...DEFAULT_PUYO_CHALLENGE, id: "score_rush" as const }, tc = { ...DEFAULT_TETRIS_CHALLENGE, id: "flash_sprint" as const };
    for (const scope of [(n?: boolean) => puyoModifierScope(pc, { ...pr, no_animations: n }), (n?: boolean) => tetrisModifierScope(tc, { ...tr, no_animations: n })]) {
      expect(scope(false).key).toBe(scope().key);
      expect(scope(true).key).not.toBe(scope().key);
      expect(scope(true).label).toContain("No animations");
    }
  });
});
