/** Shared UI helpers for Puyo Lab and Tetris Lab: high-score leaderboards, challenge run summary modal,
 * and Lab switcher persistence. */
import { storage } from "../util/storage";
import {
  LabGame, MetricKind, RecordResult, ScoreBucket, clearBucket, formatMetric, formatTimeMs, getBucket, listModeBuckets,
} from "./highscores";

export const LAST_LAB_KEY = "lab:last-game";

export function rememberLab(game: LabGame) {
  storage.set(LAST_LAB_KEY, game);
}

export function labUrl(game: LabGame): string {
  return game === "tetris" ? "./tlab.html" : "./sim.html";
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

/** Render a single modifier-scoped leaderboard table into `container`. */
export function renderBucketTable(container: HTMLElement, bucket: ScoreBucket, highlightDate?: number, onCleared?: () => void) {
  const card = el("div", "hs-card");
  const head = el("div", "hs-head");
  const title = el("div", "hs-title");
  title.append(el("b", "", bucket.modeName), el("small", "", bucket.modLabel));
  head.append(title);
  if (onCleared) {
    const clr = el("button", "danger hs-clear", "Clear");
    clr.addEventListener("click", () => {
      if (!confirm(`Clear high scores for ${bucket.modeName} (${bucket.modLabel})?`)) return;
      clearBucket(bucket.key);
      onCleared();
    });
    head.append(clr);
  }
  card.append(head);

  const tbl = el("table", "hs-table");
  tbl.innerHTML = `<tr><th>#</th><th>Result</th><th>Details</th><th>Date</th></tr>`;
  bucket.entries.forEach((entry, i) => {
    const tr = el("tr", highlightDate !== undefined && entry.date === highlightDate ? "hs-new" : "");
    const sec = entry.secondary !== undefined && entry.secondaryLabel ? ` (${entry.secondary.toLocaleString("en-US")} ${entry.secondaryLabel})` : "";
    const dt = new Date(entry.date).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    tr.innerHTML = `<td>${i + 1}</td><td><b>${formatMetric(entry.value, bucket.metric)}</b><small>${sec}</small></td>` +
      `<td><small>${entry.summary}</small></td><td><small>${dt}</small></td>`;
    tbl.append(tr);
  });
  card.append(tbl);
  container.append(card);
}

/** Render a High Scores section for a Lab menu: current exact modifier bucket first, then other saved configs. */
export function buildHighScoresSection(
  sec: HTMLElement,
  game: LabGame,
  currentModeId: string,
  currentKey: string | null,
  currentLabel: string | null,
) {
  const wrap = el("div", "hs-wrap");
  sec.append(wrap);

  const render = () => {
    wrap.innerHTML = "";
    if (currentKey && currentModeId !== "free") {
      const cur = getBucket(currentKey);
      if (cur && cur.entries.length) {
        renderBucketTable(wrap, cur, undefined, render);
      } else {
        wrap.append(el("div", "sh-note", `No high scores yet for these exact settings (${currentLabel || ""}).`));
      }
    }
    const others = listModeBuckets(game).filter((b) => b.key !== currentKey);
    if (others.length) {
      const details = document.createElement("details");
      details.className = "hs-others";
      if (!currentKey || currentModeId === "free") details.open = true;
      const sum = el("summary", "", currentKey && currentModeId !== "free"
        ? `Other saved challenge records (${others.length})`
        : `Saved high score boards (${others.length})`);
      details.append(sum);
      for (const b of others) renderBucketTable(details, b, undefined, render);
      wrap.append(details);
    } else if (!currentKey || currentModeId === "free") {
      wrap.append(el("div", "sh-note", "Play any challenge mode to start recording high scores! Scores are kept strictly per modifier configuration."));
    }
  };
  render();
}

export interface RunSummaryOpts {
  title: string;
  subtitle: string;
  won: boolean;
  reason: string;
  metric: MetricKind;
  value: number;
  elapsedMs: number;
  stats: [string, string][];
  modLabel: string;
  record: RecordResult | null;
  onRetry: () => void;
  onFreePlay: () => void;
  onClose: () => void;
}

/** Celebratory run summary sheet shown when a challenge completes or ends. */
export function showRunSummary(o: RunSummaryOpts) {
  const back = el("div", "sheet-back");
  const sheet = el("div", "sheet summary-sheet scroll");
  back.append(sheet);
  // the new-game keys play the challenge again
  const onKey = (e: KeyboardEvent) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !["f2", "r"].includes(e.key.toLowerCase())) return;
    e.preventDefault();
    remove();
    o.onRetry();
  };
  const remove = () => {
    window.removeEventListener("keydown", onKey);
    back.remove();
  };
  const close = () => {
    remove();
    o.onClose();
  };
  back.addEventListener("pointerdown", (e) => {
    if (e.target === back) close();
  });

  const head = el("div", "sh-head");
  const ttl = el("div", "sh-title", o.title);
  const doneBtn = el("button", "", "Close");
  doneBtn.addEventListener("click", close);
  head.append(ttl, doneBtn);
  sheet.append(head);

  const hero = el("div", `sum-hero ${o.won ? "won" : "ended"}`);
  const badge = o.record?.isNewBest
    ? `<div class="sum-badge new">★ NEW HIGH SCORE!</div>`
    : o.record && o.record.rank > 0
      ? `<div class="sum-badge">Ranked #${o.record.rank}</div>`
      : "";
  hero.innerHTML =
    badge +
    `<div class="sum-reason">${o.reason}</div>` +
    `<div class="sum-big">${formatMetric(o.value, o.metric)}</div>` +
    `<div class="sum-sub">${o.subtitle} · Time ${formatTimeMs(o.elapsedMs)}</div>` +
    `<div class="sum-mods">${o.modLabel}</div>`;
  sheet.append(hero);

  const grid = el("div", "sum-stats");
  for (const [k, v] of o.stats) {
    const cell = el("div", "sum-stat");
    cell.innerHTML = `<span>${k}</span><b>${v}</b>`;
    grid.append(cell);
  }
  sheet.append(grid);

  if (o.record) {
    const lb = el("div", "sum-lb");
    const lastEntry = o.record.bucket.entries[o.record.rank - 1];
    renderBucketTable(lb, o.record.bucket, lastEntry?.date);
    sheet.append(lb);
  }

  const acts = el("div", "sh-buttons");
  const retry = el("button", "primary", "Play Again");
  retry.addEventListener("click", () => {
    remove();
    o.onRetry();
  });
  const free = el("button", "", "Back to Free Play");
  free.addEventListener("click", () => {
    remove();
    o.onFreePlay();
  });
  acts.append(retry, free);
  sheet.append(acts);
  document.body.append(back);
  window.addEventListener("keydown", onKey);
}
