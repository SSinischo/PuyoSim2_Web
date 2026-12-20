/** Modifier-scoped high score persistence for Puyo Lab and Tetris Lab.
 * Every challenge configuration (time limit, target count, board size, colours, hold, gravity, etc.)
 * produces a canonical key so scores from different modifications never mix. */
import { storage } from "../util/storage";

export type LabGame = "puyo" | "tetris";
export type MetricKind = "score" | "time_ms" | "chain" | "lines" | "rung" | "attack" | "combo" | "garbage";

export interface ScoreEntry {
  value: number;
  secondary?: number;
  secondaryLabel?: string;
  elapsedMs: number;
  pieces: number;
  date: number;
  summary: string;
}

export interface ScoreBucket {
  key: string;
  game: LabGame;
  modeId: string;
  modeName: string;
  mods: Record<string, string | number | boolean>;
  modLabel: string;
  metric: MetricKind;
  lowerIsBetter: boolean;
  entries: ScoreEntry[];
}

export interface RecordResult {
  isNewBest: boolean;
  rank: number; // 1-based rank in leaderboard, or -1 if outside top MAX_ENTRIES
  previousBest: number | null;
  bucket: ScoreBucket;
}

const STORE_KEY = "lab:highscores:v1";
const MAX_ENTRIES = 10;

type StoreMap = Record<string, ScoreBucket>;

/** Deterministic canonical key for a game + mode + sorted modifier map. */
export function canonicalKey(game: LabGame, modeId: string, mods: Record<string, string | number | boolean>): string {
  const parts = Object.keys(mods)
    .sort()
    .map((k) => `${k}=${JSON.stringify(mods[k])}`);
  return `${game}:${modeId}|${parts.join("&")}`;
}

function loadStore(): StoreMap {
  const raw = storage.get<StoreMap>(STORE_KEY, {});
  return raw && typeof raw === "object" ? raw : {};
}

function saveStore(map: StoreMap) {
  storage.set(STORE_KEY, map);
}

/** Compare two score entries; returns negative if `a` ranks ahead of `b`. */
export function compareEntries(a: ScoreEntry, b: ScoreEntry, lowerIsBetter: boolean): number {
  if (a.value !== b.value) return lowerIsBetter ? a.value - b.value : b.value - a.value;
  const sa = a.secondary ?? 0;
  const sb = b.secondary ?? 0;
  if (sa !== sb) return lowerIsBetter ? sa - sb : sb - sa;
  return a.date - b.date;
}

export function getBucket(key: string): ScoreBucket | null {
  const map = loadStore();
  return map[key] || null;
}

export function getBestEntry(key: string): ScoreEntry | null {
  const b = getBucket(key);
  return b && b.entries.length ? b.entries[0] : null;
}

export function listModeBuckets(game: LabGame, modeId?: string): ScoreBucket[] {
  const map = loadStore();
  return Object.values(map)
    .filter((b) => b.game === game && (!modeId || b.modeId === modeId) && b.entries.length > 0)
    .sort((a, b) => {
      const da = a.entries[0]?.date ?? 0;
      const db = b.entries[0]?.date ?? 0;
      return db - da;
    });
}

export function recordScore(params: {
  game: LabGame;
  modeId: string;
  modeName: string;
  mods: Record<string, string | number | boolean>;
  modLabel: string;
  metric: MetricKind;
  lowerIsBetter: boolean;
  entry: ScoreEntry;
}): RecordResult {
  const key = canonicalKey(params.game, params.modeId, params.mods);
  const map = loadStore();
  const existing = map[key];
  const previousBest = existing && existing.entries.length ? existing.entries[0].value : null;
  const bucket: ScoreBucket = existing
    ? { ...existing, modeName: params.modeName, modLabel: params.modLabel, entries: [...existing.entries] }
    : {
        key,
        game: params.game,
        modeId: params.modeId,
        modeName: params.modeName,
        mods: { ...params.mods },
        modLabel: params.modLabel,
        metric: params.metric,
        lowerIsBetter: params.lowerIsBetter,
        entries: [],
      };
  bucket.entries.push(params.entry);
  bucket.entries.sort((a, b) => compareEntries(a, b, bucket.lowerIsBetter));
  const idx = bucket.entries.indexOf(params.entry);
  if (bucket.entries.length > MAX_ENTRIES) bucket.entries.length = MAX_ENTRIES;
  map[key] = bucket;
  saveStore(map);
  const rank = idx >= 0 && idx < MAX_ENTRIES ? idx + 1 : -1;
  const isNewBest =
    previousBest === null ||
    (bucket.lowerIsBetter ? params.entry.value < previousBest : params.entry.value > previousBest);
  return { isNewBest, rank, previousBest, bucket };
}

export function clearBucket(key: string) {
  const map = loadStore();
  if (key in map) {
    delete map[key];
    saveStore(map);
  }
}

export function formatTimeMs(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSec = Math.floor(clamped / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  const cs = Math.floor((clamped % 1000) / 10);
  return `${min}:${String(sec).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m === 0) return `${r}s`;
  if (r === 0) return `${m}m`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function formatMetric(value: number, metric: MetricKind): string {
  const n = Math.round(value);
  switch (metric) {
    case "time_ms":
      return formatTimeMs(value);
    case "score":
      return `${n.toLocaleString("en-US")} pts`;
    case "chain":
      return `${n}-chain`;
    case "lines":
      return `${n} ${n === 1 ? "line" : "lines"}`;
    case "rung":
      return `Rung ${n}`;
    case "attack":
      return `${n} atk`;
    case "combo":
      return `${n} combo`;
    case "garbage":
      return `${n} cleared`;
  }
}
