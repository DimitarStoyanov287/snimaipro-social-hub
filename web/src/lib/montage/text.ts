// Text helpers shared by the script splitter, the diff view and the transcript search.
// The normalisation mirrors worker/takes.py so what the UI shows matches how takes were scored.

/** Standalone filler words (Bulgarian), same list as the worker. */
export const FILLER_WORDS = new Set(['ъъ', 'ъ', 'ммм', 'ам', 'ами', 'значи', 'демек', 'такова', 'нали']);
const FILLER_RE = /^(?:ъ+|м{2,})$/u;
/** Pure hesitation sounds. These are dropped from subtitles; real words like "значи" stay. */
const HESITATION_RE = /^(?:ъ+|м{2,}|ам|е{2,}|мм+)$/u;

/** Lowercase, ё to е, punctuation to spaces, collapsed. Numbers stay as said. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export const tokensOf = (text: string): string[] => {
  const n = normalizeText(text);
  return n ? n.split(' ') : [];
};

export const isFiller = (token: string): boolean => FILLER_WORDS.has(token) || FILLER_RE.test(token);
export const isHesitation = (token: string): boolean => HESITATION_RE.test(normalizeText(token));

export type DiffKind = 'same' | 'extra' | 'filler';
export interface DiffToken { text: string; kind: DiffKind }
export interface DiffResult {
  tokens: DiffToken[];
  /** Script words that were not said (normalised). */
  missing: string[];
}

/**
 * Word level comparison of what was said against the script line.
 * Spoken words that are not part of the longest common run are "extra", standalone fillers are "filler".
 */
export function diffSpoken(scriptLine: string, spoken: string): DiffResult {
  const script = tokensOf(scriptLine);
  const display = spoken.split(/\s+/).filter(Boolean);
  const flat: Array<{ tok: string; d: number }> = [];
  display.forEach((word, d) => { for (const tok of tokensOf(word)) flat.push({ tok, d }); });

  // LCS table over normalised tokens.
  const n = script.length, m = flat.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = script[i] === flat[j].tok ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const matchedSpoken = new Set<number>();
  const matchedScript = new Set<number>();
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (script[i] === flat[j].tok) { matchedScript.add(i); matchedSpoken.add(j); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }

  const unmatchedByWord = new Map<number, string[]>();
  flat.forEach((f, idx) => {
    if (!matchedSpoken.has(idx)) unmatchedByWord.set(f.d, [...(unmatchedByWord.get(f.d) ?? []), f.tok]);
  });
  const tokens: DiffToken[] = display.map((text, d) => {
    const bad = unmatchedByWord.get(d);
    if (!bad) return { text, kind: 'same' as const };
    return { text, kind: bad.every(isFiller) ? ('filler' as const) : ('extra' as const) };
  });
  return { tokens, missing: script.filter((_, idx) => !matchedScript.has(idx)) };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface Piece { text: string; hit: boolean }

/** Split text into pieces, marking case-insensitive occurrences of the query. */
export function highlightPieces(text: string, query: string): Piece[] {
  const q = query.trim();
  if (!q) return [{ text, hit: false }];
  const re = new RegExp(escapeRe(q), 'giu');
  const out: Piece[] = [];
  let last = 0;
  for (const match of text.matchAll(re)) {
    const at = match.index ?? 0;
    if (match[0].length === 0) continue;
    if (at > last) out.push({ text: text.slice(last, at), hit: false });
    out.push({ text: match[0], hit: true });
    last = at + match[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out.length ? out : [{ text, hit: false }];
}

export const matchesQuery = (text: string, query: string): boolean => {
  const q = query.trim();
  return !q || new RegExp(escapeRe(q), 'iu').test(text);
};

/** A distinctive word of a script line, used to prefill the transcript search for lines without a take. */
export function searchHint(line: string): string {
  const words = tokensOf(line).filter((w) => w.length >= 4);
  return words.sort((a, b) => b.length - a.length)[0] ?? tokensOf(line)[0] ?? '';
}
