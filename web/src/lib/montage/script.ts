// Script splitting. A faithful port of worker/script.py: both must give the same lines,
// because the worker matches takes to these lines and the form previews them.

export const MAX_WORDS = 25;

const ABBREVIATIONS = new Set([
  'т.е.', 'т.н.', 'т.к.', 'т.нар.', 'т.а.', 'и т.н.', 'др.', 'пр.', 'напр.', 'вж.', 'срв.', 'бел.', 'стр.',
  'св.', 'г.', 'гр.', 'с.', 'ул.', 'бул.', 'пл.', 'кв.', 'бл.', 'вх.', 'ет.', 'ап.', 'лв.', 'ст.', 'млн.', 'млрд.',
  'хил.', 'проф.', 'доц.', 'акад.', 'инж.', 'арх.', 'ген.', 'г-н.', 'г-жа.', 'тел.', 'вкл.', 'изкл.', 'общ.',
  'обл.', 'ок.', 'см.', 'мм.', 'кг.', 'км.', 'мин.', 'сек.', 'ч.', 'сл.', 'ср.', 'евр.', 'щ.д.', 'сащ.',
]);
const END_RE = /[.!?…]+["'”’»)\]]*$/u;
const CLOSERS_RE = /["'”’»)\]]+$/u;
const OPENERS_RE = /^["'“‘«([]+/u;
const DOTTED_RE = /^(?:\p{L}{1,3}\.){2,}$/u; // т.е.  т.н.

function isSentenceEnd(token: string, next: string | null): boolean {
  if (!END_RE.test(token)) return false;
  const core = token.replace(CLOSERS_RE, '');
  if (core.endsWith('?') || core.endsWith('!') || core.endsWith('…') || core.endsWith('...')) return true;
  const low = core.toLowerCase().replace(OPENERS_RE, '');
  if (ABBREVIATIONS.has(low) || DOTTED_RE.test(low)) return false;
  // a plain dot followed by a lowercase word is almost never a sentence end in a script
  if (next !== null) {
    const first = Array.from(next.replace(OPENERS_RE, ''))[0];
    if (first && /\p{Ll}/u.test(first)) return false;
  }
  return true;
}

function splitSentences(paragraph: string): string[] {
  const tokens = paragraph.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur: string[] = [];
  tokens.forEach((tok, i) => {
    cur.push(tok);
    const nxt = i + 1 < tokens.length ? tokens[i + 1] : null;
    if (isSentenceEnd(tok, nxt)) { out.push(cur.join(' ')); cur = []; }
  });
  if (cur.length) out.push(cur.join(' '));
  return out;
}

function splitLong(line: string): string[] {
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length <= MAX_WORDS) return [line];
  const cuts: number[] = [];
  words.slice(0, -1).forEach((w, i) => { if (w.endsWith(',')) cuts.push(i + 1); });
  if (!cuts.length) return [line];
  const mid = words.length / 2;
  const cut = cuts.reduce((best, c) => (Math.abs(c - mid) < Math.abs(best - mid) ? c : best));
  const left = words.slice(0, cut).join(' ').replace(/[ ,]+$/, '');
  const right = words.slice(cut).join(' ');
  return [...splitLong(left), ...splitLong(right)];
}

/** Line breaks and blank lines start a new line; sentence ends split further; long lines split at a comma. */
export function splitScript(text: string | null | undefined): string[] {
  if (!text || !text.trim()) return [];
  const lines: string[] = [];
  for (let raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    raw = raw.trim();
    if (!raw) continue;
    for (const sentence of splitSentences(raw)) {
      for (const piece of splitLong(sentence.trim())) {
        const p = piece.trim();
        if (p) lines.push(p);
      }
    }
  }
  return lines;
}

export const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** Planner scripts often start lines with a time range ("3 до 15 сек: ..."). Drop those prefixes. */
export function stripTimePrefixes(script: string): string {
  return script
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*\d+(?:[.,]\d+)?\s*(?:до|-|–)\s*\d+(?:[.,]\d+)?\s*(?:сек\.?|с)?\s*:\s*/iu, ''))
    .join('\n');
}
