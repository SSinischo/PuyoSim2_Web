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
    g.countdown.left = 0;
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
    ultra.countdown.left = 0;
    ultra.press("hard");
    ultra.update(40);
    expect(ultra.p.score).toBeGreaterThan(0);
    ultra.update(16000);
    expect(ultra.ch.finished).toBe(true);
    expect(ultra.ch.record).not.toBeNull();
    expect(ultra.ch.record!.bucket.modeId).toBe("ultra_surge");
  });
});

import { defaultLayout } from "../src/sim/layout";
import { defaultTLayout } from "../src/tlab/layout";
import { boardGeo, drawSideQueue, queueHit } from "../src/sim/render";
import { tboardGeo, drawTetrisSides, hitTestTQueue } from "../src/tlab/render";
import { drawNextQueue, NEXT_PAIR_RIGHT } from "../src/ui/board";
import { drawTetrisHold, drawTetrisNext, HOLD_LEFT, NEXT_RIGHT, SCALE } from "../src/ui/tboard";

/** A canvas context that accepts every call and draws nothing. */
const noCtx = (): any => new Proxy({}, { get: () => () => ({ addColorStop() {}, width: 0 }), set: () => true });

describe("PC view layout, with hold and queue as on the VS page", () => {
  it("hides touch pads and maximizes board & stats space in PC layout", () => {
    const ppc = defaultLayout("pc", 1400, 800);
    expect(ppc.move.visible).toBe(false);
    expect(ppc.rotate.visible).toBe(false);
    expect(ppc.board.h).toBeGreaterThan(0.85);
    expect(ppc.info.w).toBeGreaterThan(0.35);

    const tpc = defaultTLayout("pc", 1400, 800);
    expect(tpc.move.visible).toBe(false);
    expect(tpc.rotate.visible).toBe(false);
    expect(tpc.hold.visible).toBe(false);
    expect(tpc.board.h).toBeGreaterThan(0.85);
    // hold and queue are drawn beside the field, not in a panel of their own
    expect(ppc.queue.visible).toBe(false);
    expect(tpc.queue.visible).toBe(false);
  });

  // visible page sizes (Safari's bars and the safe areas taken off) in px
  const PHONES: [string, number, number][] = [
    ["iPhone SE", 375, 553], ["iPhone 16", 393, 659], ["iPhone 15 Pro Max", 430, 739], ["iPhone 15 Pro Max, home screen app", 430, 839],
  ];
  const TABLETS: [string, number, number][] = [["iPad mini", 744, 1039], ["iPad", 820, 1086], ["iPad Pro 13", 1032, 1282]];
  const LAND: [string, number, number][] = [
    ["iPhone SE", 667, 331], ["iPhone 15 Pro Max", 814, 347], ["iPad mini", 1133, 650], ["iPad", 1180, 726], ["iPad Pro 13", 1376, 938],
  ];
  const PLAY = ["toolbar", "queue", "info", "move", "rotate", "hold", "bot"], EDIT = ["toolbar", "queue", "info", "palette", "editbar"];
  const px = (l: any, id: string, W: number, H: number) => ({ x: l[id].x * W, y: l[id].y * H, w: l[id].w * W, h: l[id].h * H });
  const hit = (a: any, b: any) => a.x + a.w > b.x + 0.5 && b.x + b.w > a.x + 0.5 && a.y + a.h > b.y + 0.5 && b.y + b.h > a.y + 0.5;
  const checkPanels = (l: any, W: number, H: number, solid: any[]) => {
    for (const set of [PLAY, EDIT]) {
      const boxes = [...set.filter((id) => l[id]?.visible).map((id) => px(l, id, W, H)), ...solid];
      boxes.forEach((a, i) => {
        expect(a.x).toBeGreaterThanOrEqual(0);
        expect(a.y).toBeGreaterThanOrEqual(0);
        expect(a.x + a.w).toBeLessThanOrEqual(W + 0.5);
        expect(a.y + a.h).toBeLessThanOrEqual(H + 0.5);
        for (const b of boxes.slice(i + 1)) expect(hit(a, b), JSON.stringify([a, b])).toBe(false);
      });
    }
    // thumbs: every pad is large enough, and within reach of its edge of the screen
    for (const id of ["move", "rotate", "hold", "bot"]) {
      if (!l[id]) continue;
      const b = px(l, id, W, H);
      expect(Math.min(b.w, b.h), id).toBeGreaterThanOrEqual(44);
      expect(id === "move" ? b.x + b.w : W - b.x, id).toBeLessThanOrEqual(365);
    }
    expect(px(l, "toolbar", W, H).h).toBeGreaterThanOrEqual(38);
  };

  it("fits Tetris Lab to iPhones and iPads: hold left, next right, nothing overlapping, the field no smaller than before", () => {
    for (const [o, list, old] of [["port", [...PHONES, ...TABLETS], [0.56, 0.6]], ["land", LAND, [0.31, 0.87]]] as const) {
      for (const [name, W, H] of list) {
        const l = defaultTLayout(o, W, H), b = px(l, "board", W, H);
        expect(l.queue.visible).toBe(false);
        const g = tboardGeo(b.w, b.h, true), was = tboardGeo(old[0] * W, old[1] * H);
        expect(g.b, `${name} ${o}`).toBeGreaterThanOrEqual(was.b * 0.98);
        const at = (r: any) => ({ x: r.x + b.x, y: r.y + b.y, w: r.w, h: r.h });
        const sides = drawTetrisSides(noCtx(), g, 1, true, [0, 1, 2, 3, 4, 5], true, true, true).map(at);
        const field = at({ x: g.x0, y: g.y0, w: 10 * g.b, h: 20 * g.b });
        checkPanels(l, W, H, [field, ...sides]);
        expect(px(l, "info", W, H).w, `${name} ${o}`).toBeGreaterThanOrEqual(85);
        expect(px(l, "info", W, H).h, `${name} ${o}`).toBeGreaterThanOrEqual(o === "port" ? 200 : 100);
      }
    }
  });

  it("fits Puyo Lab to iPhones and iPads: nothing overlapping, the field no smaller than before", () => {
    for (const [o, list, old] of [["port", [...PHONES, ...TABLETS], [0.575, 0.6]], ["land", LAND, [0.31, 0.865]]] as const) {
      for (const [name, W, H] of list) {
        const l = defaultLayout(o, W, H), b = px(l, "board", W, H);
        for (const [cols, vis] of [[6, 12], [10, 18]]) {
          const g = boardGeo(b.w, b.h, cols, vis), was = boardGeo(old[0] * W, old[1] * H, cols, vis);
          expect(g.c, `${name} ${o} ${cols}x${vis}`).toBeGreaterThanOrEqual(was.c * 0.98);
        }
        checkPanels(l, W, H, [b]);
      }
    }
  });

  it("puts Tetris HOLD left and NEXT right of the field, exactly where the VS page has them", () => {
    for (const [w, h] of [[1393, 1185], [758, 588], [500, 814], [300, 900]]) {
      const g = tboardGeo(w, h, true);
      const c = g.b / SCALE, top = g.y0 - c, right = g.x0 + 6 * c;
      const hits = drawTetrisSides(noCtx(), g, 2, true, [0, 1, 2, 3, 4, 5], false, true);
      const hold = hits.filter((q) => q.kind === "hold"), next = hits.filter((q) => q.kind === "queue");
      expect(hold).toHaveLength(1);
      expect(next).toHaveLength(6);
      const same = (q: any, r: any) => { for (const k of ["x", "y", "w", "h"]) expect(q[k]).toBeCloseTo(r[k], 6); };
      same(hold[0], drawTetrisHold(noCtx(), g.x0 - HOLD_LEFT * c, top, c, 2, true));
      drawTetrisNext(noCtx(), right + NEXT_RIGHT * c, top, c, [0, 1, 2, 3, 4, 5]).forEach((r, i) => same(next[i], r));
      expect(hold[0].x).toBeGreaterThanOrEqual(0);
      expect(hold[0].x + hold[0].w).toBeLessThan(g.x0);
      for (const q of next) {
        expect(q.x).toBeGreaterThan(right);
        expect(q.x + q.w).toBeLessThanOrEqual(w);
        expect(q.y + q.h).toBeLessThan(g.y0 + 20 * g.b);
        expect(hitTestTQueue(hits, q.x + q.w / 2, q.y + q.h / 2)).toBe(q);
      }
    }
    expect(drawTetrisSides(noCtx(), tboardGeo(700, 900, true), -1, true, [1], false, false).map((q) => q.kind)).toEqual(["queue"]);
  });

  it("puts the Puyo queue right of the field as on the VS page, and keeps it on boards of any size", () => {
    const pairs: [number, number][] = [[1, 2], [3, 4], [1, 1], [2, 3], [4, 4], [2, 2]];
    const g = boardGeo(1400, 1185, 6, 12, true);
    expect(drawSideQueue(noCtx(), g, pairs.slice(0, 2), false))
      .toEqual(drawNextQueue(noCtx(), g.x0 + (6 + NEXT_PAIR_RIGHT) * g.c, g.y0, g.c, pairs.slice(0, 2)));
    for (let cols = 4; cols <= 12; cols++) {
      for (let vis = 6; vis <= 20; vis++) {
        for (const [w, h] of [[1400, 1185], [760, 588], [400, 900]]) {
          const b = boardGeo(w, h, cols, vis, true);
          const slots = drawSideQueue(noCtx(), b, pairs, true);
          expect(slots).toHaveLength(pairs.length);
          for (const s of slots) {
            expect(s.x).toBeGreaterThan(b.x0 + cols * b.c);
            expect(s.x + s.c).toBeLessThanOrEqual(w);
            expect(s.y + 2 * s.c).toBeLessThanOrEqual(b.y0 + b.h * b.c + 0.01);
            expect(queueHit(slots, s.x + s.c / 2, s.y + s.c / 2)).toEqual([s.k, 1]);
            expect(queueHit(slots, s.x + s.c / 2, s.y + s.c * 1.5)).toEqual([s.k, 0]);
          }
        }
      }
    }
  });
});
