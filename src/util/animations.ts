/** "No animations": one switch for the VS page and both labs, kept in this browser. */
import { storage } from "./storage";

const KEY = "no_animations";

export const loadNoAnimations = (): boolean => storage.get<boolean>(KEY, false) === true;
export const saveNoAnimations = (on: boolean) => storage.set(KEY, on);

/** Without animations a popup ("5-chain!", "TETRIS") stands still for this many frames instead of growing and fading. */
export const STILL_POPUP = 45;

/** The frame to draw a popup at. Standing still, it has the look it has once it stopped growing, then it is gone. */
export function popupFrame(popup: { frame: number }, frame: number, still: boolean): number {
  if (!still) return frame;
  return popup.frame + (frame - popup.frame < STILL_POPUP ? STILL_POPUP - 1 : 1000);
}
