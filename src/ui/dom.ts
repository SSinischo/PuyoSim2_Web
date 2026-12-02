/** Tiny DOM helpers: elements, sections with a "?" help button, selects, modal dialogs and tooltips. */
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (k === "tip") el.dataset.tip = v;
    else if (k in el && typeof v !== "string") (el as any)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function section(title: string, helpHtml?: string, helpTip = ""): HTMLDivElement {
  const head = h("div", { class: "shead" }, h("span", {}, title));
  if (helpHtml) head.append(h("button", { class: "help", tip: helpTip || "What this shows", onclick: () => showHelp(title, helpHtml) }, "?"));
  return h("div", { class: "section" }, head);
}

export function select(options: [any, string][], value?: any, onChange?: (v: any) => void): HTMLSelectElement {
  const s = h("select");
  setOptions(s, options, value);
  if (onChange) s.addEventListener("change", () => onChange(optionValue(s)));
  return s;
}

const VALUES = new WeakMap<HTMLSelectElement, any[]>();
export function setOptions(s: HTMLSelectElement, options: [any, string][], value?: any) {
  s.innerHTML = "";
  VALUES.set(s, options.map((o) => o[0]));
  options.forEach(([, label], i) => s.append(h("option", { value: String(i) }, label)));
  if (value !== undefined) setValue(s, value);
}
export function optionValue(s: HTMLSelectElement): any {
  const vals = VALUES.get(s) || [];
  return vals[s.selectedIndex];
}
export function setValue(s: HTMLSelectElement, value: any): boolean {
  const vals = VALUES.get(s) || [];
  let i = vals.findIndex((v) => v === value);
  if (i < 0 && typeof value === "number") i = vals.findIndex((v) => typeof v === "number" && Math.abs(v - value) < 1e-6);
  if (i >= 0) s.selectedIndex = i;
  return i >= 0;
}
export function hasValue(s: HTMLSelectElement, value: any): boolean {
  return (VALUES.get(s) || []).includes(value);
}

export function checkbox(label: string, checked: boolean, onChange?: (v: boolean) => void, tip = ""): [HTMLLabelElement, HTMLInputElement] {
  const inp = h("input", { type: "checkbox" }) as HTMLInputElement;
  inp.checked = checked;
  if (onChange) inp.addEventListener("change", () => onChange(inp.checked));
  const lab = h("label", { class: "check", tip }, inp, h("span", {}, label));
  return [lab, inp];
}

export function setEnabled(el: HTMLElement, on: boolean) {
  const inputs = el.matches("input,select,button") ? [el] : Array.from(el.querySelectorAll("input,select,button"));
  inputs.forEach((x) => ((x as HTMLInputElement).disabled = !on));
  if (el.classList.contains("check")) el.classList.toggle("disabled", !on);
}

export interface ModalHandle {
  close(): void;
  body: HTMLDivElement;
}

export function modal(title: string, body: Node, buttons: [string, () => boolean | void, boolean?][] = [], onClose?: () => void): ModalHandle {
  const back = h("div", { class: "modal-back" });
  const bodyEl = h("div", { class: "mbody" }, body);
  const close = () => {
    back.remove();
    document.removeEventListener("keydown", esc, true);
    onClose?.();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !(e.target as HTMLElement)?.classList?.contains("listening")) {
      e.stopPropagation();
      e.preventDefault();
      close();
    }
  };
  const foot = h("div", { class: "mfoot" });
  for (const [label, fn, primary] of buttons) {
    foot.append(h("button", { class: primary ? "primary" : "", onclick: () => {
      if (fn() !== false) close();
    } }, label));
  }
  const box = h("div", { class: "modal" }, h("div", { class: "mhead" }, h("span", {}, title), h("button", { class: "help", onclick: close, tip: "Close" }, "×")), bodyEl);
  if (buttons.length) box.append(foot);
  back.append(box);
  back.addEventListener("mousedown", (e) => {
    if (e.target === back) close();
  });
  document.addEventListener("keydown", esc, true);
  document.body.append(back);
  return { close, body: bodyEl };
}

export function showHelp(title: string, html: string) {
  modal(title, h("div", { class: "helptext", style: { maxWidth: "640px" }, html }), [["Close", () => {}, true]]);
}

/** Tooltips for every element with data-tip (one shared floating box). */
export function installTooltips() {
  const tip = h("div", { class: "tip" });
  document.body.append(tip);
  let timer = 0;
  document.addEventListener("mouseover", (e) => {
    const el = (e.target as HTMLElement)?.closest?.("[data-tip]") as HTMLElement | null;
    clearTimeout(timer);
    if (!el || !el.dataset.tip) {
      tip.style.display = "none";
      return;
    }
    timer = window.setTimeout(() => {
      tip.textContent = el.dataset.tip!;
      const r = el.getBoundingClientRect();
      tip.style.display = "block";
      const tw = tip.offsetWidth, th = tip.offsetHeight;
      tip.style.left = Math.max(4, Math.min(window.innerWidth - tw - 4, r.left)) + "px";
      tip.style.top = (r.bottom + th + 8 < window.innerHeight ? r.bottom + 6 : r.top - th - 6) + "px";
    }, 450);
  });
  document.addEventListener("mousedown", () => (tip.style.display = "none"));
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** A canvas filling its parent, sized for the device pixel ratio; paint gets (ctx, css width, css height). */
export class AutoCanvas {
  canvas = h("canvas");
  ctx: CanvasRenderingContext2D;
  w = 0;
  h = 0;
  constructor(public parent: HTMLElement) {
    parent.append(this.canvas);
    this.ctx = this.canvas.getContext("2d")!;
  }
  begin(): boolean {
    const r = this.parent.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    this.w = r.width;
    this.h = r.height;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }
}
