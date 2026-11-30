// Spoken production markers ("пазим", "не става", "стоп отново", slate "сцена 3 дубъл 2").
// The worker keeps them out of takes; this is the safety net for captions and the timeline: a marker at the very start
// or end of a take's words is dropped. A "не става" in the middle of a sentence is ordinary speech and stays.
import { normalizeText } from './text';

const NUM_WORDS = new Set([
  'нула', 'едно', 'един', 'една', 'две', 'два', 'три', 'четири', 'пет', 'шест', 'седем', 'осем', 'девет', 'десет',
  'единайсет', 'единадесет', 'дванайсет', 'дванадесет', 'тринайсет', 'тринадесет', 'четиринайсет', 'четиринадесет',
  'петнайсет', 'петнадесет', 'шестнайсет', 'шестнадесет', 'седемнайсет', 'седемнадесет', 'осемнайсет', 'осемнадесет',
  'деветнайсет', 'деветнадесет', 'двайсет', 'двадесет',
]);
const isNum = (t: string | undefined): boolean => !!t && (/^\d{1,3}$/.test(t) || NUM_WORDS.has(t));

/** Length (in tokens) of a marker phrase starting at tokens[i], or 0. */
export function markerAt(tokens: string[], i: number): number {
  const t = tokens[i];
  if (t === 'пазим') return 1;
  if (t === 'не' && tokens[i + 1] === 'става') return 2;
  if (t === 'стоп' && tokens[i + 1] === 'отново') return 2;
  if (t === 'сцена' && isNum(tokens[i + 1])) {
    if (tokens[i + 2] === 'дубъл' && isNum(tokens[i + 3])) return 4;
    if (tokens[i + 2] === 'дубъл') return 3; // "сцена 3 дубъл" cut off
    return 0;
  }
  if (t === 'дубъл' && isNum(tokens[i + 1])) return 2;
  return 0;
}

export const isMarkerPhrase = (text: string): boolean => {
  const tokens = normalizeText(text).split(' ').filter(Boolean);
  return tokens.length > 0 && markerAt(tokens, 0) === tokens.length;
};

/**
 * Words without marker phrases at the beginning and at the end. A word may hold several tokens ("стоп, отново" can come
 * as two words), so matching runs over the tokens of the words one by one.
 */
export function stripMarkerWords<T extends { text: string }>(words: T[]): T[] {
  if (!words.length) return words;
  const toks = words.map((w) => normalizeText(w.text).split(' ').filter(Boolean));
  const flat: string[] = [];
  const owner: number[] = [];
  toks.forEach((ts, wi) => ts.forEach((t) => { flat.push(t); owner.push(wi); }));
  const drop = new Set<number>(); // word indices
  // leading markers
  let i = 0;
  for (;;) {
    const n = markerAt(flat, i);
    if (!n) break;
    for (let k = 0; k < n; k++) drop.add(owner[i + k]);
    i += n;
  }
  // trailing markers: scan back for a marker phrase that ends at the last token
  let end = flat.length;
  for (;;) {
    let found = 0;
    for (let len = 4; len >= 1 && !found; len--) {
      const s = end - len;
      if (s >= i && markerAt(flat.slice(0, end), s) === len) found = len;
    }
    if (!found) break;
    for (let k = 0; k < found; k++) drop.add(owner[end - 1 - k]);
    end -= found;
  }
  return drop.size ? words.filter((_, wi) => !drop.has(wi)) : words;
}
