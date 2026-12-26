"""Export what the web version shares with the desktop app (PuyoSim2 / ChainBot), so the two cannot disagree:

  * src/data/openers.json: the Tetris opener templates (chainbot/tetris/openers.py)
  * src/data/openbook.json: the Tetris opening book (chainbot/tetris/openbook.py)
  * src/data/levels.json: the search AIs' weights, presets, difficulty scale and decision constants
    (chainbot/ai/search.py, chainbot/tetris/search.py)
  * src/data/personalities.json: the settings, built-in personalities and help text of the personality editor
    (chainbot/ai/personality.py, chainbot/tetris/tpersonality.py)

Usage (with the desktop repo's virtual environment):
    <desktop>/.venv/Scripts/python tools/export_from_desktop.py <path to the desktop repo>
"""
from __future__ import annotations

import json
import re
import sys
from dataclasses import asdict, fields
from pathlib import Path


def hx(m: int) -> str:
    return format(int(m), "x")


def openers(topen):
    return dict(names=list(topen.NAMES), about=list(topen.ABOUT), sources=list(topen.SOURCES), oph=topen.OPH,
                allow=[[int(v) for v in row] for row in topen.ALLOW],
                req=[[int(v) for v in row] for row in topen.REQ],
                ids=[int(v) for v in topen.IDS])


def book(ob):
    stages = []
    for st in ob.STAGES:
        stages.append(dict(
            opener=st.opener, label=st.label, fixed=hx(st.fixed),
            slots=[[int(p), hx(m)] for p, m in st.slots], first=bool(st.first), mirrored=bool(st.mirrored),
            spin={str(k): int(v) for k, v in st.spin.items()},
            variants=[[hx(c), hx(exp), [int(i) for i in req], {str(i): hx(m) for i, m in opt.items()}]
                      for c, exp, req, opt in st.variants],
            nxt=[int(k) for k in st.nxt]))
    return dict(names=list(ob.NAMES), about=dict(ob.ABOUT), classic=list(ob.CLASSIC), stages=stages)


def presets(module, cls, skip=()):
    """The presets as what differs from the class's defaults, the names of the whole-number settings, and the scale."""
    base = asdict(cls())
    out = []
    for p in module.PRESETS.values():
        d = {k: v for k, v in asdict(p).items() if k not in skip and (v != base[k] or k in ("key", "label"))}
        if d["about"].startswith("Desktop only: "):
            d["about"] = d["about"][14].upper() + d["about"][15:]
        out.append(d)
    ints = [f.name for f in fields(cls) if type(base[f.name]) is int]
    assert all(type(getattr(p, k)) is int for p in module.PRESETS.values() for k in ints)
    s = module.SCALE
    return dict(defaults={k: v for k, v in base.items() if k not in skip}, ints=ints, presets=out,
                order=list(module.PRESET_ORDER),
                scale=dict(ladder=list(s.ladder), knots=[list(k) for k in s.knots], styles=list(s.styles)))


def levels(ps, sc, ts):
    rules = ("KILL_GROWN KILL_AHEAD FIRE_AHEAD FULL_GROWN WAIT_GAIN READY RESPONSE_DEPTH FIRST_STRIKE_MARGIN CROWD_SLACK "
             "TETRIS_PIECE_FRAMES TETRIS_ATTACK_PER_PIECE TETRIS_ANSWER_PER_PIECE NUISANCE_PER_LINE STORED_FALLS "
             "TETRIS_GROWN TETRIS_SPARE").split()
    puyo = presets(ps, ps.Preset, skip=("nn_bot", "nn_weight"))
    puyo |= dict(rules={k: getattr(ps, k) for k in rules}, weights=[float(v) for v in sc.default_weights()],
                 tuned=dict(sc.TUNED), vs_puyo=dict(ps.VS_PUYO_TUNED), vs_tetris=dict(ps.VS_TETRIS_WEIGHTS),
                 vs_tetris_tuned=dict(ps.VS_TETRIS_TUNED), vs_tetris_preset=dict(ps.VS_TETRIS_PRESET))
    tetris = presets(ts, ts.TPreset)
    tetris |= dict(names=list(ts.WEIGHT_NAMES), weights=dict(ts.DEFAULT_WEIGHTS), tuned=dict(ts.TUNED),
                   vs_puyo=dict(ts.VS_PUYO), styles={k: dict(v) for k, v in ts.STYLES.items()})
    return dict(puyo=puyo, tetris=tetris)


def personalities(module, skip=()):
    def values(p):
        return {k: v for k, v in p.values.items() if k not in skip}
    return dict(spec=module.SPEC, watch=module.WATCH_SPEC, columns=[list(c) for c in module.COLUMNS],
                params=[asdict(p) for p in module.PARAMS if p.key not in skip],
                builtins=[dict(id=p.id, name=p.name, base=p.base, about=p.about, values=values(p))
                          for p in module.BUILTINS],
                tactics=re.sub(r"\s+", " ", module.TACTICS).strip())


def main():
    desktop = Path(sys.argv[1] if len(sys.argv) > 1 else "../PuyoBot2").resolve()
    sys.path.insert(0, str(desktop))
    from chainbot.ai import personality, search as ps, search_core as sc
    from chainbot.tetris import openbook, openers as topen, search as ts, tpersonality

    out = Path(__file__).resolve().parent.parent / "src" / "data"
    out.mkdir(parents=True, exist_ok=True)

    def write(name, data, **style):
        (out / name).write_text(json.dumps(data, **style), encoding="utf-8", newline="\n")

    small, readable = dict(separators=(",", ":")), dict(ensure_ascii=False, indent=1)
    op, bk = openers(topen), book(openbook)
    write("openers.json", op, **small)
    write("openbook.json", bk, **small)
    write("levels.json", levels(ps, sc, ts), **readable)
    write("personalities.json", dict(puyo=personalities(personality, skip=("nn_bot", "nn_weight")),
                                     tetris=personalities(tpersonality)), **readable)
    print(f"openers: {len(op['names'])} openers, {len(op['ids'])} templates; "
          f"book: {len(bk['stages'])} stages, {len(bk['names'])} openers")


if __name__ == "__main__":
    main()
