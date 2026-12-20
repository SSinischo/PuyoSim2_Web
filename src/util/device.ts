import { storage } from "./storage";

/** Phones and tablets: touch as the main input and no hover. On these the site offers the mobile sim, unless a tablet
 * chose the PC view. index.html runs the same tests and redirect inline (so a phone is sent to sim.html before the full
 * app's code loads): keep the two in step. */
export function isMobile(): boolean {
  try {
    const ua = navigator.userAgent;
    if (/Android|iPhone|iPad|iPod|Mobi/i.test(ua)) return true;
    if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return true; // iPadOS asks for the desktop site
    return matchMedia("(hover: none) and (pointer: coarse)").matches;
  } catch {
    return false;
  }
}

/** Tablets (iPad, Android tablets, other touch screens at least 600 px on the short side): they may switch to the PC
 * view, the full app, which suits them with a keyboard attached. */
export function isTablet(): boolean {
  try {
    const ua = navigator.userAgent;
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return true;
    if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return true;
    if (/iPhone|iPod/i.test(ua)) return false;
    return isMobile() && Math.min(screen.width, screen.height) >= 600;
  } catch {
    return false;
  }
}

/** Stored as "puyosim2:pc-view" (index.html reads it under that name): a tablet chose the full app. */
export const PC_VIEW_KEY = "pc-view";

export function pcViewChosen(): boolean {
  return storage.get<boolean>(PC_VIEW_KEY, false) === true;
}

/** Whether this device should get the mobile sim instead of the full app. */
export function wantsSim(): boolean {
  return isMobile() && !(pcViewChosen() && isTablet());
}

/** Whether the Lab pages should use the spacious PC layout (no on-screen touch pads, maximized board & stats). */
export function isPcLayout(): boolean {
  return !wantsSim();
}

/** Tablet only: open the full app and keep opening it on later visits. */
export function switchToPcView() {
  storage.set(PC_VIEW_KEY, true);
  location.href = "./";
}

/** The mobile sim page's path next to the main page: "/" or "/index.html" or "/sim" -> "/sim.html" (in the same
 * folder); any other path (served the main page by the SPA fallback) -> "/sim.html". */
export function simPath(pathname: string, game: "puyo" | "tetris" = "puyo"): string {
  const page = /\/(index\.html|sim\/?|puyo-lab\/?|tlab\/?|tetris-lab\/?)?$/i;
  const target = game === "tetris" ? "/tlab.html" : "/sim.html";
  return page.test(pathname) ? pathname.replace(page, target) : target;
}
