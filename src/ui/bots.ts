/** The Neural Bots page. Neural bots are trained by the desktop app (PyTorch, on the GPU); the web version
 * explains them and plays the search AIs and personalities, which need no trained network. */
import { h, section } from "./dom";

const TEXT = `<p><b>Neural bots</b> are residual convolutional networks over both boards that judge every legal
placement (simulated exactly with the real rules) and pick by a policy preference plus a win estimate. Feature set 2 adds
<i>search facts</i> from an exact search of each move, feature set 3 facts about surviving incoming garbage.</p>
<p>They are created and trained in the desktop app (<b>Bots &amp; Training</b>): self-play, practice against the search
presets, imitation of your recorded games, a strength rating, win rates against every preset, the version list with
rollback, and learning curves. Training runs on the GPU with PyTorch and needs the desktop app.</p>
<p>In the browser, every <b>search AI level</b> (Beginner to Maximum, Opener master, Cheater), every <b>Tetris AI
level and style</b>, and every <b>personality</b> you build on the AI Personalities page can play, give hints and be
watched. Replays recorded here can be exported as <code>.json.gz</code> and imported into the desktop app, where they
can serve as training data for "learn from my games".</p>`;

export class BotsPage {
  el: HTMLDivElement;
  constructor() {
    const sec = section("Neural bots");
    sec.append(h("div", { class: "helptext", html: TEXT }));
    this.el = h("div", { class: "detail", style: { padding: "10px", maxWidth: "820px" } }, sec);
  }
  refresh() {}
}
