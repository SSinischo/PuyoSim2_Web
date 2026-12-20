/** A one-time note on phones and tablets: this page is all the site offers there, and the desktop version has more. */
import { storage } from "../util/storage";
import { isMobile, isTablet } from "../util/device";

const SEEN_KEY = "sim:desktop-note-seen";

export const DESKTOP_FEATURES = "versus play against the search AIs, the falling-block game and cross-play, " +
  "AI personalities, the chain trigger view and replays";

export function showDesktopNoteOnce() {
  if (!isMobile() || storage.get<boolean>(SEEN_KEY, false)) return;
  const back = document.createElement("div");
  back.className = "sheet-back";
  const sheet = document.createElement("div");
  sheet.className = "sheet note-sheet";
  const head = document.createElement("div");
  head.className = "sh-head";
  const title = document.createElement("div");
  title.className = "sh-title";
  title.textContent = "Welcome to Puyo & Tetris Lab";
  head.append(title);
  const body = document.createElement("div");
  body.className = "sh-help";
  body.innerHTML = `<p>This is the single-player Lab for mobile and desktop: Puyo Lab (with custom board sizes like Tiny Puyo), Tetris Lab (with an Opening Trainer), board editors, challenge modes, high scores and AI hints.</p>` + (isTablet()
    ? `<p><b>There's more in the PC view:</b> tap <b>PC</b> in the toolbar for ${DESKTOP_FEATURES}. It works best with a
keyboard; its Mobile view button brings you back here.</p>`
    : `<p><b>There's more on desktop:</b> open this site in a computer's browser for ${DESKTOP_FEATURES}.</p>`);
  const ok = document.createElement("button");
  ok.className = "primary note-ok";
  ok.textContent = "Got it";
  const close = () => {
    storage.set(SEEN_KEY, true);
    back.remove();
  };
  ok.addEventListener("click", close);
  back.addEventListener("pointerdown", (e) => {
    if (e.target === back) close();
  });
  sheet.append(head, body, ok);
  back.append(sheet);
  document.body.append(back);
}
