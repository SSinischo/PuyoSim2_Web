"""Export the derived data tables of the desktop app (PuyoSim2 / ChainBot) for the web port.

The web app uses exactly the tables the desktop app builds at start-up, so the two cannot disagree:
  * the Tetris opener templates (chainbot/tetris/openers.py: NAMES, ABOUT, ALLOW, REQ, IDS)
  * the Tetris opening book stages (chainbot/tetris/openbook.py: STAGES with their slots, variants and
    continuations, NAMES, ABOUT, CLASSIC)

Usage (from the desktop repo's virtual environment):
    <desktop>/.venv/Scripts/python tools/export_from_desktop.py <path to the desktop repo>
Writes src/data/openers.json and src/data/openbook.json.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def hx(m: int) -> str:
    return format(int(m), "x")


def main():
    desktop = Path(sys.argv[1] if len(sys.argv) > 1 else "../PuyoBot2").resolve()
    sys.path.insert(0, str(desktop))
    from chainbot.tetris import openers as topen
    from chainbot.tetris import openbook as ob

    out = Path(__file__).resolve().parent.parent / "src" / "data"
    out.mkdir(parents=True, exist_ok=True)

    op = dict(names=list(topen.NAMES), about=list(topen.ABOUT), sources=list(topen.SOURCES), oph=topen.OPH,
              allow=[[int(v) for v in row] for row in topen.ALLOW],
              req=[[int(v) for v in row] for row in topen.REQ],
              ids=[int(v) for v in topen.IDS])
    (out / "openers.json").write_text(json.dumps(op, separators=(",", ":")), encoding="utf-8")

    stages = []
    for st in ob.STAGES:
        stages.append(dict(
            opener=st.opener, label=st.label, fixed=hx(st.fixed),
            slots=[[int(p), hx(m)] for p, m in st.slots], first=bool(st.first), mirrored=bool(st.mirrored),
            spin={str(k): int(v) for k, v in st.spin.items()},
            variants=[[hx(c), hx(exp), [int(i) for i in req], {str(i): hx(m) for i, m in opt.items()}]
                      for c, exp, req, opt in st.variants],
            nxt=[int(k) for k in st.nxt]))
    book = dict(names=list(ob.NAMES), about=dict(ob.ABOUT), classic=list(ob.CLASSIC), stages=stages)
    (out / "openbook.json").write_text(json.dumps(book, separators=(",", ":")), encoding="utf-8")
    print(f"openers: {len(op['names'])} openers, {len(op['ids'])} templates; "
          f"book: {len(stages)} stages, {len(book['names'])} openers")


if __name__ == "__main__":
    main()
