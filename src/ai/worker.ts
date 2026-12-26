/// <reference lib="webworker" />
/** A thinking worker: one AI (thinker.ts). */
import { Thinker } from "./thinker";

const thinker = new Thinker((m) => self.postMessage(m));
self.onmessage = (ev: MessageEvent) => thinker.handle(ev.data);
