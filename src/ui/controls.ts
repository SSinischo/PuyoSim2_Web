/** Key bindings: normalising browser key names, the key map and the Controls window (port of ui/controls.py). */
import { CONTROLS, CONTROL_SLOTS, Settings, defaults } from "../settings";
import { h, modal } from "./dom";

const NAMES: Record<string, string> = {
  " ": "Space", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", Escape: "Esc", Enter: "Enter",
  Backspace: "Backspace", Tab: "Tab", Shift: "Shift", Control: "Ctrl", Alt: "Alt", Delete: "Del", Insert: "Ins",
  PageUp: "PgUp", PageDown: "PgDown",
};

/** The stored form of a KeyboardEvent.key: letters lower case, everything else as the browser names it. */
export function normKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}

export function keyName(key: string): string {
  if (!key) return "";
  if (NAMES[key]) return NAMES[key];
  return key.length === 1 ? key.toUpperCase() : key;
}

export function buildKeymap(controls: Record<string, string[]>): Map<string, string> {
  const m = new Map<string, string>();
  for (const [action] of CONTROLS) for (const k of controls[action] || []) if (k && !m.has(normKey(k))) m.set(normKey(k), action);
  return m;
}

/** The controls window: every key binding, remappable (click a key, then press the new one). */
export function showControls(settings: Settings, onApply: () => void, onClose?: () => void) {
  const work: Record<string, string[]> = JSON.parse(JSON.stringify(settings.d.controls));
  const table = h("table", { class: "keytable" });
  let listening: HTMLButtonElement | null = null;
  const render = () => {
    table.innerHTML = "";
    for (const [action, label] of CONTROLS) {
      const tr = h("tr", {}, h("td", {}, label));
      for (let slot = 0; slot < CONTROL_SLOTS; slot++) {
        const key = (work[action] || [])[slot] || "";
        const btn = h("button", { class: "keybtn" }, key ? keyName(key) : "—") as HTMLButtonElement;
        btn.onclick = () => {
          if (listening) listening.classList.remove("listening");
          listening = btn;
          btn.classList.add("listening");
          btn.textContent = "press a key…";
          const onKey = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopPropagation();
            document.removeEventListener("keydown", onKey, true);
            btn.classList.remove("listening");
            listening = null;
            const k = normKey(e.key);
            const list = [...(work[action] || [])];
            while (list.length < CONTROL_SLOTS) list.push("");
            if (k === "Delete" || k === "Backspace" && e.shiftKey) list[slot] = "";
            else {
              // a key does one thing: take it away from any other action
              for (const a of Object.keys(work)) work[a] = (work[a] || []).map((x) => (normKey(x) === k ? "" : x));
              list[slot] = k;
            }
            work[action] = list.filter((x, i) => x || i < CONTROL_SLOTS);
            render();
          };
          document.addEventListener("keydown", onKey, true);
        };
        tr.append(h("td", {}, btn));
      }
      table.append(tr);
    }
  };
  render();
  const body = h("div", { style: { minWidth: "520px" } },
    h("p", { class: "muted", style: { marginTop: "0" } }, "Click a key to change it, then press the new key (Delete clears it). Each action can have two keys."),
    table);
  modal("Controls", body, [
    ["Restore defaults", () => {
      Object.assign(work, JSON.parse(JSON.stringify(defaults().controls)));
      render();
      return false;
    }],
    ["Cancel", () => {}],
    ["OK", () => {
      settings.d.controls = Object.fromEntries(Object.entries(work).map(([a, ks]) => [a, ks.filter(Boolean)]));
      settings.save();
      onApply();
    }, true],
  ], onClose);
}
