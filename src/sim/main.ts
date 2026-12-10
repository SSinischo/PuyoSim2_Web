import "./sim.css";
import { SimApp } from "./app";
import { showDesktopNoteOnce } from "./notice";

new SimApp(document.getElementById("sim")!);
showDesktopNoteOnce();
