/** Choosing a player: a list of players and, for the AIs that have one, a difficulty from 1 to 10 (port of
 * chainbot/ui/picker.py). */
import { HIGHEST, LOWEST, Scale } from "../ai/levels";
import { splitLevel } from "../ai/agents";
import { SCALE } from "../ai/presets";
import { TSCALE } from "../tetris/presets";
import type { Game } from "../types";
import { h, hasValue, optionValue, select, setEnabled, setOptions, setValue } from "./dom";

const LEVEL_TIP = "Difficulty, from 1 (beginner) to 10 (the strongest). Every step is about the same gain in strength. "
  + "The slider moves in halves; type a number for anything between, such as 4.3.";

/** [spec, label] of a game's search AI: all-round and in each style (with a difficulty), then the fixed ones. */
export function levelChoices(game: Game): [string, string][] {
  const [kind, name, scale]: [string, string, Scale<any>] = game === "tetris" ? ["tsearch", "Tetris AI", TSCALE] : ["search", "Search AI", SCALE];
  const entry = (k: string, end: string): [string, string] => [`${kind}:${k}${end}`, `${name} - ${scale.presets[k].label}`];
  const fixed = Object.keys(scale.presets).filter((k) => !scale.ladder.includes(k) && !scale.styles.includes(k));
  return [[`${kind}:`, name], ...scale.styles.map((k) => entry(k, ":")), ...fixed.map((k) => entry(k, ""))];
}

/** A list entry whose spec ends in ":" is an AI with a difficulty: the slider under the list completes it. */
export class PlayerPicker {
  readonly el: HTMLDivElement;
  private list: HTMLSelectElement;
  private slider: HTMLInputElement;
  private box: HTMLInputElement;
  private row: HTMLElement;
  private level = 5;

  /** onPick: another player was chosen; onLevel: the same one at another difficulty. */
  constructor(tip: string, onPick: () => void, onLevel: () => void) {
    this.list = select([], undefined, () => {
      this.showLevel();
      onPick();
    });
    this.list.dataset.tip = tip;
    this.slider = h("input", { type: "range", min: LOWEST, max: HIGHEST, step: 0.5, "aria-label": "Difficulty" });
    this.box = h("input", { type: "number", min: LOWEST, max: HIGHEST, step: 0.5, inputmode: "decimal", "aria-label": "Difficulty" });
    this.slider.addEventListener("input", () => (this.box.value = this.slider.value));
    for (const w of [this.slider, this.box]) {
      w.addEventListener("change", () => {
        const v = Number(w.value);
        if (w.value && Number.isFinite(v)) this.level = Math.round(Math.min(HIGHEST, Math.max(LOWEST, v)) * 10) / 10;
        this.showLevel();
        onLevel();
      });
    }
    this.row = h("label", { class: "level", tip: LEVEL_TIP }, h("span", {}, "Difficulty"), this.slider, this.box);
    this.el = h("div", { class: "picker" }, this.list, this.row);
  }

  private showLevel() {
    this.slider.value = this.box.value = String(this.level);
    this.row.style.display = this.hasLevel() ? "" : "none";
  }

  private hasLevel(): boolean {
    return String(optionValue(this.list) ?? "").endsWith(":");
  }

  setChoices(choices: [string, string][]) {
    setOptions(this.list, choices, optionValue(this.list));
    this.showLevel();
  }

  get spec(): string {
    return (optionValue(this.list) ?? "") + (this.hasLevel() ? this.level : "");
  }

  get label(): string {
    return (this.list.selectedOptions[0]?.text ?? "") + (this.hasLevel() ? `, ${this.level}` : "");
  }

  /** Show a player; false (and no change) if it is not in the list. */
  show(spec: string): boolean {
    const got = hasValue(this.list, spec) ? null : splitLevel(spec);
    if (!setValue(this.list, got ? got[0] : spec)) return false;
    if (got) this.level = Math.round(got[1] * 10) / 10;
    this.showLevel();
    return true;
  }

  enable(on: boolean) {
    setEnabled(this.el, on);
  }
}
