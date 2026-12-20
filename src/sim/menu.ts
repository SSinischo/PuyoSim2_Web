/** The sim's menu: a sheet with the common options, garbage practice, saved and shared positions, the layout
 * editor and help. */
import type { SimApp } from "./app";
import { storage } from "../util/storage";
import { isMobile, isTablet, switchToPcView } from "../util/device";
import { DESKTOP_FEATURES } from "./notice";
import { encodePosition, decodePosition, Position } from "./chain";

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
<p><b>Info.</b> Each link shows the groups that pop (coloured by colour), chain power (CP), colour bonus (CB), group
bonus (GB), its points and the garbage generated so far. Score = 10 × blobs popped × (CP + CB + GB). Garbage = chain
score ÷ target points, with the remainder carried to the next chain.</p>
<p><b>Bot.</b> The strongest search AI runs in the background. Turn on hints (its next move, or its whole plan
numbered 1-2-3) in the menu, or press <b>Bot move</b> to play its move for the current pair at once. Choose whether it
extends its chain as high as it can or fires it as soon as it can (Menu &gt; Bot &gt; When to fire).</p>
<p><b>Keyboard.</b> A / D move, Left / Right rotate, S moves down, W drops, Space plays the bot's move. Also Backspace
or U undo, Y redo, P Live / Paused, E Edit, N or Enter next link, Esc menu.</p>
<p><b>Undo / redo</b> step back and forth through your placements (in Edit mode: through your edits).</p>
<p><b>Layout.</b> Menu → Customize layout: drag any panel to move it, drag its corner to resize, Hide or fade it.
Portrait and landscape are kept separately.</p>
<p>Everything (options, layout, the game in progress, saved positions) stays in this browser. Add the page to your
Home Screen for a full-screen app.</p>`;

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
  head.append(el("div", "sh-title", "PuyoSim"), button("Done", close, "primary"));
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

  // ---------------------------------------------------------------- game
  const game = section("Game");
  game.append(buttons(
    button("New game", () => {
      g.newGame();
      app.settingsChanged("rules");
      close();
    }, "primary"),
    button("Restart this sequence", () => {
      g.restart();
      app.settingsChanged("rules");
      close();
    }),
  ));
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

  // ---------------------------------------------------------------- rules
  const rules = section("Rules");
  row(rules, "Colours", choices([[3, "3"], [4, "4"], [5, "5"]], () => s.colors, (v) => {
    s.colors = v;
    app.settingsChanged("new");
  }), "Starts a new game");
  row(rules, "Next pairs shown", choices([[0, "0"], [1, "1"], [2, "2"], [3, "3"], [4, "4"], [5, "5"]], () => s.next_visible, (v) => {
    s.next_visible = v;
    app.settingsChanged("display");
  }));
  row(rules, "Opening pairs in 3 colours", choices([[0, "0"], [1, "1"], [2, "2"], [3, "3"]], () => s.first3, (v) => {
    s.first3 = v;
    app.settingsChanged("new");
  }), "Starts a new game");
  row(rules, "Target points", choices([[70, "70"], [90, "90"], [120, "120"]], () => s.target_points, (v) => {
    s.target_points = v;
    app.settingsChanged("rules");
  }), "Score per garbage blob");
  row(rules, "Garbage rule", choices([[false, "Tsu"], [true, "Fever"]], () => s.fever, (v) => {
    s.fever = v;
    app.settingsChanged("rules");
  }), "Tsu: incoming falls after every placement");

  // ---------------------------------------------------------------- bot
  const bot = section("Bot");
  bot.append(el("div", "sh-note", "The strongest search AI (Maximum) thinks about every position in the background in Live and Paused play, until you place the pair. In this single-player mode it ignores garbage and only plays for the chain."));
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
  const garb = section("Incoming garbage");
  garb.append(el("div", "sh-note", `Queue garbage on yourself to practise offsetting (${g.p.pending} waiting now). It falls after your next placement, minus what that placement's chain cancels.`));
  const add = (n: number) => () => {
    g.addGarbage(n);
    close();
  };
  garb.append(buttons(button("+1", add(1)), button("+6", add(6)), button("+18", add(18)), button("+30", add(30)), button("Clear", add(0))));

  // ---------------------------------------------------------------- positions
  const posSec = section("Positions");
  posSec.append(el("div", "sh-note", "Save the board and the coming pairs, or share them as a link."));
  const list = el("div", "pos-list");
  const saved = () => storage.get<SavedPos[]>(POS_KEY, []);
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
        if (navigator.share) await navigator.share({ title: "PuyoSim position", url });
        else if (navigator.clipboard) {
          await navigator.clipboard.writeText(url);
          alert("Link copied.");
        } else prompt("Copy this link:", url);
      } catch {
        /* share cancelled */
      }
    }),
    button("Open link", () => {
      const text = prompt("Paste a PuyoSim position link:");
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
  lay.append(el("div", "sh-note", "Move, resize, hide or fade the board, queue, info and controls. Portrait and landscape each keep their own layout."));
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
  // phones are always sent back here from the main page, so they get no link to it; tablets can switch to the PC view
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
