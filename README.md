# PuyoSim2 Web

The browser version of PuyoSim2 (the desktop app is in [PuyoSim2](https://github.com/SSinischo/PuyoSim2)): a 6x12
four-colour chain-battle puzzle simulator and a falling-block game with the rules and timing of Puyo Puyo Tetris 2,
with the desktop app's search AIs, personalities, hints, chain trigger view, undo, untimed mode and replays.

## What is ported

| Desktop module | Web module |
|---|---|
| `rules.py`, `core.py`, `engine.py` | `src/puyo/` (rules kernel, real-time and headless match engine) |
| `tetris/rules.py`, `core.py`, `engine.py`, `steer.py` | `src/tetris/` (SRS, T-spins, attack tables, garbage, cross-play) |
| `ai/search_core.py`, `search.py`, `forms.py`, `personality.py` | `src/ai/` (beam search over sampled futures, decision layer, presets, personalities) |
| `tetris/search_core.py`, `search.py`, `openbook.py`, `openers.py`, `fourwide.py`, `tpersonality.py` | `src/tetris/`, `src/ai/personality.ts` |
| `session.py`, `settings.py`, `replay.py`, `gamestats.py` | `src/session.ts`, `src/settings.ts`, `src/replay.ts`, `src/gamestats.ts` |
| `ui/*.py` (Qt) | `src/ui/` (canvas rendering, DOM panels) |

The AIs think in Web Workers (`src/ai/worker.ts`), one per AI seat plus one for hints, so the game loop stays at
60 fps. Because the browser searches about 2-3x slower than the desktop's numba-compiled threads, each AI gets 1.5x its
desktop thinking time (`WEB_THINK_SCALE` in `src/ai/controller.ts`).

Measured parity: Puyo Strong against Tetris Hard over the same 8 seeds won 5 of 8 in the web port and 6 of 8 in the
desktop app (full searches). Strong solo builds and fires 9-chains as on the desktop.

Not ported: the neural bots and their training (PyTorch on the GPU). The Neural Bots tab explains this; replays
exported here (`.json.gz`, the desktop format) can be imported into the desktop app as training data, and desktop
replays can be imported here.

Data tables built by the desktop app at start-up (Tetris opener templates and opening book stages) are exported with
`tools/export_from_desktop.py` into `src/data/`, so the two versions use identical tables:

```
<desktop>/.venv/Scripts/python tools/export_from_desktop.py <desktop repo path>
```

## Develop

```
npm install
npm run dev        # local server with hot reload
npm run build      # type check and build into dist/
npm test           # engine and AI tests (vitest)
```

## Deploy

The site is the AWS Amplify Gen 3 app `puyosim` (region us-east-2), connected to this repository: every push to
`main` builds (`npm install`, `npm run build`) and deploys `dist/` to production. Settings are in `amplify.jsonc`.

```
aws amplifygen3 app get --app puyosim --region us-east-2
```
