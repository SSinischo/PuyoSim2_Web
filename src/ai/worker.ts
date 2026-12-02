/// <reference lib="webworker" />
/** A thinking worker: holds one agent and runs its sessions step by step, posting every improved decision
 * (the desktop app's ThinkJob threads). */
import { buildAgent, AgentConfig } from "./agents";
import type { Agent } from "./base";
import { fallbackDecision } from "./base";
import { legalList } from "../puyo/core";
import { tLegalMoves } from "../tetris/engine";
import { fallbackTDecision } from "../tetris/search";
import type { Obs, AnyDecision } from "../types";
import { tmoveKey } from "../types";

let agent: Agent | null = null;
let running = 0; // id of the job being worked on (0 = none)
const cancelled = new Set<number>();

const ch = new MessageChannel();
let wake: (() => void) | null = null;
ch.port1.onmessage = () => {
  const w = wake;
  wake = null;
  w?.();
};
/** Yield to the message loop (so cancel messages arrive) without the 4 ms setTimeout clamp. */
const yieldNow = () => new Promise<void>((r) => {
  wake = r;
  ch.port2.postMessage(0);
});

function legalSet(obs: Obs): Set<string | number> | null {
  if (obs.kind === "tetris") return new Set(tLegalMoves(obs).map(tmoveKey));
  return new Set(legalList(obs.board, obs.pairs[0]));
}

const decKey = (d: AnyDecision) => (d.kind === "tetris" ? tmoveKey(d.move) : d.move);

async function think(job: number, obs: Obs, budgetMs: number, deep: boolean) {
  running = job;
  const started = performance.now();
  let decision: AnyDecision | null = null;
  let error: string | null = null;
  try {
    if (!agent) throw new Error("no agent");
    const legal = legalSet(obs);
    const session = agent.start(obs, deep);
    const tEnd = started + budgetMs;
    for (;;) {
      if (cancelled.has(job)) break;
      const more = session.step();
      const d = session.best();
      if (d && (!legal || !legal.size || legal.has(decKey(d)))) {
        decision = d;
        (self as any).postMessage({ t: "dec", job, d, done: false, elapsed: performance.now() - started });
      }
      if (!more || performance.now() >= tEnd) break;
      await yieldNow();
    }
    if (decision === null && !cancelled.has(job)) throw new Error("search produced no legal move");
  } catch (e: any) {
    error = String(e?.message || e);
    decision = obs.kind === "tetris" ? fallbackTDecision(obs, `fallback after error: ${error}`)
      : fallbackDecision(obs, `fallback after error: ${error}`);
  }
  cancelled.delete(job);
  if (running === job) running = 0;
  (self as any).postMessage({ t: "dec", job, d: decision, done: true, error, elapsed: performance.now() - started });
}

self.onmessage = (ev: MessageEvent) => {
  const m = ev.data;
  if (m.t === "init") {
    agent = buildAgent(m.cfg as AgentConfig, m.seed);
    if (m.opener !== undefined && agent.set_opener) agent.set_opener(m.opener);
  } else if (m.t === "opener") {
    if (agent && agent.set_opener) agent.set_opener(m.choice);
  } else if (m.t === "think") {
    void think(m.job, m.obs, m.budget, !!m.deep);
  } else if (m.t === "cancel") {
    if (m.job === running) cancelled.add(m.job);
  }
};
