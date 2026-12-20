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

import { TLabGame, encodeTPosition, decodeTPosition } from "../src/tlab/game";
import { DEFAULT_TLAB_SETTINGS } from "../src/tlab/settings";
import { GARBAGE_COLOR, H as TH, W as TW } from "../src/tetris/rules";

describe("Tetris Lab", () => {
  it("encodes and decodes Tetris Lab positions with hold and queue", () => {
    const g = new TLabGame({ ...DEFAULT_TLAB_SETTINGS, mode: "edit" });
    g.brush = 3;
    g.beginStroke(0, 0);
    g.strokeAt(1, 0);
    g.endStroke();
    g.p.hold_piece = 2; // T
    const pos = g.position(5);
    const enc = encodeTPosition(pos);
    const dec = decodeTPosition("#" + enc)!;
    expect(dec.hold).toBe(2);
    expect(dec.queue).toEqual(pos.queue);
    expect(dec.board).toBe(pos.board);
    expect(decodeTPosition("#tb=invalid")).toBeNull();
  });

  it("supports board editing, garbage row injection, clearing full rows, and undo/redo", () => {
    const g = new TLabGame({ ...DEFAULT_TLAB_SETTINGS, mode: "edit" });
    // paint an entire bottom row
    g.brush = 1;
    g.beginStroke(0, 0);
    for (let x = 1; x < TW; x++) g.strokeAt(x, 0);
    g.endStroke();
    expect(g.editColors[0]).toBe(1);
    expect(g.canUndo()).toBe(true);
    g.clearFullEditRows();
    expect(g.editColors[0]).toBe(0);
    g.undo();
    expect(g.editColors[0]).toBe(1);
    g.redo();
    expect(g.editColors[0]).toBe(0);
    g.addEditGarbageRow();
    let garbCells = 0;
    for (let x = 0; x < TW; x++) if (g.editColors[x * TH + 0] === GARBAGE_COLOR) garbCells++;
    expect(garbCells).toBe(TW - 1);
  });

  it("Opening Trainer deals a buildable TKI bag and steps cleanly through the stage", () => {
    const g = new TLabGame({
      ...DEFAULT_TLAB_SETTINGS,
      mode: "opener",
      opener_target: "TKI",
      opener_smart_bag: true,
      opener_guided: true,
    });
    expect(g.opener.plan).not.toBeNull();
    expect(g.opener.plan!.stage.opener).toBe("TKI");
    const firstTotal = g.opener.total;
    expect(firstTotal).toBeGreaterThanOrEqual(5);
    // Play recommended moves step-by-step
    let steps = 0;
    while (g.opener.plan && g.opener.plan.moves.length && steps < 10) {
      const ok = g.playMove(g.opener.plan.moves[0]);
      expect(ok).toBe(true);
      // advance past ARE / clear delay
      for (let i = 0; i < 60 && g.p.phase !== PH_FALL; i++) g.update(20);
      steps++;
    }
    expect(steps).toBeGreaterThanOrEqual(5);
    expect(g.opener.mistakes).toBe(0);
  });

  it("Cheese Carver seeds messy garbage and Ultra Surge records modifier-scoped high scores", () => {
    const cheese = new TLabGame({
      ...DEFAULT_TLAB_SETTINGS,
      challenge: { ...DEFAULT_TETRIS_CHALLENGE, id: "cheese_carver", target_lines: 10, cheese_height: 5 },
    });
    expect(cheese.ch.active).toBe(true);
    expect(cheese.ch.cheeseSpawned).toBe(5);

    const ultra = new TLabGame({
      ...DEFAULT_TLAB_SETTINGS,
      challenge: { ...DEFAULT_TETRIS_CHALLENGE, id: "ultra_surge", time_limit: 15 },
    });
    ultra.press("hard");
    ultra.update(40);
    expect(ultra.p.score).toBeGreaterThan(0);
    ultra.update(16000);
    expect(ultra.ch.finished).toBe(true);
    expect(ultra.ch.record).not.toBeNull();
    expect(ultra.ch.record!.bucket.modeId).toBe("ultra_surge");
  });
});

import { DEFAULT_LAYOUTS } from "../src/sim/layout";
import { DEFAULT_TLAYOUTS } from "../src/tlab/layout";

describe("PC view layout & linear Tetris queue", () => {
  it("hides touch pads and maximizes board & stats space in PC layout", () => {
    const ppc = DEFAULT_LAYOUTS.pc;
    expect(ppc.move.visible).toBe(false);
    expect(ppc.rotate.visible).toBe(false);
    expect(ppc.board.h).toBeGreaterThan(0.85);
    expect(ppc.info.w).toBeGreaterThan(0.35);

    const tpc = DEFAULT_TLAYOUTS.pc;
    expect(tpc.move.visible).toBe(false);
    expect(tpc.rotate.visible).toBe(false);
    expect(tpc.hold.visible).toBe(false);
    expect(tpc.board.h).toBeGreaterThan(0.85);
    expect(tpc.queue.h).toBeGreaterThan(0.85);
    expect(tpc.queue.w).toBeLessThan(0.16); // tall narrow vertical linear column
  });
});
