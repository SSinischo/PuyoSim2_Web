/** Puyo Lab's menu: challenges, custom board sizes (including Tiny Puyo), rules, high scores,
 * bot options, garbage practice, saved and shared positions, layout editor and help. */
import type { SimApp } from "./app";
import { storage } from "../util/storage";
import { saveNoAnimations } from "../util/animations";
import { isMobile, isTablet, switchToPcView } from "../util/device";
import { DESKTOP_FEATURES } from "./notice";
import { encodePosition, decodePosition, Position } from "./chain";
import { BOARD_PRESETS, MIN_COLS, MAX_COLS, MIN_ROWS, MAX_ROWS, clampBoardSize } from "./customPuyo";
import { PUYO_CHALLENGES, puyoChallengeMeta, puyoModifierScope } from "./challenges";
import { buildHighScoresSection, labUrl, rememberLab } from "./labUi";

interface SavedPos {
  name: string;
  pos: Position;
  date: number;
}
const POS_KEY = "sim:positions";

const HELP = `<p><b>Modes.</b> <b>Live</b> plays in real time. <b>Paused</b> waits for you: move and rotate the pair,
then drop it (the drop button, the down button, or tap the pair's column). <b>Edit</b> lets you set every cell:
pick a colour, garbage or the eraser and tap or drag on the board (tapping a blob with its own colour erases it);
tap the queue to recolour the coming pairs. <b>Run</b> simulates the chain, <b>Step</b> stops before every link,
<b>Back</b> returns to the board you built, <b>Play</b> continues the game from what is shown.</p>
<p><b>Board size.</b> Pick Classic (6×12), Tiny Puyo (10×18), Wide (8×14), Pocket (5×10) or any custom width (4–12)
and height (6–20). Custom board sizes work in Free Play and every Challenge Mode.</p>
<p><b>Challenges &amp; high scores.</b> Play Score Rush, Chain Crucible, Pop Blitz, Chain Ladder, Fever Frenzy or
Garbage Gauntlet with customizable time limits and targets. High scores are tracked strictly per modifier
configuration (time limit, board size, colours, fall speed, etc.).</p>
<p><b>Bot.</b> On Classic 6×12 Free Play, the strongest search AI runs in the background for hints and instant Bot move.</p>
<p><b>Keyboard.</b> A / D move, Left / Right rotate, S moves down, W drops, Space or B plays the bot's move.
Also Backspace or U undo, Y redo, P Live / Paused, E Edit, N or Enter next link, Esc menu.</p>
<p><b>Layout.</b> Menu → Customize layout: drag any panel to move it, drag its corner to resize, Hide or fade it.
Portrait and landscape are kept separately.</p>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function button(label: string, f: () => void, cls = ""): HTMLButtonElement {
  const b = el("button", cls, label);
  b.addEventListener("click", f);
  return b;
}

/** A row of choices; the current one is highlighted. */
function choices<T>(opts: [T, string][], get: () => T, set: (v: T) => void): HTMLDivElement {
  const row = el("div", "choices");
  const btns: [T, HTMLButtonElement][] = [];
  const refresh = () => btns.forEach(([v, b]) => b.classList.toggle("on", v === get()));
  for (const [v, label] of opts) {
    const b = button(label, () => {
      set(v);
      refresh();
    });
    btns.push([v, b]);
    row.append(b);
  }
  refresh();
  return row;
}

function toggle(get: () => boolean, set: (v: boolean) => void): HTMLLabelElement {
  const lab = el("label", "switch");
  const inp = el("input");
  inp.type = "checkbox";
  inp.checked = get();
  inp.addEventListener("change", () => set(inp.checked));
  lab.append(inp, el("span"));
  return lab;
}

function numInput(val: number, min: number, max: number, step: number, onChange: (v: number) => void): HTMLInputElement {
  const inp = el("input");
  inp.type = "number";
  inp.min = String(min);
  inp.max = String(max);
  inp.step = String(step);
  inp.value = String(val);
  inp.addEventListener("change", () => {
    const n = Math.max(min, Math.min(max, Math.round(Number(inp.value) || val)));
    inp.value = String(n);
    onChange(n);
  });
  return inp;
}

export function openMenu(app: SimApp, onClose: () => void) {
  const s = app.s, g = app.g;
  const back = el("div", "sheet-back");
  const sheet = el("div", "sheet scroll");
  back.append(sheet);
  const close = () => {
    back.remove();
    onClose();
  };
  back.addEventListener("pointerdown", (e) => {
    if (e.target === back) close();
  });

  const head = el("div", "sh-head");
  head.append(el("div", "sh-title", "Puyo Lab"), button("Done", close, "primary"));
  sheet.append(head);

  const section = (title: string) => {
    const sec = el("div", "sh-sec");
    sec.append(el("div", "sh-sec-title", title));
    sheet.append(sec);
    return sec;
  };
  const row = (sec: HTMLElement, label: string, control: HTMLElement, sub = "") => {
    const r = el("div", "sh-row");
    const l = el("div", "sh-label", label);
    if (sub) l.append(el("small", "", sub));
    r.append(l, control);
    sec.append(r);
    return r;
  };
  const buttons = (...bs: HTMLButtonElement[]) => {
    const r = el("div", "sh-buttons");
    r.append(...bs);
    return r;
  };

  // ---------------------------------------------------------------- game + switch lab
  const game = section("Game");
  game.append(buttons(
    button("New game", () => {
      g.newGame();
      app.settingsChanged("rules");
      close();
    }, "primary"),
    button("Restart sequence", () => {
      g.restart();
      app.settingsChanged("rules");
      close();
    }),
    button("Switch to Tetris Lab", () => {
      app.saveNow();
      rememberLab("tetris");
      location.href = labUrl("tetris");
    }),
  ));
  if (!g.isChallenge) {
    const seedIn = el("input");
    seedIn.type = "text";
    seedIn.inputMode = "numeric";
    seedIn.placeholder = "random";
    seedIn.value = s.seed === null ? "" : String(s.seed);
    seedIn.addEventListener("change", () => {
      const v = seedIn.value.trim();
      const n = Number(v);
      s.seed = v === "" || !Number.isFinite(n) ? null : Math.trunc(Math.abs(n));
      seedIn.value = s.seed === null ? "" : String(s.seed);
      app.settingsChanged("rules");
    });
    row(game, "Sequence seed", seedIn, `Empty = a new sequence each game (this one: ${g.m.seed})`);
  }

  // ---------------------------------------------------------------- challenge modes
  const chSec = section("Challenge Modes");
  const chGrid = el("div", "ch-grid");
  const chDesc = el("div", "ch-desc");
  const chOpts = el("div");
  const chStartWrap = el("div");
  const hsSec = section("High Scores");

  const refreshHighScores = () => {
    while (hsSec.children.length > 1) hsSec.lastElementChild?.remove();
    const c = s.challenge;
    if (c.id !== "free") {
      const scope = puyoModifierScope(c, {
        cols: s.cols, rows: s.rows, colors: s.colors, first3: s.first3,
        target_points: s.target_points, fever: s.fever, fall_interval: s.fall_interval,
        no_animations: s.no_animations,
      });
      buildHighScoresSection(hsSec, "puyo", c.id, scope.key, scope.label);
    } else {
      buildHighScoresSection(hsSec, "puyo", "free", null, null);
    }
  };

  const renderChallengeConfig = () => {
    const c = s.challenge;
    const meta = puyoChallengeMeta(c.id, c);
    chDesc.innerHTML = `<b>${meta.name}:</b> ${meta.description}`;
    chOpts.innerHTML = "";
    chStartWrap.innerHTML = "";
    if (c.id === "score_rush" || c.id === "chain_crucible" || c.id === "fever_frenzy") {
      row(chOpts, "Time limit", choices([[60, "1m"], [120, "2m"], [180, "3m"], [300, "5m"]], () => c.time_limit, (v) => {
        c.time_limit = v;
        renderChallengeConfig();
      }));
      row(chOpts, "Custom time (sec)", numInput(c.time_limit, 15, 3600, 15, (v) => {
        c.time_limit = v;
        renderChallengeConfig();
      }), "15–3600 seconds");
    }
    if (c.id === "pop_blitz") {
      row(chOpts, "Target blobs", choices([[80, "80"], [150, "150"], [300, "300"]], () => c.target_blobs, (v) => {
        c.target_blobs = v;
        renderChallengeConfig();
      }));
      row(chOpts, "Custom target", numInput(c.target_blobs, 20, 5000, 10, (v) => {
        c.target_blobs = v;
        renderChallengeConfig();
      }), "Coloured blobs to pop");
    }
    if (c.id === "chain_ladder") {
      row(chOpts, "Limit type", choices<("timed" | "pieces")>([["timed", "Timed"], ["pieces", "Pairs / rung"]], () => c.ladder_style, (v) => {
        c.ladder_style = v;
        c.ladder_budget = v === "timed" ? 45 : 16;
        renderChallengeConfig();
      }));
      row(
        chOpts,
        c.ladder_style === "timed" ? "Starting time (sec)" : "Pairs per rung",
        numInput(c.ladder_budget, c.ladder_style === "timed" ? 15 : 6, c.ladder_style === "timed" ? 300 : 60, 1, (v) => {
          c.ladder_budget = v;
          renderChallengeConfig();
        }),
        c.ladder_style === "timed" ? "Each cleared rung adds bonus seconds" : "Fresh pair budget on each rung",
      );
    }
    if (c.id === "fever_frenzy") {
      row(chOpts, "Nuisance intensity", choices<("gentle" | "normal" | "intense")>(
        [["gentle", "Gentle"], ["normal", "Normal"], ["intense", "Intense"]],
        () => c.intensity,
        (v) => {
          c.intensity = v;
          renderChallengeConfig();
        },
      ));
    }
    if (c.id === "garbage_gauntlet") {
      row(chOpts, "Target garbage", choices([[30, "30"], [60, "60"], [100, "100"], [0, "Endless"]], () => c.target_garbage, (v) => {
        c.target_garbage = v;
        renderChallengeConfig();
      }));
      row(chOpts, "Custom count (0 = endless)", numInput(c.target_garbage, 0, 1000, 10, (v) => {
        c.target_garbage = v;
        renderChallengeConfig();
      }));
    }
    if (c.id !== "free") {
      chStartWrap.append(buttons(
        button(`Start ${meta.name}`, () => {
          app.settingsChanged("new");
          close();
        }, "primary"),
        button("Back to Free Play", () => {
          c.id = "free";
          app.settingsChanged("new");
          close();
        }),
      ));
    }
    refreshHighScores();
  };

  const chCards = new Map<string, HTMLButtonElement>();
  for (const ch of PUYO_CHALLENGES) {
    const card = el("button", "ch-card");
    card.innerHTML = `<b>${ch.name}</b><small>${ch.tagline}</small>`;
    card.addEventListener("click", () => {
      s.challenge.id = ch.id;
      for (const [id, b] of chCards) b.classList.toggle("on", id === ch.id);
      if (ch.id === "free") {
        app.settingsChanged("new");
      }
      renderChallengeConfig();
    });
    chCards.set(ch.id, card);
    chGrid.append(card);
  }
  for (const [id, b] of chCards) b.classList.toggle("on", id === s.challenge.id);
  chSec.append(chGrid, chDesc, chOpts, chStartWrap);
  // keep High Scores right after Challenges
  sheet.append(hsSec);
  renderChallengeConfig();

  // ---------------------------------------------------------------- board size (Tiny Puyo & custom)
  const boardSec = section("Board Size");
  boardSec.append(el("div", "sh-note", "Classic Puyo is 6×12; Tiny Puyo (PPT2) is 10×18. Changing board size starts a new game."));
  const presetRow = el("div", "sh-buttons");
  let colsIn!: HTMLInputElement;
  let rowsIn!: HTMLInputElement;
  const applySize = (cols: number, rows: number) => {
    [s.cols, s.rows] = clampBoardSize(cols, rows);
    colsIn.value = String(s.cols);
    rowsIn.value = String(s.rows);
    app.settingsChanged("new");
    refreshHighScores();
  };
  for (const pr of BOARD_PRESETS) {
    const b = button(pr.label, () => {
      applySize(pr.cols, pr.rows);
      close();
    }, s.cols === pr.cols && s.rows === pr.rows ? "primary" : "");
    presetRow.append(b);
  }
  boardSec.append(presetRow);
  colsIn = numInput(s.cols, MIN_COLS, MAX_COLS, 1, (v) => applySize(v, s.rows));
  rowsIn = numInput(s.rows, MIN_ROWS, MAX_ROWS, 1, (v) => applySize(s.cols, v));
  row(boardSec, "Columns (width)", colsIn, `${MIN_COLS}–${MAX_COLS} (default 6, Tiny Puyo 10)`);
  row(boardSec, "Visible rows (height)", rowsIn, `${MIN_ROWS}–${MAX_ROWS} (default 12, Tiny Puyo 18)`);

  // ---------------------------------------------------------------- rules
  const rules = section("Rules");
  row(rules, "Colours", choices([[3, "3"], [4, "4"], [5, "5"]], () => s.colors, (v) => {
    s.colors = v;
    app.settingsChanged("new");
    refreshHighScores();
  }), "Starts a new game");
  row(rules, "Next pairs shown", choices([[0, "0"], [1, "1"], [2, "2"], [3, "3"], [4, "4"], [5, "5"]], () => s.next_visible, (v) => {
    s.next_visible = v;
    app.settingsChanged("display");
  }));
  row(rules, "Opening pairs in 3 colours", choices([[0, "0"], [1, "1"], [2, "2"], [3, "3"]], () => s.first3, (v) => {
    s.first3 = v;
    app.settingsChanged("new");
    refreshHighScores();
  }), "Starts a new game");
  row(rules, "Target points", choices([[70, "70"], [90, "90"], [120, "120"]], () => s.target_points, (v) => {
    s.target_points = v;
    app.settingsChanged("rules");
    refreshHighScores();
  }), "Score per garbage blob");
  row(rules, "Garbage rule", choices([[false, "Tsu"], [true, "Fever"]], () => s.fever, (v) => {
    s.fever = v;
    app.settingsChanged("rules");
    refreshHighScores();
  }), "Tsu: incoming falls after every placement");

  // ---------------------------------------------------------------- bot
  const bot = section("Bot");
  const botNote = !g.isClassicBoard
    ? "The 6×12 search AI is only available on Classic (6×12) boards."
    : g.isChallenge
      ? "Bot hints and Bot move are disabled during ranked Challenge runs."
      : "The strongest search AI (Maximum) thinks about every position in the background in Live and Paused play, until you place the pair. In this single-player mode it ignores garbage and only plays for the chain.";
  bot.append(el("div", "sh-note", botNote));
  row(bot, "When to fire", choices([["extend", "Extend"], ["asap", "Fire ASAP"]], () => s.bot_fire, (v) => {
    s.bot_fire = v;
    app.settingsChanged("display");
  }), "Extend: builds as high as it can. Fire ASAP: sets off its current chain at the first chance");
  row(bot, "Hints on the board", choices([["off", "Off"], ["move", "Next move"], ["plan", "Full plan"]], () => s.hints, (v) => {
    s.hints = v;
    app.settingsChanged("display");
  }), "Dashed outlines; the plan numbers its placements 1, 2, 3");
  row(bot, "Bot move button", toggle(() => s.bot_button, (v) => {
    s.bot_button = v;
    app.settingsChanged("display");
    app.lm.apply();
  }), "Plays the bot's move for the current pair at once (key B)");

  // ---------------------------------------------------------------- speed
  const speed = section("Speed");
  row(speed, "No animations", toggle(() => s.no_animations, (v) => {
    s.no_animations = v;
    saveNoAnimations(v);
    // a running challenge starts again: its record counts for the pace it was played at
    app.settingsChanged(g.ch.active && !g.ch.finished ? "new" : "rules");
    refreshHighScores();
  }), "Pops, falls and the next pair take no time, in challenges too (with their own high scores)");
  row(speed, "Chain animation", choices([[0.5, "½×"], [1, "1×"], [2, "2×"], [4, "4×"], [0, "Instant"]], () => s.chain_speed, (v) => {
    s.chain_speed = v;
    app.settingsChanged("display");
  }));
  row(speed, "Step through chains", toggle(() => s.step_chains, (v) => {
    s.step_chains = v;
    app.settingsChanged("display");
  }), "Stop before every link (Live and Paused)");
  row(speed, "Fall speed (Live)", choices([[32, "Slow"], [16, "Normal"], [8, "Fast"], [3, "Faster"]], () => s.fall_interval, (v) => {
    s.fall_interval = v;
    app.settingsChanged("rules");
    refreshHighScores();
  }));
  row(speed, "Auto-repeat delay", choices([[5, "Short"], [8, "Normal"], [12, "Long"]], () => s.das_delay, (v) => {
    s.das_delay = v;
    app.settingsChanged("rules");
  }), "Holding left / right");
  row(speed, "Auto-repeat speed", choices([[1, "Fast"], [2, "Normal"], [4, "Slow"]], () => s.das_repeat, (v) => {
    s.das_repeat = v;
    app.settingsChanged("rules");
  }));

  // ---------------------------------------------------------------- display and touch
  const disp = section("Display and touch");
  const flag = (label: string, key: "ghost" | "pop_preview" | "popups" | "edit_preview" | "tap_move", sub = "") =>
    row(disp, label, toggle(() => s[key], (v) => {
      s[key] = v;
      app.settingsChanged("display");
    }), sub);
  flag("Landing ghost", "ghost");
  flag("Glow on what the pair would pop", "pop_preview");
  flag("Chain popups", "popups");
  flag("Edit: glow on what pops first", "edit_preview");
  flag("Tap a column to move the pair", "tap_move", "In Paused, tapping the pair's own column drops it");

  // ---------------------------------------------------------------- garbage practice
  if (!g.isChallenge) {
    const garb = section("Incoming garbage");
    garb.append(el("div", "sh-note", `Queue garbage on yourself to practise offsetting (${g.p.pending} waiting now). It falls after your next placement, minus what that placement's chain cancels.`));
    const add = (n: number) => () => {
      g.addGarbage(n);
      close();
    };
    garb.append(buttons(button("+1", add(1)), button("+6", add(6)), button("+18", add(18)), button("+30", add(30)), button("Clear", add(0))));
  }

  // ---------------------------------------------------------------- positions
  const posSec = section("Positions");
  posSec.append(el("div", "sh-note", "Save the board and the coming pairs, or share them as a link (works for custom board sizes too)."));
  const list = el("div", "pos-list");
  const saved = () => storage.get<SavedPos[]>(POS_KEY, []);
  const renderList = () => {
    list.innerHTML = "";
    const items = saved();
    if (!items.length) list.append(el("div", "sh-note", "No saved positions yet."));
    items.forEach((it, i) => {
      const r = el("div", "pos-item");
      const dim = it.pos.cols && it.pos.rows ? ` · ${it.pos.cols}×${it.pos.rows}` : "";
      const name = el("div", "pos-name", it.name);
      name.append(el("small", "", new Date(it.date).toLocaleString() + dim));
      r.append(name, button("Open", () => {
        g.loadPosition(it.pos);
        app.setMode("edit");
        app.buildPalette();
        close();
      }), button("Delete", () => {
        if (!confirm(`Delete "${it.name}"?`)) return;
        const all = saved();
        all.splice(i, 1);
        storage.set(POS_KEY, all);
        renderList();
      }, "danger"));
      list.append(r);
    });
  };
  posSec.append(buttons(
    button("Save position", () => {
      const name = prompt("Name for this position:", `Position ${saved().length + 1}`);
      if (!name) return;
      const all = saved();
      all.unshift({ name: name.slice(0, 60), pos: g.position(), date: Date.now() });
      storage.set(POS_KEY, all.slice(0, 100));
      renderList();
    }),
    button("Share link", async () => {
      const url = `${location.origin}${location.pathname}#${encodePosition(g.position())}`;
      try {
        if (navigator.share) await navigator.share({ title: "Puyo Lab position", url });
        else if (navigator.clipboard) {
          await navigator.clipboard.writeText(url);
          alert("Link copied.");
        } else prompt("Copy this link:", url);
      } catch {
        /* share cancelled */
      }
    }),
    button("Open link", () => {
      const text = prompt("Paste a Puyo Lab position link:");
      if (!text) return;
      const pos = decodePosition(text.includes("#") ? text.slice(text.indexOf("#")) : text);
      if (!pos) {
        alert("That is not a position link.");
        return;
      }
      g.loadPosition(pos);
      app.setMode("edit");
      close();
    }),
  ));
  posSec.append(list);
  renderList();

  // ---------------------------------------------------------------- layout
  const lay = section("Layout");
  lay.append(el("div", "sh-note", "Move, resize, hide or fade the board, queue, info and controls. PC, portrait and landscape each keep their own layout."));
  lay.append(buttons(
    button("Customize layout", () => {
      close();
      app.lm.start();
      app.relayout();
    }, "primary"),
    button("Reset layout", () => {
      if (!confirm("Reset this orientation's layout to the default?")) return;
      app.lm.reset();
      app.relayout();
    }),
  ));

  // ---------------------------------------------------------------- help
  const help = section("How to use");
  const h = el("div", "sh-help");
  h.innerHTML = HELP;
  help.append(h);
  const links = el("div", "sh-note");
  if (isTablet()) {
    links.textContent = `The PC view (the PC button in the toolbar) has ${DESKTOP_FEATURES}. It works best with a keyboard.`;
    help.append(links, button("Switch to PC view", () => {
      app.saveNow();
      switchToPcView();
    }));
  } else {
    links.innerHTML = isMobile()
      ? `There's more on desktop: open this site in a computer's browser for ${DESKTOP_FEATURES}.`
      : `The full PuyoSim2 (versus play, AIs, replays) is at <a href="./">the main page</a>.`;
    help.append(links);
  }

  document.body.append(back);
}
