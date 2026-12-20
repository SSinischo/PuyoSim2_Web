import { describe, expect, it, beforeEach } from "vitest";
import { analyzeChainDims, CustomPuyoMatch, newBoardDims } from "../src/sim/customPuyo";
import { encodePosition, decodePosition } from "../src/sim/chain";
import { canonicalKey, recordScore, getBucket, clearBucket, listModeBuckets } from "../src/sim/highscores";
import { puyoModifierScope, tetrisModifierScope, DEFAULT_PUYO_CHALLENGE, DEFAULT_TETRIS_CHALLENGE } from "../src/sim/challenges";
import { SimGame } from "../src/sim/game";
import { DEFAULT_SETTINGS } from "../src/sim/settings";
import { PH_FALL } from "../src/puyo/phases";

describe("custom Puyo board sizes (Tiny Puyo & arbitrary)", () => {
  it("resolves chains accurately on Tiny Puyo 10x18 board", () => {
    const cols = 10, vis = 18, h = vis + 1;
    const b = newBoardDims(cols, h);
    // col 8: [G, R, R, R, G], col 9: [G, G, R] -> R at (8,1..3)+(9,2) pops (4); top G at (8,4) falls to (8,1) connecting (8,0),(9,0),(9,1) = 4 G!
    b[8 * h + 0] = 2;
    b[8 * h + 1] = 1;
    b[8 * h + 2] = 1;
    b[8 * h + 3] = 1;
    b[8 * h + 4] = 2;
    b[9 * h + 0] = 2;
    b[9 * h + 1] = 2;
    b[9 * h + 2] = 1;
    const res = analyzeChainDims(b, cols, vis, 70);
    expect(res.chain).toBe(2);
    expect(res.links[0].popped).toBe(4);
    expect(res.links[1].popped).toBe(4);
    expect(res.allClear).toBe(true);
  });

  it("encodes and decodes custom-sized position links", () => {
    const b = newBoardDims(10, 19);
    b[9 * 19 + 0] = 3;
    let s = "";
    for (let i = 0; i < b.length; i++) s += String(b[i]);
    const enc = encodePosition({ board: s, queue: [[1, 2]], cols: 10, rows: 18 });
    expect(enc).toContain("w=10&h=18");
    const dec = decodePosition("#" + enc)!;
    expect(dec.cols).toBe(10);
    expect(dec.rows).toBe(18);
    expect(dec.board.length).toBe(10 * 19);
    expect(dec.board[9 * 19]).toBe("3");
  });

  it("drives a Tiny Puyo 10x18 game through placement and popping", () => {
    const m = new CustomPuyoMatch({ cols: 10, vis: 18, seed: 42 });
    const p = m.players[0];
    p.spawn();
    expect(p.piece?.x).toBe(4); // center of 10-wide board
    expect(p.piece?.y).toBe(17);
    p.shift(1);
    expect(p.piece?.x).toBe(5);
    p.inp.hard = true;
    m.rules.hard_drop = true;
    m.tick();
    expect(p.moves).toBe(1);
  });
});

describe("modifier-scoped high scores", () => {
  const clearAll = () => {
    for (const g of ["puyo", "tetris"] as const) {
      for (const b of listModeBuckets(g)) clearBucket(b.key);
    }
  };
  beforeEach(clearAll);

  it("isolates 2-minute vs 5-minute time limits into separate buckets", () => {
    const baseRules = { cols: 6, rows: 12, colors: 4, first3: 2, target_points: 70, fever: false, fall_interval: 16 };
    const s2 = puyoModifierScope({ ...DEFAULT_PUYO_CHALLENGE, id: "score_rush", time_limit: 120 }, baseRules);
    const s5 = puyoModifierScope({ ...DEFAULT_PUYO_CHALLENGE, id: "score_rush", time_limit: 300 }, baseRules);
    expect(s2.key).not.toBe(s5.key);

    recordScore({
      game: "puyo", modeId: "score_rush", modeName: "Score Rush", mods: s5.mods, modLabel: s5.label,
      metric: "score", lowerIsBetter: false,
      entry: { value: 99999, elapsedMs: 300000, pieces: 120, date: 1000, summary: "5m run" },
    });
    // 2-minute bucket must be completely empty!
    expect(getBucket(s2.key)).toBeNull();
    expect(getBucket(s5.key)?.entries[0].value).toBe(99999);
  });

  it("isolates Classic 6x12 vs Tiny Puyo 10x18 and Tetris Hold On vs Off", () => {
    const classic = puyoModifierScope({ ...DEFAULT_PUYO_CHALLENGE, id: "score_rush", time_limit: 120 },
      { cols: 6, rows: 12, colors: 4, first3: 2, target_points: 70, fever: false, fall_interval: 16 });
    const tiny = puyoModifierScope({ ...DEFAULT_PUYO_CHALLENGE, id: "score_rush", time_limit: 120 },
      { cols: 10, rows: 18, colors: 4, first3: 2, target_points: 70, fever: false, fall_interval: 16 });
    expect(classic.key).not.toBe(tiny.key);

    const tHold = tetrisModifierScope({ ...DEFAULT_TETRIS_CHALLENGE, id: "flash_sprint", target_lines: 40 },
      { randomizer: "bag", hold: true, next_count: 5, gravity: 36, tspin_minis: true, b2b_bonus: 1, combo_table: "ppt" });
    const tNoHold = tetrisModifierScope({ ...DEFAULT_TETRIS_CHALLENGE, id: "flash_sprint", target_lines: 40 },
      { randomizer: "bag", hold: false, next_count: 5, gravity: 36, tspin_minis: true, b2b_bonus: 1, combo_table: "ppt" });
    expect(tHold.key).not.toBe(tNoHold.key);
    expect(canonicalKey("tetris", "flash_sprint", { a: 1, b: 2 })).toBe(canonicalKey("tetris", "flash_sprint", { b: 2, a: 1 }));
  });

  it("ranks fastest time first for lowerIsBetter sprint modes", () => {
    const scope = tetrisModifierScope({ ...DEFAULT_TETRIS_CHALLENGE, id: "flash_sprint", target_lines: 40 },
      { randomizer: "bag", hold: true, next_count: 5, gravity: 36, tspin_minis: true, b2b_bonus: 1, combo_table: "ppt" });
    const r1 = recordScore({
      game: "tetris", modeId: "flash_sprint", modeName: "40-Line Flash", mods: scope.mods, modLabel: scope.label,
      metric: "time_ms", lowerIsBetter: true,
      entry: { value: 62000, elapsedMs: 62000, pieces: 105, date: 1, summary: "105 pcs" },
    });
    expect(r1.isNewBest).toBe(true);
    const r2 = recordScore({
      game: "tetris", modeId: "flash_sprint", modeName: "40-Line Flash", mods: scope.mods, modLabel: scope.label,
      metric: "time_ms", lowerIsBetter: true,
      entry: { value: 48500, elapsedMs: 48500, pieces: 102, date: 2, summary: "102 pcs" },
    });
    expect(r2.isNewBest).toBe(true);
    expect(r2.rank).toBe(1);
    expect(r2.bucket.entries.map((e) => e.value)).toEqual([48500, 62000]);
  });

  it("completes a Puyo Score Rush challenge when time expires and records the score", () => {
    const s = { ...DEFAULT_SETTINGS, challenge: { ...DEFAULT_PUYO_CHALLENGE, id: "score_rush" as const, time_limit: 15 } };
    const g = new SimGame(s);
    expect(g.ch.active).toBe(true);
    expect(g.p.phase).toBe(PH_FALL);
    // drop one piece so score > 0
    g.press("hard");
    g.update(50);
    expect(g.p.score).toBeGreaterThan(0);
    // expire timer
    g.update(16000);
    expect(g.ch.finished).toBe(true);
    expect(g.ch.record).not.toBeNull();
    expect(g.ch.record!.isNewBest).toBe(true);
  });
});
