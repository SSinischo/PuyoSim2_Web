/** The "3, 2, 1, GO!" before a game in real time, shared by the VS page (session.ts) and the two labs. */
export const COUNTDOWN_FRAMES = 3 * 60; // one second each
export const GO_FRAMES = 40; // how long "GO!" stays up once play starts

/** What a countdown shows with `left` frames to go, or `sinceGo` frames after its end: the text and the progress 0..1
 * within that step, or null once GO! is gone. */
export function countdownStep(left: number, sinceGo: number): [string, number] | null {
  if (left > 0) return [String(Math.floor((left - 1) / 60) + 1), 1 - (((left - 1) % 60) + 1) / 60];
  return sinceGo < GO_FRAMES ? ["GO!", sinceGo / GO_FRAMES] : null;
}

/** A lab's countdown. The game stands still while `left` > 0. */
export class LabCountdown {
  left = 0;
  private sinceGo = GO_FRAMES;
  private started = false; // this game has had its countdown, or a piece was placed in it

  newGame() {
    this.started = false;
  }

  /** After a new game or a change of mode: count down if the game runs by itself and has not started yet. In the other
   * modes the piece waits for the player anyway; an untouched game then gets its countdown when it goes live. */
  begin(live: boolean, moves: number) {
    this.left = live && moves === 0 && !this.started ? COUNTDOWN_FRAMES : 0;
    this.sinceGo = GO_FRAMES;
  }

  /** One frame of the lab's clock, with the pieces placed so far. */
  tick(moves: number) {
    if (this.left > 0) {
      this.left--;
      if (this.left === 0) {
        this.started = true;
        this.sinceGo = 0;
      }
      return;
    }
    if (moves > 0) this.started = true;
    if (this.sinceGo < GO_FRAMES) this.sinceGo++;
  }

  text(): [string, number] | null {
    return countdownStep(this.left, this.sinceGo);
  }
}
