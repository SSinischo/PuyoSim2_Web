/** Small line icons (24 x 24, drawn in the current text colour) for the sim's buttons. */
const P: Record<string, string> = {
  left: `<path d="M15 5l-7 7 7 7"/>`,
  right: `<path d="M9 5l7 7-7 7"/>`,
  down: `<path d="M5 9l7 7 7-7"/>`,
  hard: `<path d="M6 4l6 6 6-6"/><path d="M6 10l6 6 6-6"/><path d="M5 20.5h14"/>`,
  ccw: `<path d="M3 4v6h6"/><path d="M3.6 15a9 9 0 1 0 2.1-9.4L3 10"/>`,
  cw: `<path d="M21 4v6h-6"/><path d="M20.4 15a9 9 0 1 1-2.1-9.4L21 10"/>`,
  undo: `<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>`,
  redo: `<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>`,
  menu: `<path d="M4 6h16M4 12h16M4 18h16"/>`,
  run: `<path d="M7 4.5l12 7.5-12 7.5z" fill="currentColor"/>`,
  step: `<path d="M5 4.5l10 7.5-10 7.5z" fill="currentColor"/><path d="M19 4.5v15"/>`,
  back: `<path d="M3 4v5h5"/><path d="M3.5 13.5A8.5 8.5 0 1 0 6 6.5L3 9"/>`,
  gravity: `<path d="M12 3v12"/><path d="M7 10.5l5 5 5-5"/><path d="M4 20.5h16"/>`,
  clear: `<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/>`,
  play: `<path d="M5 12h11"/><path d="M12 7l5 5-5 5"/><path d="M20 4v16"/>`,
  eraser: `<path d="M8 20h12"/><path d="M14.5 4.5l5 5L10 19H6l-2.5-2.5z"/><path d="M9.5 9.5l5 5"/>`,
  bot: `<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4"/><circle cx="12" cy="3.2" r="1"/><path d="M9 13v1.5M15 13v1.5"/><path d="M2 12.5v3M22 12.5v3"/>`,
  next: `<path d="M6 4.5l10 7.5-10 7.5z" fill="currentColor"/><path d="M19 4.5v15"/>`,
  hold: `<path d="M7 7h10l-3-3"/><path d="M17 17H7l3 3"/><path d="M7 7v4M17 17v-4"/>`,
  trophy: `<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3"/>`,
  restart: `<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>`,
  book: `<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z"/><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>`,
};

export function icon(name: string): string {
  return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"` +
    ` stroke-linejoin="round" aria-hidden="true">${P[name] || ""}</svg>`;
}
