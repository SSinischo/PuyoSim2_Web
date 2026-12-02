/** Known chain forms: the shapes the evaluation rewards and the analysis display names (port of
 * chainbot/ai/forms.py). A template is drawn top row first; letters are colours ('.' = anything). */
import { W, H, VIS, GARBAGE, Board } from "../puyo/rules";

// name, rows (top first), anchor, weight per matched cell, counts as "present" when complete
export const FORMS: [string, string[], string, number, boolean][] = [
  ["GTR", ["A..", "AAB", "BBC"], "corner", 1.6, true],
  ["GTR", ["..A", "A.B", "AAB", "BBC"], "corner", 1.6, false],
  ["stairs", ["AB", "AB", "AB", "BC"], "any", 1.0, true],
  ["stairs", ["AB.", "AB.", "ABC", "BCC"], "any", 1.0, false],
  ["stairs", ["ABC.", "ABC.", "ABCD", "BCDD"], "any", 1.0, false],
  ["sandwich", ["A.", "BB", "BA", "AA"], "any", 1.0, true],
];
export const MAX_CELLS = 24;

/** Openers: base boards of named forms, as Puyo Nexus shows them in its chain simulator. */
export const OPENERS: [string, string, string][] = [
  ["New GTR", "4000666400444000", "GTR with a bulkier, larger trigger point"],
  ["Sullen GTR", "446000455600566000", "the GTR usually put on Flat Stacking"],
  ["Misuken GTR", "455000445000557000", "a GTR with two trigger points"],
  ["Raised GTR", "540000554700447700466600", "a GTR one floor up"],
  ["Yayoi", "460000445407666555444777", "a flat base on pillars, three colours across the bottom"],
  ["Meri", "6000005070444667555677", "half Yayoi, half L-shaped base"],
  ["Fron", "005000044000554500", "a reversible transition, LLR in reverse"],
  ["LLR", "456700445607665577", "a transition built from L, L and reversed-L shapes"],
  ["L-shaped base", "56700445677455667", "the L-shaped base (DAA)"],
  ["Kamaitachi", "445500466500", "a base that doubles as a Hellfire"],
  ["Kanto", "40000550000454000447000", "a reversible transition with a Hellfire"],
  ["DT base", "770000470000455000450000", "a double-trigger base made of L-shapes"],
  ["Flat stacking", "6744000677066744", "a flat base in the bottom three rows"],
  ["Submarine", "500060600060664046555446", "the blue group dives under the chain"],
];
export const OPENER_NAMES = OPENERS.map((o) => o[0]);

/** Template rows (top first) of a chain-simulator board. */
export function chainsimRows(digits: string, width = W): string[] {
  const n = Math.ceil(digits.length / width);
  const s = digits.padStart(n * width, "0");
  const rows: string[] = [];
  for (let i = 0; i < n; i++) rows.push(s.slice(i * width, (i + 1) * width));
  const names = new Map<string, string>();
  for (const r of [...rows].reverse()) {
    for (const ch of r) if (ch !== "0" && !names.has(ch)) names.set(ch, String.fromCharCode(65 + names.size));
  }
  let out = rows.map((r) => [...r].map((ch) => names.get(ch) ?? ".").join(""));
  out = out.filter((r) => r.replace(/\./g, "").length > 0);
  const right = Math.max(...out.map((r) => r.replace(/\.+$/, "").length));
  return out.map((r) => r.slice(0, right));
}

export function templateCells(rows: string[], x0 = 0, mirror = false): [number, number, number][] {
  const width = Math.max(...rows.map((r) => r.length));
  const out: [number, number, number][] = [];
  rows.forEach((row, i) => {
    const y = rows.length - 1 - i;
    [...row].forEach((ch, j) => {
      if (ch === ".") return;
      const x = x0 + (mirror ? width - 1 - j : j);
      out.push([x, y, ch.charCodeAt(0) - 65]);
    });
  });
  return out;
}

function allForms(): [string, string[], string, number, boolean][] {
  return [...FORMS, ...OPENERS.map(([name, d]) => [name, chainsimRows(d), "corner", 1.0, true] as [string, string[], string, number, boolean])];
}

export const PLACEMENTS: [string, [number, number, number][], number, boolean][] = [];
for (const [name, rows, anchor, weight, naming] of allForms()) {
  const width = Math.max(...rows.map((r) => r.length));
  const offsets = anchor === "any" ? Array.from({ length: W - width + 1 }, (_, i) => i) : [0];
  for (const mirror of [false, true]) {
    for (let x0 of offsets) {
      if (anchor === "corner" && mirror) x0 = W - width;
      PLACEMENTS.push([name, templateCells(rows, x0, mirror), weight, naming]);
    }
  }
}

export const F_T = PLACEMENTS.length;
export const F_CELLS = new Int8Array(F_T * MAX_CELLS * 3); // [t][i][x,y,letter]
export const F_N = new Int32Array(F_T);
export const F_W = new Float64Array(F_T);
export const F_KIND = new Int32Array(F_T); // 0 = corner form (GTR), 1 = stairs / sandwich, 2 + k = opener k
export const N_KINDS = 2 + OPENERS.length;
PLACEMENTS.forEach(([name, cells, w], t) => {
  F_N[t] = cells.length;
  F_W[t] = w;
  const oi = OPENER_NAMES.indexOf(name);
  F_KIND[t] = oi >= 0 ? 2 + oi : name === "GTR" ? 0 : 1;
  cells.forEach((c, i) => {
    F_CELLS[(t * MAX_CELLS + i) * 3] = c[0];
    F_CELLS[(t * MAX_CELLS + i) * 3 + 1] = c[1];
    F_CELLS[(t * MAX_CELLS + i) * 3 + 2] = c[2];
  });
});

/** Number of template cells the board fills consistently, or -1 if any cell contradicts it. */
export function matchForm(board: Board, cells: [number, number, number][]): number {
  const colour = new Map<number, number>();
  let filled = 0;
  for (const [x, y, letter] of cells) {
    const c = board[x * H + y];
    if (c === 0) continue;
    if (c === GARBAGE) return -1;
    if (colour.has(letter)) {
      if (colour.get(letter) !== c) return -1;
    } else {
      for (const v of colour.values()) if (v === c) return -1;
      colour.set(letter, c);
    }
    filled++;
  }
  return filled;
}

/** Blobs that would fall next to their own colour if the run beneath them popped:
 * [x, y, kind, size] with kind "sandwich" or "stairs". */
export function latentLinks(board: Board): [number, number, string, number][] {
  const b = (x: number, y: number) => board[x * H + y];
  const out: [number, number, string, number][] = [];
  for (let x = 0; x < W; x++) {
    let h = 0;
    while (h < VIS && b(x, h) !== 0) h++;
    for (let y = 1; y < h; y++) {
      const k = b(x, y), a = b(x, y - 1);
      if (k === a || k === GARBAGE || a === GARBAGE) continue;
      let ys = y - 1;
      while (ys > 0 && b(x, ys - 1) === a) ys--;
      if (y - ys > 3) continue;
      let ku = 1;
      while (y + ku < h && b(x, y + ku) === k) ku++;
      let below = 0;
      let yy = ys - 1;
      while (yy >= 0 && b(x, yy) === k) {
        below++;
        yy--;
      }
      let side = 0;
      for (const nx of [x - 1, x + 1]) {
        if (nx < 0 || nx >= W) continue;
        for (let y2 = ys; y2 < Math.min(y, ys + ku); y2++) {
          if (b(nx, y2) === k) {
            let lo = y2;
            while (lo > 0 && b(nx, lo - 1) === k) lo--;
            let hi = y2;
            while (hi + 1 < VIS && b(nx, hi + 1) === k) hi++;
            side += hi - lo + 1;
            break;
          }
        }
      }
      if (below + side === 0) continue;
      out.push([x, y, below ? "sandwich" : "stairs", ku + below + side]);
    }
  }
  return out;
}

/** Names of the forms present on a board, for the analysis display (e.g. ["GTR", "stairs"]). */
export function detectForms(board: Board): string[] {
  const names: string[] = [];
  for (const [name, cells, , naming] of PLACEMENTS) {
    if (naming && !names.includes(name) && matchForm(board, cells) === cells.length) names.push(name);
  }
  const links = latentLinks(board).filter((l) => l[3] >= 4);
  if (!names.includes("stairs") && links.filter((l) => l[2] === "stairs").length >= 2) names.push("stairs");
  if (!names.includes("sandwich") && links.some((l) => l[2] === "sandwich")) names.push("sandwich");
  return names;
}
