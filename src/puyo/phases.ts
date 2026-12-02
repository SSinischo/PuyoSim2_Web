/** Phase numbers and per-frame inputs shared by the Puyo and falling-block players. */
export const PH_SPAWN = 0, PH_FALL = 1, PH_SETTLE = 2, PH_POP = 3, PH_DROP = 4, PH_GARBAGE = 5, PH_DEAD = 6;
export const PH_CLEAR = 7;
export const PHASE_NAMES = ["spawn", "fall", "settle", "pop", "drop", "garbage", "dead", "clear"];
export const FAR = 2 ** 50;

/** Inputs for one frame: single presses plus held soft drop. */
export class Inputs {
  left = false;
  right = false;
  cw = false;
  ccw = false;
  down = false;
  hard = false;
  hold = false;
  clear() {
    this.left = this.right = this.cw = this.ccw = this.down = this.hard = this.hold = false;
  }
}
