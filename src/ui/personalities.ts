/** The AI Personalities page: Puyo and Tetris personalities, built-in and the user's own, with an editor for
 * every setting (port of ui/personalities.py). */
import {
  PersonalityKind, Personality, PUYO_KIND, TETRIS_KIND, loadAll, saveUser, newId, personalityValue, Param,
} from "../ai/personality";
import { h, section, select, optionValue, showHelp } from "./dom";
import { PlayerPicker, levelChoices } from "./picker";

export class PersonalitiesTabs {
  el: HTMLDivElement;
  pages: PersonalitiesPage[];
  constructor(onPlay: (kind: PersonalityKind, spec: string, watch: boolean) => void, onChanged: () => void) {
    this.pages = [new PersonalitiesPage(PUYO_KIND, onPlay, onChanged), new PersonalitiesPage(TETRIS_KIND, onPlay, onChanged)];
    const tabs = h("div", { class: "subtabs", style: { margin: "0", padding: "0 10px" } });
    const holder = h("div", { style: { flex: "1", minHeight: "0", display: "flex" } });
    const show = (i: number) => {
      holder.innerHTML = "";
      holder.append(this.pages[i].el);
      Array.from(tabs.children).forEach((b, k) => b.classList.toggle("active", k === i));
    };
    ["Puyo", "Tetris"].forEach((n, i) => tabs.append(h("button", { class: "tab", onclick: () => show(i) }, n)));
    show(0);
    this.el = h("div", { style: { flex: "1", display: "flex", flexDirection: "column", minHeight: "0" } }, tabs, holder);
  }
}

/** What the specs of the search AI a personality is based on start with. */
const specOf = (kind: PersonalityKind) => (kind.game === "tetris" ? "tsearch:" : "search:");

class PersonalitiesPage {
  el: HTMLDivElement;
  list: Personality[] = [];
  cur: Personality | null = null;
  work: Personality | null = null;
  dirty = false;
  items = h("div", { class: "items" });
  detail = h("div", { class: "detail" });

  constructor(public kind: PersonalityKind, public onPlay: (k: PersonalityKind, spec: string, watch: boolean) => void,
    public onChanged: () => void) {
    const bNew = h("button", { onclick: () => this.add({ id: newId(), name: "New personality", base: "strong", about: "", values: {} }) }, "New");
    const bDup = h("button", { onclick: () => this.duplicate() }, "Duplicate");
    const bDel = h("button", { onclick: () => this.remove() }, "Delete");
    const intro = kind.game === "tetris"
      ? "Tetris AIs with your own settings. Built-in ones are read-only: duplicate one to change it."
      : "Search AIs with your own settings. Built-in ones are read-only: duplicate one to change it.";
    const left = h("div", { class: "list" }, h("div", { class: "muted" }, intro), this.items, h("div", { class: "row" }, bNew, bDup, bDel));
    this.el = h("div", { class: "listpage" }, left, this.detail);
    this.reload();
  }

  reload(select?: string) {
    this.list = loadAll(this.kind);
    this.items.innerHTML = "";
    for (const p of this.list) {
      const it = h("div", { class: "item" }, h("div", {}, p.name + (p.builtin ? "" : "  ✎")),
        h("div", { class: "sub" }, `${this.kind.scale.find(p.base)?.label ?? "Strong"}${p.builtin ? " · built in" : ""}`));
      it.onclick = () => this.select(p.id);
      it.dataset.id = p.id;
      this.items.append(it);
    }
    this.select(select || this.cur?.id || this.list[0]?.id);
  }

  select(id?: string) {
    const p = this.list.find((x) => x.id === id) || this.list[0];
    if (!p) return;
    this.cur = p;
    this.work = JSON.parse(JSON.stringify(p));
    this.dirty = false;
    Array.from(this.items.children).forEach((c) => c.classList.toggle("sel", (c as HTMLElement).dataset.id === p.id));
    this.render();
  }

  userList(): Personality[] {
    return this.list.filter((p) => !p.builtin);
  }

  add(p: Personality) {
    saveUser(this.kind, [...this.userList(), p]);
    this.onChanged();
    this.reload(p.id);
  }

  duplicate() {
    if (!this.work) return;
    const p = JSON.parse(JSON.stringify(this.work));
    p.id = newId();
    p.name = `${this.work.name} (copy)`;
    delete p.builtin;
    this.add(p);
  }

  remove() {
    if (!this.cur || this.cur.builtin) return;
    if (!confirm(`Delete the personality "${this.cur.name}"?`)) return;
    saveUser(this.kind, this.userList().filter((p) => p.id !== this.cur!.id));
    this.cur = null;
    this.onChanged();
    this.reload();
  }

  save() {
    if (!this.work || !this.cur || this.cur.builtin) return;
    saveUser(this.kind, this.userList().map((p) => (p.id === this.work!.id ? this.work! : p)));
    this.dirty = false;
    this.onChanged();
    this.reload(this.work.id);
  }

  private paramWidget(prm: Param, ro: boolean): HTMLElement {
    const p = this.work!;
    const val = personalityValue(this.kind, p, prm.key);
    const changed = () => {
      this.dirty = true;
      saveBtn && (saveBtn.disabled = ro);
      this.renderMarks();
    };
    const saveBtn = this.detail.querySelector("#psave") as HTMLButtonElement | null;
    let input: HTMLElement;
    if (prm.kind === "bool") {
      const cb = h("input", { type: "checkbox", disabled: ro }) as HTMLInputElement;
      cb.checked = !!val;
      cb.onchange = () => {
        p.values[prm.key] = cb.checked;
        changed();
      };
      input = cb;
    } else if (prm.kind === "choice") {
      const sel = select(prm.options, val ?? "");
      sel.disabled = ro;
      sel.onchange = () => {
        p.values[prm.key] = optionValue(sel);
        changed();
      };
      input = sel;
    } else {
      const inp = h("input", { type: "number", min: prm.lo, max: prm.hi, step: prm.step, disabled: ro }) as HTMLInputElement;
      inp.value = String(prm.kind === "int" ? Math.round(val) : Math.round(val * 1000) / 1000);
      inp.onchange = () => {
        let v = Number(inp.value);
        if (!Number.isFinite(v)) return;
        v = Math.max(prm.lo, Math.min(prm.hi, v));
        p.values[prm.key] = prm.kind === "int" ? Math.round(v) : v;
        changed();
      };
      input = inp;
    }
    const row = h("label", { class: "param", tip: prm.tip }, h("span", {}, prm.label + (prm.suffix ? ` (${prm.suffix.trim()})` : "")), input);
    row.dataset.key = prm.key;
    return row;
  }

  private renderMarks() {
    const p = this.work!;
    this.detail.querySelectorAll(".param").forEach((el) => {
      const key = (el as HTMLElement).dataset.key!;
      el.classList.toggle("changed", key in p.values);
    });
    const save = this.detail.querySelector("#psave") as HTMLButtonElement | null;
    if (save) save.textContent = this.dirty ? "Save *" : "Save";
  }

  render() {
    const p = this.work!;
    const ro = !!p.builtin;
    this.detail.innerHTML = "";
    const name = h("input", { type: "text", disabled: ro, style: { minWidth: "220px" } }) as HTMLInputElement;
    name.value = p.name;
    name.oninput = () => {
      p.name = name.value || "Unnamed";
      this.dirty = true;
      this.renderMarks();
    };
    const kind = specOf(this.kind);
    const onBase = () => {
      p.base = base.spec.slice(kind.length);
      this.dirty = true;
      this.render();
    };
    const base = new PlayerPicker("The search AI it starts from: every setting you do not change follows it.", onBase, onBase);
    base.setChoices(levelChoices(this.kind.game));
    base.show(kind + p.base) || base.show(`${kind}strong`);
    base.enable(!ro);
    const about = h("input", { type: "text", disabled: ro, placeholder: "what it does", style: { flex: "1" } }) as HTMLInputElement;
    about.value = p.about;
    about.oninput = () => {
      p.about = about.value;
      this.dirty = true;
      this.renderMarks();
    };
    const bReset = h("button", { disabled: ro, onclick: () => {
      p.values = {};
      this.dirty = true;
      this.render();
    } }, "Reset to base level");
    const bSave = h("button", { id: "psave", class: "primary", disabled: ro, onclick: () => this.save() }, "Save");
    const spec = `${this.kind.spec}:${p.id}`;
    const bPlay = h("button", { onclick: () => {
      if (this.dirty && !ro) this.save();
      this.onPlay(this.kind, spec, false);
    } }, "Play against it");
    const bWatch = h("button", { onclick: () => {
      if (this.dirty && !ro) this.save();
      this.onPlay(this.kind, spec, true);
    } }, "Watch vs Strong");
    const head = section(ro ? "Built-in personality (read-only)" : "Personality");
    head.append(h("div", { class: "row", style: { flexWrap: "wrap", gap: "8px" } }, h("span", {}, "Name"), name, h("span", {}, "Based on"), base.el),
      h("div", { class: "row", style: { marginTop: "8px" } }, h("span", {}, "About"), about),
      h("div", { class: "row", style: { marginTop: "10px", flexWrap: "wrap" } }, bReset, bSave, bPlay, bWatch,
        h("button", { class: "help", tip: "Where the tactics come from", onclick: () => showHelp("Tactics", this.kind.tactics) }, "?")));
    this.detail.append(head);
    const cols = h("div", { class: "cols" });
    for (const groups of this.kind.columns) {
      const col = h("div", { style: { flex: "1 1 300px", display: "flex", flexDirection: "column", gap: "10px" } });
      for (const g of groups) {
        const sec = section(g);
        for (const prm of this.kind.params.filter((x) => x.group === g)) sec.append(this.paramWidget(prm, ro));
        col.append(sec);
      }
      cols.append(col);
    }
    this.detail.append(cols, h("div", { class: "muted" }, ro ? "Values shown are this personality's. Duplicate it to make your own version."
      : "Blue labels are values this personality changes from its base level."));
    this.renderMarks();
  }
}
