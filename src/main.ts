import "./style.css";
import { setClearText } from "./ai/base";
import { clearText } from "./tetris/search";
import { App } from "./ui/app";
import { simPath, wantsSim } from "./util/device";

// "/sim" (any path ending in /sim) opens the single-player mobile sim page, and phones and tablets get it too unless a
// tablet chose the PC view (index.html already redirects them before this loads; this is the fallback)
if (/\/sim\/?$/i.test(location.pathname) || wantsSim()) {
  location.replace(simPath(location.pathname) + location.hash);
} else {
  setClearText(clearText);
  new App(document.getElementById("app")!);
}
