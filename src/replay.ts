/** Replays: every placement with the state the player saw when making it (port of chainbot/replay.py). The
 * format is the desktop app's, so .json.gz replays move freely between the two. */
import { boardToString } from "./puyo/core";
import { tboardToHex } from "./tetris/core";
import type { Match, AnyPlayer } from "./puyo/engine";
import type { PuyoObs, TObs, TMove, AnyDecision } from "./types";
import { tmoveToList } from "./types";
import { summary } from "./ai/base";
import { playerRows } from "./gamestats";
import { records } from "./util/storage";

export function moveRecord(player: number, obs: PuyoObs, x: number, rot: number, decision: AnyDecision | null): any {
  const r: any = {
    p: player, f: obs.frame, x, r: rot, b: boardToString(obs.board), o: boardToString(obs.opp_board),
    q: obs.pairs.slice(0, 3).map(([a, c]) => [a, c]), pd: obs.pending, rd: obs.pending_ready, op: obs.opp_pending,
    sc: obs.score, os: obs.opp_score, ac: +obs.all_clear, oa: +obs.opp_all_clear, et: obs.opp_eta, in: obs.incoming_final,
    tp: obs.target_points, mn: obs.move_no,
  };
  if (obs.opp_tboard) r.ot = tboardToHex(obs.opp_tboard);
  if (decision) {
    r.i = decision.intent;
    r.n = summary(decision) + (decision.note ? " - " + decision.note : "");
  }
  return r;
}

export function tmoveRecord(player: number, obs: TObs, mv: TMove, decision: AnyDecision | null): any {
  const r: any = {
    p: player, k: "t", f: obs.frame, m: tmoveToList(mv), b: tboardToHex(obs.board), pc: obs.piece, q: [...obs.queue],
    h: obs.hold, ch: +obs.can_hold, bb: obs.b2b, cb: obs.combo, pd: obs.pending, in: obs.incoming, g: obs.gauge,
    sc: obs.score, mn: obs.move_no, ok: obs.opp_kind || "", op: obs.opp_pending, oh: obs.opp_height,
    if: obs.incoming_final, bl: obs.bag_left ? [...obs.bag_left] : null,
  };
  if (obs.opp_kind === "tetris" && obs.opp_board) r.ob = tboardToHex(obs.opp_board as Uint16Array);
  else if (obs.opp_kind === "puyo" && obs.opp_board) r.ob = boardToString(obs.opp_board as Int8Array);
  if (decision) {
    r.i = decision.intent;
    r.n = summary(decision) + (decision.note ? " - " + decision.note : "");
  }
  return r;
}

function stamp(d: Date, sep = true): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return sep
    ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    : `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export class Recorder {
  data: any;
  constructor(m: Match, playersInfo: any[], mode = "versus") {
    this.data = {
      v: 1, app: "ChainBot", time: stamp(new Date()), mode, rules: { ...m.rules }, trules: { ...m.trules },
      kinds: [...m.kinds], seed: m.seed, players: playersInfo, winner: null, frames: 0, scores: [], max_chain: [], moves: [],
    };
  }
  add(player: number, obs: PuyoObs, x: number, rot: number, d: AnyDecision | null) {
    this.data.moves.push(moveRecord(player, obs, x, rot, d));
  }
  addTetris(player: number, obs: TObs, mv: TMove, d: AnyDecision | null) {
    this.data.moves.push(tmoveRecord(player, obs, mv, d));
  }
  truncate(frame: number) {
    this.data.moves = this.data.moves.filter((m: any) => m.f <= frame);
  }
  finish(m: Match) {
    const d = this.data;
    d.winner = m.winner;
    d.frames = m.frame;
    d.scores = m.players.map((p) => p.score);
    d.max_chain = m.players.map((p) => p.max_chain);
    d.chains = m.players.map((p) => [...p.chains]);
    d.stats = m.players.map((p: AnyPlayer) => playerRows(p, m.frame));
    return d;
  }
  async save(name?: string): Promise<string | null> {
    if (!this.data.moves.length) return null;
    const key = name || stamp(new Date(), false) + `-${String(this.data.seed % 10000).padStart(4, "0")}`;
    await records.put(key, this.data);
    return key;
  }
}

/** gzip-compressed JSON, the desktop app's replay file format. */
export async function gzipJson(data: any): Promise<Blob> {
  const s = new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream("gzip"));
  return await new Response(s).blob();
}

export async function readReplayFile(f: File): Promise<any> {
  const buf = new Uint8Array(await f.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const s = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
    return JSON.parse(await new Response(s).text());
  }
  return JSON.parse(new TextDecoder().decode(buf));
}
