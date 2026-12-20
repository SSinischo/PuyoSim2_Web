import "../sim/sim.css";
import { TLabApp } from "./app";
import { showDesktopNoteOnce } from "../sim/notice";

new TLabApp(document.getElementById("tlab")!);
showDesktopNoteOnce();
