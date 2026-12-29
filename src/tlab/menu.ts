/** Tetris Lab's menu: challenges, high scores, Opening Trainer config & mastery, rules & timing,
 * Tetris AI bot styles & hints, incoming garbage practice, saved/shared positions, layout editor and help. */
import type { TLabApp } from "./app";
import { storage } from "../util/storage";
import { saveNoAnimations } from "../util/animations";
import { isMobile, isTablet, switchToPcView } from "../util/device";
import { DESKTOP_FEATURES } from "../sim/notice";
import { TETRIS_CHALLENGES, tetrisChallengeMeta, tetrisModifierScope } from "../sim/challenges";
import { buildHighScoresSection, labUrl, rememberLab } from "../sim/labUi";
import { formatTimeMs } from "../sim/highscores";
import * as openbook from "../tetris/openbook";
import { TLAB_BOT_STYLES as BOT_STYLES } from "./settings";
import { encodeTPosition, decodeTPosition, TPosition, loadOpenerMastery } from "./game";

interface SavedTPos {
  name: string;
  pos: TPosition;
  date: number;
}
const POS_KEY = "tlab:positions";

const HELP = `<p><b>Modes.</b> <b>Live</b> plays in real time with SRS wall kicks and Guideline lock delay.
<b>Paused</b> waits for you without gravity so you can study spins, tucks and stacks (Down steps one row for T-spin
setups; Drop locks the piece). <b>Edit</b> lets you paint any block, garbage or eraser on the field and tap Hold or
Next to set upcoming pieces. <b>Opener</b> launches the interactive Opening Trainer over 20 community openers.</p>
<p><b>Opening Trainer.</b> Pick an opener (TKI 3, DT Cannon, PCO, MKO, Hachispin, Albatross, C-Spin, etc.) in Guided
mode (colour-coded target slots + next-piece recommendation) or Blind mode (build from memory with instant feedback,
Undo and Peek). Smart Bag deals a guaranteed buildable first 7-bag.</p>
<p><b>Challenges &amp; high scores.</b> Compete in 40-Line Flash, Ultra Surge, Line Harvest, Cheese Carver, Spin Doctor,
Combo Tower or Marathon Ascent with custom time limits and targets. High scores stay strictly scoped to your exact
modifier configuration.</p>
<p><b>Keyboard.</b> A / D move, Left / Right rotate, S soft drop, W hard drop, Shift or C hold, Space or B bot move,
U or Backspace undo, Y redo, P Live / Paused, E Edit, O Opener Trainer, Esc menu.</p>`;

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

export function openTLabMenu(app: TLabApp, onClose: () => void) {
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
  head.append(el("div", "sh-title", "Tetris Lab"), button("Done", close, "primary"));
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
    button("Switch to Puyo Lab", () => {
      app.saveNow();
      rememberLab("puyo");
      location.href = labUrl("puyo");
    }),
  ));
  if (!g.isChallenge && s.mode !== "opener") {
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
    row(game, "Sequence seed", seedIn, `Empty = new seed each game (current: ${g.m.seed})`);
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
      const scope = tetrisModifierScope(c, {
        randomizer: s.randomizer, hold: s.hold, next_count: s.next_count,
        gravity: s.gravity, tspin_minis: s.tspin_minis, b2b_bonus: s.b2b_bonus, combo_table: s.combo_table,
        no_animations: s.no_animations,
      });
      buildHighScoresSection(hsSec, "tetris", c.id, scope.key, scope.label);
    } else {
      buildHighScoresSection(hsSec, "tetris", "free", null, null);
    }
  };

  const renderChallengeConfig = () => {
    const c = s.challenge;
    const meta = tetrisChallengeMeta(c.id);
    chDesc.innerHTML = `<b>${meta.name}:</b> ${meta.description}`;
    chOpts.innerHTML = "";
    chStartWrap.innerHTML = "";
    if (c.id === "ultra_surge" || c.id === "line_harvest" || c.id === "spin_doctor" || c.id === "combo_tower") {
      row(chOpts, "Time limit", choices([[60, "1m"], [120, "2m"], [180, "3m"], [300, "5m"]], () => c.time_limit, (v) => {
        c.time_limit = v;
        renderChallengeConfig();
      }));
      row(chOpts, "Custom time (sec)", numInput(c.time_limit, 15, 3600, 15, (v) => {
        c.time_limit = v;
        renderChallengeConfig();
      }), "15–3600 seconds");
    }
    if (c.id === "flash_sprint") {
      row(chOpts, "Target lines", choices([[20, "20"], [40, "40"], [100, "100"]], () => c.target_lines, (v) => {
        c.target_lines = v;
        renderChallengeConfig();
      }));
      row(chOpts, "Custom lines", numInput(Math.max(5, c.target_lines), 5, 1000, 5, (v) => {
        c.target_lines = v;
        renderChallengeConfig();
      }));
    }
    if (c.id === "cheese_carver") {
      row(chOpts, "Cheese lines", choices([[10, "10"], [20, "20"], [40, "40"], [100, "100"]], () => c.target_lines, (v) => {
        c.target_lines = v;
        renderChallengeConfig();
      }));
      row(chOpts, "Custom lines", numInput(Math.max(4, c.target_lines), 4, 500, 5, (v) => {
        c.target_lines = v;
        renderChallengeConfig();
      }));
      row(chOpts, "Stack height", choices([[4, "4"], [6, "6"], [8, "8"], [10, "10"]], () => c.cheese_height, (v) => {
        c.cheese_height = v;
        renderChallengeConfig();
      }), "Active garbage rows maintained");
    }
    if (c.id === "marathon_ascent") {
      row(chOpts, "Target lines", choices([[150, "150"], [200, "200"], [0, "Endless"]], () => c.target_lines, (v) => {
        c.target_lines = v;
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
  for (const ch of TETRIS_CHALLENGES) {
    const card = el("button", "ch-card");
    card.innerHTML = `<b>${ch.name}</b><small>${ch.tagline}</small>`;
    card.addEventListener("click", () => {
      s.challenge.id = ch.id;
      if (ch.id === "flash_sprint" && s.challenge.target_lines === 0) s.challenge.target_lines = 40;
      if (ch.id === "cheese_carver" && (s.challenge.target_lines === 0 || s.challenge.target_lines > 200)) s.challenge.target_lines = 20;
      if (ch.id === "marathon_ascent" && s.challenge.target_lines < 100 && s.challenge.target_lines !== 0) s.challenge.target_lines = 150;
      for (const [id, b] of chCards) b.classList.toggle("on", id === ch.id);
      if (ch.id === "free") app.settingsChanged("new");
      renderChallengeConfig();
    });
    chCards.set(ch.id, card);
    chGrid.append(card);
  }
  for (const [id, b] of chCards) b.classList.toggle("on", id === s.challenge.id);
  chSec.append(chGrid, chDesc, chOpts, chStartWrap);
  sheet.append(hsSec);
  renderChallengeConfig();

  // ---------------------------------------------------------------- Opening Trainer
  const opSec = section("Opening Trainer");
  const opSel = el("select");
  const anyOpt = el("option", "", "Any Classic Opener (Random)");
  anyOpt.value = "any";
  opSel.append(anyOpt);
  for (const name of openbook.NAMES) {
    const opt = el("option", "", name);
    opt.value = name;
    opSel.append(opt);
  }
  opSel.value = s.opener_target;
  const opAbout = el("div", "sh-note", openbook.ABOUT[s.opener_target] || "Practise any classic opener from the community opening book.");
  opSel.addEventListener("change", () => {
    s.opener_target = opSel.value;
    opAbout.textContent = openbook.ABOUT[s.opener_target] || "Practise any classic opener from the community opening book.";
    if (s.mode === "opener") app.settingsChanged("new");
    else app.settingsChanged("display");
  });
  row(opSec, "Target opener", opSel);
  opSec.append(opAbout);
  row(opSec, "Guided overlays", toggle(() => s.opener_guided, (v) => {
    s.opener_guided = v;
    app.settingsChanged("display");
  }), "On: show piece slots & next move. Off: blind memory quiz");
  row(opSec, "Smart bag", toggle(() => s.opener_smart_bag, (v) => {
    s.opener_smart_bag = v;
    if (s.mode === "opener") app.settingsChanged("new");
    else app.settingsChanged("display");
  }), "Deal a guaranteed buildable opening 7-bag for the chosen opener");
  opSec.append(buttons(button("Start Opener Drill", () => {
    s.challenge.id = "free";
    s.mode = "opener";
    app.settingsChanged("new");
    close();
  }, "primary")));
  const mastery = loadOpenerMastery();
  const mKeys = Object.keys(mastery);
  if (mKeys.length) {
    const mNote = mKeys.slice(0, 6).map((k) => {
      const m = mastery[k];
      return `${k}: ${m.clean}/${m.drills} clean${m.bestMs ? ` (${formatTimeMs(m.bestMs)})` : ""}`;
    }).join(" · ");
    opSec.append(el("div", "sh-note", `Mastery: ${mNote}`));
  }

  // ---------------------------------------------------------------- rules
  const rules = section("Rules");
  row(rules, "Randomizer", choices<("bag" | "random")>([["bag", "7-bag"], ["random", "Random"]], () => s.randomizer, (v) => {
    s.randomizer = v;
    app.settingsChanged("new");
    refreshHighScores();
  }), "Starts a new game");
  row(rules, "Hold piece", toggle(() => s.hold, (v) => {
    s.hold = v;
    app.settingsChanged("rules");
    refreshHighScores();
  }));
  row(rules, "Next pieces shown", choices([[1, "1"], [2, "2"], [3, "3"], [4, "4"], [5, "5"], [6, "6"]], () => s.next_count, (v) => {
    s.next_count = v;
    app.settingsChanged("rules");
    refreshHighScores();
  }));
  row(rules, "Mini T-Spins", toggle(() => s.tspin_minis, (v) => {
    s.tspin_minis = v;
    app.settingsChanged("rules");
    refreshHighScores();
  }));
  row(rules, "Combo table", choices<("ppt" | "guideline" | "none")>([["ppt", "PPT2"], ["guideline", "Guideline"], ["none", "Off"]], () => s.combo_table, (v) => {
    s.combo_table = v;
    app.settingsChanged("rules");
    refreshHighScores();
  }));

  // ---------------------------------------------------------------- bot
  const bot = section("Tetris Bot");
  bot.append(el("div", "sh-note", g.isChallenge
    ? "Bot hints and Bot move are disabled during ranked Challenge runs."
    : "A background Tetris search AI analyses your board for hints, multi-piece plans and instant Bot move."));
  const styleSel = el("select");
  for (const [k, lab] of BOT_STYLES) {
    const o = el("option", "", lab);
    o.value = k;
    styleSel.append(o);
  }
  styleSel.value = s.bot_style;
  styleSel.addEventListener("change", () => {
    s.bot_style = styleSel.value;
    app.settingsChanged("display");
  });
  row(bot, "Bot style", styleSel);
  row(bot, "Hints on the board", choices<("off" | "move" | "plan")>([["off", "Off"], ["move", "Next move"], ["plan", "Full plan"]], () => s.hints, (v) => {
    s.hints = v;
    app.settingsChanged("display");
  }), "Dashed outlines; H marks Hold");
  row(bot, "Bot move button", toggle(() => s.bot_button, (v) => {
    s.bot_button = v;
    app.settingsChanged("display");
    app.lm.apply();
  }), "Plays the bot's move at once (Space or B)");

  // ---------------------------------------------------------------- timing & speed
  const speed = section("Speed & Handling");
  row(speed, "Fall speed (Live)", choices([[60, "Slow"], [36, "Normal"], [16, "Fast"], [4, "20G-ish"]], () => s.gravity, (v) => {
    s.gravity = v;
    app.settingsChanged("rules");
    refreshHighScores();
  }));
  row(speed, "No animations", toggle(() => s.no_animations, (v) => {
    s.no_animations = v;
    saveNoAnimations(v);
    // a running challenge starts again: its record counts for the pace it was played at
    app.settingsChanged(g.ch.active && !g.ch.finished ? "new" : "rules");
    refreshHighScores();
  }), "Clears and the next piece take no time, in challenges too (with their own high scores)");
  row(speed, "Line clear animation", choices([[0.5, "½×"], [1, "1×"], [2, "2×"], [0, "Instant"]], () => s.clear_speed, (v) => {
    s.clear_speed = v;
    app.settingsChanged("display");
  }));
  row(speed, "DAS (repeat delay)", choices([[6, "6f"], [8, "8f"], [10, "10f"], [12, "12f"]], () => s.das, (v) => {
    s.das = v;
    app.settingsChanged("rules");
  }));
  row(speed, "ARR (repeat rate)", choices([[1, "1f"], [2, "2f"], [4, "4f"]], () => s.arr, (v) => {
    s.arr = v;
    app.settingsChanged("rules");
  }));

  // ---------------------------------------------------------------- display & touch
  const disp = section("Display & Touch");
  row(disp, "Landing ghost", toggle(() => s.ghost, (v) => { s.ghost = v; app.settingsChanged("display"); }));
  row(disp, "Clear popups (T-Spin / B2B)", toggle(() => s.popups, (v) => { s.popups = v; app.settingsChanged("display"); }));
  row(disp, "Tap column to move", toggle(() => s.tap_move, (v) => { s.tap_move = v; app.settingsChanged("display"); }),
    "In Paused/Opener mode, tapping the piece's column hard drops it");

  // ---------------------------------------------------------------- garbage practice
  if (!g.isChallenge) {
    const garb = section("Incoming Garbage");
    garb.append(el("div", "sh-note", `Queue garbage lines (${g.p.pending} waiting) to practise cancelling and downstacking.`));
    const add = (n: number) => () => { g.addGarbage(n); close(); };
    garb.append(buttons(button("+1", add(1)), button("+2", add(2)), button("+4", add(4)), button("+7", add(7)), button("Clear", add(0))));
  }

  // ---------------------------------------------------------------- saved positions
  const posSec = section("Positions");
  posSec.append(el("div", "sh-note", "Save the field, hold and queue, or share them as a link."));
  const list = el("div", "pos-list");
  const saved = () => storage.get<SavedTPos[]>(POS_KEY, []);
  const renderList = () => {
    list.innerHTML = "";
    const items = saved();
    if (!items.length) list.append(el("div", "sh-note", "No saved positions yet."));
    items.forEach((it, i) => {
      const r = el("div", "pos-item");
      const name = el("div", "pos-name", it.name);
      name.append(el("small", "", new Date(it.date).toLocaleString()));
      r.append(name, button("Open", () => {
        g.loadPosition(it.pos);
        app.setMode("edit");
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
      const name = prompt("Name for this Tetris position:", `Setup ${saved().length + 1}`);
      if (!name) return;
      const all = saved();
      all.unshift({ name: name.slice(0, 60), pos: g.position(), date: Date.now() });
      storage.set(POS_KEY, all.slice(0, 100));
      renderList();
    }),
    button("Share link", async () => {
      const url = `${location.origin}${location.pathname}#${encodeTPosition(g.position())}`;
      try {
        if (navigator.share) await navigator.share({ title: "Tetris Lab position", url });
        else if (navigator.clipboard) {
          await navigator.clipboard.writeText(url);
          alert("Link copied.");
        } else prompt("Copy this link:", url);
      } catch {
        /* cancelled */
      }
    }),
    button("Open link", () => {
      const text = prompt("Paste a Tetris Lab position link:");
      if (!text) return;
      const pos = decodeTPosition(text.includes("#") ? text.slice(text.indexOf("#")) : text);
      if (!pos) {
        alert("That is not a Tetris Lab position link.");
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
  lay.append(el("div", "sh-note", "Drag, resize, hide or fade any panel. PC, portrait and landscape each keep their own layout."));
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
    links.textContent = `The PC view has ${DESKTOP_FEATURES}.`;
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
