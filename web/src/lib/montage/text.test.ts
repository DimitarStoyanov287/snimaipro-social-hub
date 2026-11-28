import { describe, expect, it } from 'vitest';
import { diffSpoken, highlightPieces, isFiller, normalizeText, searchHint } from './text';

describe('text helpers', () => {
  it('normalises like the worker', () => {
    expect(normalizeText('  Ёжко, Е-ЕЕ!  Snimai.pro ')).toBe('ежко е ее snimai pro');
  });
  it('detects fillers', () => {
    expect(['ъъ', 'ъъъ', 'ммм', 'значи', 'нали'].every(isFiller)).toBe(true);
    expect(isFiller('камера')).toBe(false);
  });
  it('marks extra words and fillers, lists missing words', () => {
    const d = diffSpoken('На snimai.pro наемаш техника директно', 'На snimai.pro наемаш ъъ професионална техника директно');
    expect(d.tokens.map((t) => t.kind)).toEqual(['same', 'same', 'same', 'filler', 'extra', 'same', 'same']);
    expect(d.missing).toEqual([]);
    const m = diffSpoken('един два три', 'един три');
    expect(m.missing).toEqual(['два']);
    expect(m.tokens.every((t) => t.kind === 'same')).toBe(true);
  });
  it('highlights case-insensitively and escapes the query', () => {
    expect(highlightPieces('Камера и камери (2)', 'камер').filter((p) => p.hit).map((p) => p.text)).toEqual(['Камер', 'камер']);
    expect(highlightPieces('цена (2) евро', '(2)').filter((p) => p.hit)).toHaveLength(1);
    expect(highlightPieces('abc', '')).toEqual([{ text: 'abc', hit: false }]);
  });
  it('suggests a search word', () => {
    expect(searchHint('Намери камерата си на snimai.pro')).toBe('камерата');
  });
});
