# PuyoSim2 Web

The browser version of PuyoSim2 (the desktop app is in [PuyoSim2](https://github.com/SSinischo/PuyoSim2)): a 6x12
four-colour chain-battle puzzle simulator and a falling-block game with the rules and timing of Puyo Puyo Tetris 2,
with the desktop app's search AIs, personalities, hints, chain trigger view, undo, untimed mode and replays.

## What is ported

| Desktop module | Web module |
|---|---|
| `rules.py`, `core.py`, `engine.py` | `src/puyo/` (rules kernel, real-time and headless match engine) |
| `tetris/rules.py`, `core.py`, `engine.py`, `steer.py` | `src/tetris/` (SRS, T-spins, attack tables, garbage, cross-play) |
| `ai/bits.py`, `search_core.py`, `tetris/bitcore.py`, `search_core.py` | `kernel/` (beam searches over sampled futures, compiled to WebAssembly) |
| `ai/search.py`, `levels.py`, `forms.py`, `personality.py` | `src/ai/` (decisions, presets, difficulty scale, personalities) |
| `tetris/search.py`, `openbook.py`, `openers.py`, `fourwide.py`, `tpersonality.py` | `src/tetris/`, `src/ai/personality.ts` |
| `session.py`, `settings.py`, `replay.py`, `gamestats.py` | `src/session.ts`, `src/settings.ts`, `src/replay.ts`, `src/gamestats.ts` |
| `ui/*.py` (Qt) | `src/ui/` (canvas rendering, DOM panels) |

The AIs think in Web Workers (`src/ai/worker.ts`), one per AI seat plus one for hints, so the game loop stays at
60 fps and the page itself never loads the searches.

Not ported: the neural bots and their training (PyTorch on the GPU). The Neural Bots tab explains this; replays
exported here (`.json.gz`, the desktop format) can be imported into the desktop app as training data, and desktop
replays can be imported here.

## The AIs, and keeping them up to date with the desktop app

The search AIs decide exactly what the desktop app's decide. Three parts make them up:

- **Data** (`src/data/*.json`): presets, weights, the difficulty scale, the personalities, Tetris opener templates and the
  opening book, all exported from the desktop app. Nothing of it is typed in twice.
- **The searches** (`kernel/*.ts`): AssemblyScript, compiled to WebAssembly with SIMD and embedded in
  `src/ai/kernelData.ts`. After a change there, run `npm run kernel`. They need Safari 16.4, Chrome 91 or Firefox 89; in an
  older browser the AIs say so and play any legal move.
- **The decisions** (`src/ai/search.ts`, `src/tetris/search.ts`): when to fire, answer, build or follow an opener.

When the desktop's AIs have changed:

```
<desktop>/.venv/Scripts/python tools/export_from_desktop.py <desktop repo path>      # presets, weights, personalities, openers
<desktop>/.venv/Scripts/python tools/decisions_from_desktop.py <desktop repo path>   # what they decide now, for the test
npm test                                                                             # parity.test.ts names what differs
```

`tests/parity.test.ts` lets both games' AIs decide on stored positions with the same random numbers as the desktop's and
compares moves, values, plans and reasons, and replays whole games in this engine; what it names has to be ported by hand.

Checked on 2026-12-26 against desktop commit `372dee3`: 7,173 decisions of 34 levels and styles and 11 personalities (25
differ, each an exact tie), and 12 whole games with 1,442 moves, identical to the end. The new dealing of the opening pairs
(desktop commit `571ae18`) is in both; the stored decisions were exported again after it.

Against the AIs this version had before (1 December), full thinking, each pair of games on the same pieces with the sides
swapped:

| New against old | Hard | Strong | Maximum |
|---|---|---|---|
| Puyo against Puyo | 85% (72 games) | 92% (26) | 79% (14) |
| Tetris against Tetris | 79% (24) | 85% (62) | 63% (30) |
| New Puyo against old Tetris | 79% (90) | 55% (110) | |
| New Tetris against old Puyo | 81% (106) | 92% (62) | |

Thinking time per move in Edge on a Ryzen 9700X: Hard 5 ms (Puyo) and 9 ms (Tetris), Strong 62 and 61 ms, Maximum 186 and
219 ms. The desktop app uses several threads, a worker has one, and most computers are slower than this one. An AI in a
live game therefore does not wait for the end of its search (`AIController` in `src/ai/controller.ts`):

- A Tetris AI plays the best placement it has found once its reaction time is over. Letting Maximum finish first lost 19-7,
  and 69-1 on a machine three times slower.
- A Puyo AI plays the best move it has found after 100 ms. On this machine that costs nothing measurable; on one three times
  slower, a limit of 150 ms won 146-26 against the whole search, and limits from 40 to 150 ms were about equal.

In untimed mode both finish their search.

## No animations

Off by default. When on, pops, line clears, falls, attacks and the next piece all resolve in the frame a piece locks, in
battles, solo games and both labs. Fall speed, lock delay and key repeat stay as they are, and the AIs are not adjusted.
The switch is in Settings > General on the VS page and in the menu of each lab; it is one setting for all three pages
(`src/util/animations.ts`), and lab challenges played with it keep their own high scores.

## Mobile sim (`sim.html`)

A single-player page for phones (laid out for an iPhone 15 Pro Max, works in any orientation and on desktop), opened
from the main page's "Mobile sim" button, `/sim.html` or `/sim`. Source: `src/sim/`.

On phones and tablets it is the only page: `index.html` sends them to `sim.html` before the full app loads (an inline
script; the same test is `isMobile()` in `src/util/device.ts`: a mobile user agent, iPadOS, or touch without hover).
On the first visit there a note (`src/sim/notice.ts`) says the desktop version has more, and the menu's link to the
main page is replaced by the same note.

- **Modes:** Live (real time), Paused (the pair waits until you drop it; tap a column to move it there, tap its own
  column again to drop) and Edit (paint any cell, including the hidden row, with a colour, garbage or the eraser;
  recolour the coming pairs by tapping the queue).
- **Start:** as on the VS page, a new game in Live and every challenge begin with 3, 2, 1 (`src/util/countdown.ts`), also a
  paused game that goes live before its first pair. F2 or R starts a new game, or the challenge again.
- **Simulation:** Run plays the edited board's chain, Step stops before every link, Back returns to the board you
  built, Play continues the game from what is shown. "Step through chains" (menu) also stops between links in Live
  and Paused play.
- **Info panel:** score, the chain link by link (groups popped by colour, chain power, colour and group bonus, points,
  garbage so far), garbage generated with icons, leftover points, offset of incoming garbage and all clears. In Edit
  mode it predicts the board's chain as you paint.
- **Menu:** new game / restart sequence / fixed seed, colours, next pairs shown, opening 3-colour pairs, target points,
  Tsu or Fever garbage, no animations, chain animation speed (½× to instant), fall speed, auto-repeat, display toggles, queued
  incoming garbage for offset practice, saved positions and shareable position links (`#b=<board>&q=<pairs>`).
- **Layout:** Menu > Customize layout. Drag panels (board, queue, info, move pad, rotate, bot move, edit colours,
  edit actions, toolbar) to move them, drag the corner to resize, hide or fade them. Portrait and landscape keep separate layouts.
  Until it is customized, the phone and tablet layout is worked out from the screen's size (`defaultLayout` in
  `src/sim/layout.ts`, `defaultTLayout` in `src/tlab/layout.ts`), so it fits an iPhone and an iPad in both orientations.
- **Queue and hold:** both labs' PC view draws them beside the field with the VS page's own code (`drawNextQueue`,
  `drawTetrisNext`, `drawTetrisHold`): hold at the upper left, next at the upper right. Tetris Lab does the same on phones
  and tablets, unless the layout shows the "Hold & Next" panel.
- **Bot:** Maximum's search as a solo builder (`SIM_PRESETS.solo` in `src/ai/presets.ts`: `build_only`, `keep_fire`,
  `endless`) thinks about each Live/Paused position in a worker (`src/sim/bot.ts`, loaded only when a bot option is
  on), sampling more futures until the pair is placed. It ignores garbage and builds without popping as long as the
  chain can still grow. For each building move it averages, over the sampled futures, the chain that move still holds
  (nothing where it tops out). Once no building move is expected to add at least ~10% to the chain it can fire now,
  i.e. building on near the top would only risk it, it fires. Once the chain has 4+ links it only plays moves that keep
  85% of it (or set up a fire with the visible pairs), the least damaging one if none does, and when every building
  move tops out it fires the bigger of what pops now and what the visible pairs set up. Menu > Bot > When to fire picks
  this "Extend" style (default) or "Fire ASAP" (`SIM_PRESETS.solo_asap`, `fire_asap`): it sets off the chain the board
  holds as soon as a placement pops it, with this pair or along the visible pairs. Also in Menu > Bot: hints on the
  board (off, next move, or the full plan numbered 1-2-3) and the "Bot move"
  button (plays its move for the current pair at once; key B). Its plan and sample count show in the info panel.
- **Undo / redo** through placements (in Edit mode: through edits). Options, layout, the game in progress and saved
  positions stay in the browser (localStorage). Adding the page to the Home Screen runs it full screen.

The game model (`src/sim/game.ts`) drives the same `Match`/`Player` engine as the main page, so timing, scoring and
garbage are identical; `src/sim/chain.ts` adds the link-by-link breakdown (checked against `core.resolve` in
`tests/sim.test.ts`).

## Develop

```
npm install
npm run dev        # local server with hot reload
npm run build      # type check and build into dist/
npm test           # engine and AI tests (vitest)
npm run kernel     # compile kernel/ after changing it
```

## Deploy

The site is the AWS Amplify Gen 3 app `puyosim` (region us-east-2), connected to this repository: every push to
`main` builds (`npm install`, `npm run build`) and deploys `dist/` to production. Settings are in `amplify.jsonc`.

```
aws amplifygen3 app get --app puyosim --region us-east-2
```
