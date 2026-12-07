import "./style.css";
import { setClearText } from "./ai/base";
import { clearText } from "./tetris/search";
import { App } from "./ui/app";

// "/sim" (any path ending in /sim) opens the single-player mobile sim page
const SIM_PATH = /\/sim\/?$/i;
if (SIM_PATH.test(location.pathname)) {
  location.replace(location.pathname.replace(SIM_PATH, "/sim.html") + location.hash);
} else {
  setClearText(clearText);
  new App(document.getElementById("app")!);
}
