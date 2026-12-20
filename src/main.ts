import "./style.css";
import { setClearText } from "./ai/base";
import { clearText } from "./tetris/search";
import { App } from "./ui/app";
import { simPath, wantsSim } from "./util/device";
import { storage } from "./util/storage";

if (/\/(tlab|tetris-lab)\/?$/i.test(location.pathname)) {
  location.replace(simPath(location.pathname, "tetris") + location.hash);
} else if (/\/(sim|puyo-lab)\/?$/i.test(location.pathname)) {
  location.replace(simPath(location.pathname, "puyo") + location.hash);
} else if (wantsSim()) {
  const last = storage.get<string>("lab:last-game", "puyo") === "tetris" ? "tetris" : "puyo";
  location.replace(simPath(location.pathname, last) + location.hash);
} else {
  setClearText(clearText);
  new App(document.getElementById("app")!);
}
