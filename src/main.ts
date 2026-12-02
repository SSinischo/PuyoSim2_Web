import "./style.css";
import { setClearText } from "./ai/base";
import { clearText } from "./tetris/search";
import { App } from "./ui/app";

setClearText(clearText);
new App(document.getElementById("app")!);
