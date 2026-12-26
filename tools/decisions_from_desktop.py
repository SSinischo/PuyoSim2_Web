"""What the desktop app's search AIs decide, for tests/parity.test.ts: the web version's have to decide the same.

    <desktop venv python> tools/decisions_from_desktop.py [path of the PuyoSim2 repo]

Run it after export_from_desktop.py when the desktop's AIs or rules have changed. It lets the AIs below decide on the
positions of tests/data/positions.json, plays a few openings with an AI that remembers what it is building, and whole games,
all with the web version's random numbers (src/util/rng.ts), and writes tests/data/decisions.json."""
import json
import math
import sys
from dataclasses import replace
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, sys.argv[1] if len(sys.argv) > 1 else str(HERE.parent / "PuyoBot2"))

import numpy as np  # noqa: E402

M32 = 0xFFFFFFFF


def imul(a, b):
    return (a * b) & M32


def rotl(x, k):
    return ((x << k) | (x >> (32 - k))) & M32


class WebRng:
    """src/util/rng.ts with the methods of numpy's generators."""

    def __init__(self, seed=0):
        x = (seed & M32) ^ imul(seed >> 32, 0x9E3779B9)
        self.s = []
        for i in range(4):
            x = (x + 0x9E3779B9) & M32
            z = imul(x ^ (x >> 16), 0x85EBCA6B)
            z = imul(z ^ (z >> 13), 0xC2B2AE35)
            self.s.append((z ^ (z >> 16) ^ (seed >> 32 if i == 1 else 0)) & M32)
        self.spare = None

    def next(self):
        s = self.s
        r = imul(rotl(imul(s[1], 5), 7), 9)
        t = (s[1] << 9) & M32
        s[2] ^= s[0]
        s[3] ^= s[1]
        s[1] ^= s[2]
        s[0] ^= s[3]
        s[2] ^= t
        s[3] = rotl(s[3], 11)
        return r

    def random(self):
        a = self.next() >> 5
        return (a * 67108864 + (self.next() >> 6)) / 9007199254740992.0

    def integers(self, a, b=None, size=None):
        lo, hi = (0, a) if b is None else (a, b)
        if size is not None:
            return np.array([self.integers(lo, hi) for _ in range(int(np.prod(size)))]).reshape(size)
        return lo + math.floor(self.random() * (hi - lo))

    def normal(self, mu, sigma, size):
        return np.array([mu + sigma * self._normal() for _ in range(size)])

    def _normal(self):
        if self.spare is not None:
            v, self.spare = self.spare, None
            return v
        q = 0.0
        while q >= 1 or q == 0:
            u, v = self.random() * 2 - 1, self.random() * 2 - 1
            q = u * u + v * v
        m = math.sqrt(-2 * math.log(q) / q)
        self.spare = v * m
        return u * m

    def shuffle(self, a):
        for i in range(len(a) - 1, 0, -1):
            j = self.integers(i + 1)
            a[i], a[j] = a[j], a[i]

    def permutation(self, n):
        a = list(range(n))
        self.shuffle(a)
        return np.array(a)


np.random.default_rng = lambda seed=None: WebRng(seed or 0)

from chainbot.ai import personality, search  # noqa: E402
from chainbot.engine import Match, Obs  # noqa: E402
from chainbot.tetris import search as tsearch, tpersonality  # noqa: E402
from chainbot.tetris.engine import TObs  # noqa: E402
from chainbot.tetris.rules import TetrisRules  # noqa: E402

search.THREADS = tsearch.THREADS = 1
AIS = {"puyo": ["2.2", "hard", "6.5", "aggressive:8.8", "strong", "cheater", "builtin-crusher"],
       "tetris": ["2.5", "hard", "6.5", "tetris:8.8", "strong", "cheater", "tbuiltin-spin"]}
OPENINGS = {"pc": 5, "openers": 8, "fourwide": 3}        # Tetris AI: seed of the game
GAMES = [("puyo", "tetris"), ("puyo", "puyo"), ("tetris", "tetris")]


def observation(d):
    tetris = d["kind"] == "tetris"
    o = TObs() if tetris else Obs()
    for k, v in d.items():
        setattr(o, k, v)
    o.board = np.array(d["board"], np.uint16) if tetris else np.array(d["board"], np.int8).reshape(6, 13)
    if d["opp_board"] is not None:
        rows = tetris and d["opp_kind"] == "tetris"
        o.opp_board = np.array(d["opp_board"], np.uint16) if rows else np.array(d["opp_board"], np.int8).reshape(6, 13)
    if tetris:
        o.rules = TetrisRules(**d["rules"])
    return o


def plain(v):
    if isinstance(v, np.ndarray):
        return v.reshape(-1).tolist()
    return v.item() if hasattr(v, "item") else vars(v)


def make(game, name, seed):
    own = personality.find(name) or tpersonality.find(name)
    ai = own.agent(seed) if own else (search.SearchAI if game == "puyo" else tsearch.TetrisSearchAI)(name, seed)
    if game == "tetris":
        ai.preset = replace(ai.preset, noise=0.0)        # (the noise inside its beam comes from another generator)
    return ai


def decide(ai, o):
    s = ai.start(o)
    more = True
    while more:
        more = s.step()
        d = s.best()
    move = lambda m: m if isinstance(m, int) else [int(m.hold), int(m.x), int(m.y), int(m.rot), int(m.spin)]
    return [move(d.move), d.intent, float(d.value), d.note, [move(m) for m in d.plan], [round(float(c[1]), 6) for c in d.candidates]]


def opening(name, seed, pieces=14):
    """[observation, decision] of an AI's first pieces."""
    m, ai, out = Match(seed=seed, kinds=("tetris",)), make("tetris", name, seed), []
    keys = json.loads((HERE / "tests/data/positions.json").read_text())["tetris"][0]
    while len(out) < pieces and m.advance() is not None:
        o = m.observe(0)
        obs = {k: getattr(o, k, keys[k]) for k in keys}
        obs["rules"] = {k: getattr(o.rules, k) for k in keys["rules"]}
        d = decide(ai, o)
        out.append([obs, d])
        m.apply_move(0, tsearch.TMove(bool(d[0][0]), *d[0][1:]))
    return out


def check(board):
    """A number that changes with any cell of a field."""
    h = 7
    for v in np.asarray(board).reshape(-1).tolist():
        h = (h * 31 + v) % 1000003
    return h


def state(m, i, o):
    """What a player sees that the rules decide: time, fields, garbage, scores."""
    return [i, m.frame, check(o.board), check(o.opp_board), o.pending, getattr(o, "incoming_final", 0) or getattr(o, "incoming", 0),
            o.opp_pending, o.score, o.opp_score]


def game(kinds, level, seed):
    """A whole game between two AIs: [state, move, value] of every move, and the winner."""
    m = Match(seed=seed, kinds=kinds)
    ais, moves = [make(k, level, seed * 2 + i) for i, k in enumerate(kinds)], []
    while (i := m.advance()) is not None:
        o = m.observe(i)
        mv, _, value, *_ = decide(ais[i], o)
        moves.append([state(m, i, o), mv, value])
        if kinds[i] == "tetris":
            m.apply_tmove(i, tsearch.TMove(bool(mv[0]), *mv[1:]), ais[i].preset.delay)
        else:
            m.apply_move(i, int(search.MOVE_X[mv]), int(search.MOVE_ROT[mv]))
    return dict(kinds=list(kinds), level=level, seed=seed, moves=moves, winner=m.winner)


if __name__ == "__main__":
    positions = json.loads((HERE / "tests/data/positions.json").read_text())
    out = {"openings": {n: {"seed": s, "moves": opening(n, s)} for n, s in OPENINGS.items()},
           "games": [game(kinds, "hard", 3) for kinds in GAMES]}
    for game, names in AIS.items():
        out[game] = {n: [decide(make(game, n, 1000 + i), observation(d)) for i, d in enumerate(positions[game])] for n in names}
    path = HERE / "tests/data/decisions.json"
    path.write_text(json.dumps(out, default=plain, separators=(",", ":")), newline="\n")
    print(f"{path}: {path.stat().st_size // 1024} KB")
