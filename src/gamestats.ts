/** Game statistics of a player (Puyo or Tetris), for the play screen, the log and replays (gamestats.py). */
import type { AnyPlayer } from "./puyo/engine";

const rate = (n: number, frames: number) => n / Math.max(1e-9, frames / 60);
const fmt = (n: number, d = 0) => n.toFixed(d);

export function playerRows(p: AnyPlayer, frame: number): Record<string, string> {
  const mins = Math.max(1e-9, frame / 60) / 60;
  const rows: Record<string, string> = {};
  if (p.kind === "tetris") {
    const attack = p.chains.reduce((s, v) => s + v, 0);
    rows["Pieces"] = `${p.moves} · ${fmt(rate(p.moves, frame), 2)}/s`;
    rows["Lines"] = String(p.lines);
    rows["Attack"] = p.moves ? `${attack} · ${fmt(attack / mins)}/min · ${fmt(attack / Math.max(1, p.moves), 2)}/pc` : "0";
    rows["T-spins"] = `${p.tspins}` + (p.tsts ? ` · ${p.tsts} triple${p.tsts !== 1 ? "s" : ""}` : "");
    rows["Tetrises"] = String(p.tetrises);
    rows["Back-to-back"] = `${p.b2b_clears}` + (p.b2b ? " · on" : "");
    rows["Best combo"] = String(p.max_chain);
    rows["Perfect clears"] = String(p.pcs);
    const opp = p.m.opponent(p);
    const unit = opp !== null && opp.kind === "puyo" ? "nuisance" : "lines";
    rows["Sent"] = `${p.sent} ${unit}`;
    rows["Received"] = `${p.received} lines`;
  } else {
    const fired = p.chains.filter((c) => c >= 2);
    rows["Pairs"] = `${p.moves} · ${fmt(rate(p.moves, frame), 2)}/s`;
    rows["Chains (2+)"] = String(fired.length);
    rows["Best chain"] = String(p.max_chain);
    rows["Average chain"] = fired.length ? fmt(fired.reduce((s, v) => s + v, 0) / fired.length, 1) : "-";
    rows["All clears"] = String(p.all_clears);
    rows["Sent"] = `${p.sent} nuisance`;
    rows["Received"] = `${p.received} nuisance`;
    rows["Score"] = p.score.toLocaleString("en-US");
  }
  return rows;
}
