/** The Settings window: Puyo rules and timing, Tetris rules and timing, hints and recording (ui/app.py). */
import { Settings, defaults } from "../settings";
import { defaultRules, defaultTiming } from "../puyo/rules";
import { defaultTetrisRules, defaultTetrisTiming } from "../tetris/rules";
import { loadNoAnimations, saveNoAnimations } from "../util/animations";
import { h, modal, select, setValue, optionValue, section } from "./dom";

type Field = [string, string, string, string, any, number, number, string, string];
const COMBOS: [string, string][] = [["ppt", "Puyo Puyo Tetris"], ["guideline", "Guideline (0,0,1,1,1,2,...)"], ["none", "None"]];
const RESTART = "\n\nChanging it starts a new game.";

const TETRIS_FIELDS: Field[] = [
  ["r", "next_count", "Next pieces shown", "int", 1, 6, 1, "", "How many pieces of the queue are shown."],
  ["r", "hold", "Hold", "bool", 0, 0, 0, "", "Allow holding a piece (once per piece)."],
  ["r", "randomizer", "Randomizer", "choice", [["bag", "7-bag"], ["random", "Random"]], 0, 0, "", "7-bag deals every piece once per seven; random can repeat."],
  ["r", "combo_table", "Combo table", "choice", COMBOS, 0, 0, "", "Extra lines for consecutive clears."],
  ["r", "b2b_bonus", "Back-to-back bonus", "int", 0, 5, 1, " lines", "Extra lines for a Tetris or T-spin right after another one."],
  ["r", "pc_attack", "Perfect clear", "int", 0, 30, 1, " lines", "Lines sent by a perfect clear (PPT: 10)."],
  ["r", "pc_combo", "Perfect clear adds the combo bonus", "bool", 0, 0, 0, "", ""],
  ["r", "tspin_minis", "Mini T-spins", "bool", 0, 0, 0, "", "Recognise mini T-spins (otherwise a twisted T without both front corners scores as a plain clear)."],
  ["r", "lock_out", "Lock out", "bool", 0, 0, 0, "", "Locking a piece entirely above the field loses."],
  ["r", "garbage_cap", "Garbage per piece", "int", 0, 40, 1, " lines", "Most garbage lines that rise after one piece (0 = all). Measured on PPT2: 7."],
  ["r", "hole_change_attack", "Hole moves between attacks", "float", 0, 1, 0.05, "", "Chance the garbage hole column changes between two attacks."],
  ["r", "hole_change_line", "Hole moves within an attack", "float", 0, 1, 0.05, "", "Chance it changes between the lines of one attack."],
  ["r", "pvt_gauge", "Attack gauge against Puyo", "bool", 0, 0, 0, "", "Against a Puyo player, attacks are stored and sent (as nuisance) only when a piece clears nothing, as in Puyo Puyo Tetris 2."],
  ["r", "nuisance_per_line", "Nuisance per garbage line", "int", 1, 12, 1, "", "How many nuisance puyo of a Puyo attack make one garbage line (measured on PPT2: 4)."],
  ["r", "pvt_margin", "Margin time boosts Tetris attacks", "bool", 0, 0, 0, "", "After Puyo margin time, Tetris attacks on Puyo grow as the Puyo target points shrink."],
  ["t", "are", "Entry delay", "int", 0, 60, 1, " frames", "Lock to next piece (measured: 7)."],
  ["t", "clear_delay[1]", "Single clear", "int", 0, 120, 1, " frames", "Line clear animation (measured: 36)."],
  ["t", "clear_delay[2]", "Double clear", "int", 0, 120, 1, " frames", "Measured: 41."],
  ["t", "clear_delay[3]", "Triple clear", "int", 0, 120, 1, " frames", "Measured: 41."],
  ["t", "clear_delay[4]", "Tetris clear", "int", 0, 120, 1, " frames", "Measured: 46."],
  ["t", "gravity", "Fall speed", "float", 0.5, 600, 1, " frames/row", "Frames a piece takes to fall one row on its own (measured: about 36)."],
  ["t", "soft_drop", "Soft drop speed", "float", 1, 100, 1, "x", "Soft drop multiplies the fall speed (measured: 20, 1.8 frames per row)."],
  ["t", "lock_delay", "Lock delay", "int", 1, 240, 1, " frames", "Frames a grounded piece waits before locking (Guideline: 30)."],
  ["t", "move_resets", "Lock resets", "int", 0, 100, 1, "", "Moves or rotations on the ground that restart the lock delay (Guideline: 15)."],
  ["t", "das", "Key repeat delay", "int", 1, 60, 1, " frames", "Held left/right: frames before repeating."],
  ["t", "arr", "Key repeat rate", "int", 1, 30, 1, " frames", "Frames between repeats (measured: 2)."],
  ["t", "ai_input_interval", "AI input speed", "int", 1, 30, 1, " frames", "Frames between the AIs' presses."],
  ["t", "ai_delay", "AI piece delay", "int", 0, 240, 1, " frames", "Extra frames every Tetris AI waits before moving a new piece, on top of its level's reaction time."],
];

function tget(obj: any, key: string) {
  const m = /^clear_delay\[(\d)\]$/.exec(key);
  return m ? obj.clear_delay[Number(m[1])] : obj[key];
}
function tset(obj: any, key: string, val: any) {
  const m = /^clear_delay\[(\d)\]$/.exec(key);
  if (m) {
    const cd = [...obj.clear_delay];
    cd[Number(m[1])] = Math.trunc(val);
    obj.clear_delay = cd;
  } else obj[key] = val;
}

interface Widget {
  get(): any;
  set(v: any): void;
}

function numInput(lo: number, hi: number, step: number, val: number, suffix: string, isInt: boolean, tip: string): [HTMLElement, Widget] {
  const inp = h("input", { type: "number", min: lo, max: hi, step: step || 1, tip }) as HTMLInputElement;
  inp.value = String(val);
  inp.style.width = "110px";
  const w: Widget = {
    get: () => {
      let v = Number(inp.value);
      if (!Number.isFinite(v)) v = lo;
      v = Math.max(lo, Math.min(hi, v));
      return isInt ? Math.round(v) : v;
    },
    set: (v) => (inp.value = String(v)),
  };
  return [h("div", { class: "row" }, inp, suffix ? h("span", { class: "muted" }, suffix.trim()) : null), w];
}

function checkInput(label: string, val: boolean, tip: string): [HTMLElement, Widget] {
  const inp = h("input", { type: "checkbox" }) as HTMLInputElement;
  inp.checked = val;
  return [h("label", { class: "check full", tip }, inp, h("span", {}, label)), { get: () => inp.checked, set: (v) => (inp.checked = !!v) }];
}

function addRow(form: HTMLElement, label: string, el: HTMLElement, tip: string) {
  form.append(h("span", { tip }, label), el);
}

export function showSettings(settings: Settings, onApply: () => void) {
  const s = settings;
  const r = s.rules(), t = s.timing();
  const puyo = h("div", { class: "cols" });
  const gRules = section("Rules");
  const gTime = section("Timing and controls");
  const fr = h("div", { class: "form" });
  const ft = h("div", { class: "form" });
  gRules.append(fr);
  gTime.append(ft);
  const w: Record<string, Widget> = {};
  const add = (form: HTMLElement, key: string, label: string, lo: number, hi: number, step: number, val: number, suffix: string, tip: string) => {
    const [el, wd] = numInput(lo, hi, step, val, suffix, true, tip);
    addRow(form, label, el, tip);
    w[key] = wd;
  };
  add(fr, "colors", "Colours", 3, 5, 1, r.colors, "", "How many blob colours are dealt (3-5)." + RESTART);
  add(fr, "target", "Garbage rate", 1, 999, 1, r.target_points, " pts", "Points needed to send one garbage blob." + RESTART);
  add(fr, "margin", "Margin time", 0, 3600, 8, r.margin_time, " s (0 = off)", "After this many seconds the points needed per garbage blob start shrinking, so attacks hit harder and games end sooner." + RESTART);
  add(fr, "allclear", "All-clear bonus", 0, 20000, 70, r.all_clear_bonus, " pts", "Points added to the next chain after clearing the whole field." + RESTART);
  const checks: [string, string, boolean, string][] = [
    ["fever", "Fever garbage rule", r.fever_garbage, "Off (Tsu rules): garbage that is due falls after your next placement; a chain offsets what it can first.\nOn (Fever rules): garbage is held back as long as each placement pops something." + RESTART],
    ["hard", "Allow instant drop (Puyo)", r.hard_drop, "Let players drop a piece straight down with one key (Space by default)." + RESTART],
    ["sb", "Score battle", r.score_battle, "No garbage is sent: the first player to lead by the margin wins." + RESTART],
  ];
  for (const [k, label, v, tip] of checks) {
    const [el, wd] = checkInput(label, v, tip);
    fr.append(el);
    w[k] = wd;
  }
  add(fr, "sbm", "Score margin", 500, 1000000, 1000, r.score_battle_margin, " pts", "Lead needed to win a score battle." + RESTART);
  const seed = h("input", { type: "text", placeholder: "random", tip: "Fixes the sequence of pairs and pieces: the same text gives the same game every time. Leave blank for a random sequence." }) as HTMLInputElement;
  seed.value = s.d.seed;
  addRow(fr, "Pair seed", seed, "");
  add(ft, "fall", "Fall speed", 2, 240, 1, t.fall_interval, " frames", "Frames a piece takes to fall one row (60 frames = 1 second)." + RESTART);
  add(ft, "lock", "Lock delay", 1, 240, 1, t.lock_delay, " frames", "Frames a landed piece can still be moved before it locks." + RESTART);
  add(ft, "ai_int", "AI input speed", 1, 30, 1, t.ai_input_interval, " frames", "Frames between the AI's button presses: lower is faster." + RESTART);
  add(ft, "das", "Key repeat delay", 1, 60, 1, s.d.das_delay, " frames", "Frames a held left/right key waits before repeating.");
  add(ft, "arr", "Key repeat rate", 1, 30, 1, s.d.das_repeat, " frames", "Frames between repeats of a held left/right key.");
  puyo.append(gRules, gTime);

  const tr = s.trules(), tt = s.ttiming();
  const tetris = h("div", { class: "cols" });
  const gtr = section("Tetris rules"), gtt = section("Tetris timing and controls");
  const forms: Record<string, HTMLElement> = { r: h("div", { class: "form" }), t: h("div", { class: "form" }) };
  gtr.append(forms.r);
  gtt.append(forms.t);
  const tw = new Map<string, Widget>();
  for (const [src, key, label, kind, lo, hi, step, suffix, tip] of TETRIS_FIELDS) {
    const obj = src === "r" ? tr : tt;
    const val = tget(obj, key);
    let el: HTMLElement, wd: Widget;
    if (kind === "bool") {
      [el, wd] = checkInput(label, !!val, tip + RESTART);
      forms[src].append(el);
    } else if (kind === "choice") {
      const sel = select(lo as [string, string][], val);
      wd = { get: () => optionValue(sel), set: (v) => setValue(sel, v) };
      addRow(forms[src], label, sel, tip + RESTART);
    } else {
      [el, wd] = numInput(lo as number, hi, step, val, suffix, kind === "int", tip + RESTART);
      addRow(forms[src], label, el, tip + RESTART);
    }
    tw.set(`${src}:${key}`, wd);
  }
  tetris.append(gtr, gtt);

  const general = h("div", { class: "cols" });
  const gm = section("Hints and recording");
  const fm = h("div", { class: "form" });
  gm.append(fm);
  const [hel, hw] = numInput(0.2, 30, 0.5, s.d.hint_seconds, " s", false, "How long a hint keeps improving after a new piece appears.");
  addRow(fm, "Hint thinking time", hel, "How long a hint keeps improving after a new piece appears.");
  const [rel, rw] = checkInput("Record every game as a replay", s.d.save_replays, "Recorded games appear on the Replays page (stored in this browser).");
  fm.append(rel);
  general.append(gm);

  const ga = section("Animations");
  const fa = h("div", { class: "form" });
  ga.append(fa);
  const [ael, aw] = checkInput("No animations", loadNoAnimations(),
    "Chains pop, lines clear, garbage lands and the next piece appears at once, here and in the labs.\nPieces still fall at the speed set for them. The AIs are not adjusted for the faster pace, and the labs keep separate high scores for it." + RESTART);
  fa.append(ael);
  general.append(ga);

  const pages = [["Puyo", puyo], ["Tetris", tetris], ["General", general]] as [string, HTMLElement][];
  const tabs = h("div", { class: "subtabs" });
  const holder = h("div");
  const show = (i: number) => {
    holder.innerHTML = "";
    holder.append(pages[i][1]);
    Array.from(tabs.children).forEach((b, k) => b.classList.toggle("active", k === i));
  };
  pages.forEach(([name], i) => tabs.append(h("button", { class: "tab", onclick: () => show(i) }, name)));
  show(0);
  const body = h("div", { style: { width: "min(900px, 90vw)" } }, tabs, holder);

  const restoreDefaults = () => {
    const R = defaultRules(), T = defaultTiming(), D = defaults();
    w.colors.set(R.colors); w.target.set(R.target_points); w.margin.set(R.margin_time); w.allclear.set(R.all_clear_bonus);
    w.fever.set(R.fever_garbage); w.hard.set(R.hard_drop); w.sb.set(R.score_battle); w.sbm.set(R.score_battle_margin);
    seed.value = "";
    w.fall.set(T.fall_interval); w.lock.set(T.lock_delay); w.ai_int.set(T.ai_input_interval);
    w.das.set(D.das_delay); w.arr.set(D.das_repeat);
    hw.set(D.hint_seconds); rw.set(true); aw.set(false);
    const TR = defaultTetrisRules(), TT = defaultTetrisTiming();
    for (const [src, key] of TETRIS_FIELDS) tw.get(`${src}:${key}`)!.set(tget(src === "r" ? TR : TT, key));
    return false;
  };
  const apply = () => {
    const rr = s.rules();
    rr.colors = w.colors.get(); rr.target_points = w.target.get(); rr.margin_time = w.margin.get();
    rr.all_clear_bonus = w.allclear.get(); rr.fever_garbage = w.fever.get(); rr.hard_drop = w.hard.get();
    rr.score_battle = w.sb.get(); rr.score_battle_margin = w.sbm.get();
    const ti = s.timing();
    ti.fall_interval = w.fall.get(); ti.lock_delay = w.lock.get(); ti.ai_input_interval = w.ai_int.get();
    s.d.rules = rr;
    s.d.timing = ti;
    s.d.seed = seed.value.trim();
    s.d.das_delay = w.das.get();
    s.d.das_repeat = w.arr.get();
    s.d.hint_seconds = hw.get();
    s.d.save_replays = rw.get();
    saveNoAnimations(aw.get());
    const ntr = s.trules(), ntt = s.ttiming();
    for (const [src, key] of TETRIS_FIELDS) tset(src === "r" ? ntr : ntt, key, tw.get(`${src}:${key}`)!.get());
    s.d.trules = ntr;
    s.d.ttiming = ntt;
    s.save();
    onApply();
  };
  modal("Settings", body, [["Restore defaults", restoreDefaults], ["Cancel", () => {}], ["OK", apply, true]]);
}
