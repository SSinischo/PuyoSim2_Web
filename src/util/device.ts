/** Phones and tablets: touch as the main input and no hover. On these the site offers only the mobile sim.
 * index.html runs the same test and redirect inline (so a phone is sent to sim.html before the full app's code
 * loads): keep the two in step. */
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

/** The mobile sim page's path next to the main page: "/" or "/index.html" or "/sim" -> "/sim.html" (in the same
 * folder); any other path (served the main page by the SPA fallback) -> "/sim.html". */
export function simPath(pathname: string): string {
  const page = /\/(index\.html|sim\/?)?$/i;
  return page.test(pathname) ? pathname.replace(page, "/sim.html") : "/sim.html";
}
