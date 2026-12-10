import "./style.css";
import { setClearText } from "./ai/base";
import { clearText } from "./tetris/search";
import { App } from "./ui/app";
import { isMobile, simPath } from "./util/device";

// "/sim" (any path ending in /sim) opens the single-player mobile sim page, and on phones and tablets it is the only
// page (index.html already redirects them before this loads; this is the fallback)
if (/\/sim\/?$/i.test(location.pathname) || isMobile()) {
  location.replace(simPath(location.pathname) + location.hash);
} else {
  setClearText(clearText);
  new App(document.getElementById("app")!);
}
