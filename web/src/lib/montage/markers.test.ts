import { describe, expect, it } from 'vitest';
import { isMarkerPhrase, stripMarkerWords } from './markers';

const W = (s: string) => s.split(' ').map((text) => ({ text }));
const txt = (a: Array<{ text: string }>) => a.map((w) => w.text).join(' ');

describe('stripMarkerWords', () => {
  it('drops a slate at the start, digits or words', () => {
    expect(txt(stripMarkerWords(W('Сцена 3, дубъл 2 Здравейте всички')))).toBe('Здравейте всички');
    expect(txt(stripMarkerWords(W('сцена три дубъл две Здравейте')))).toBe('Здравейте');
    expect(txt(stripMarkerWords(W('Дубъл 4 Здравейте')))).toBe('Здравейте');
  });
  it('drops пазим and не става at the end, also with punctuation and combined', () => {
    expect(txt(stripMarkerWords(W('Това е краят. Пазим!')))).toBe('Това е краят.');
    expect(txt(stripMarkerWords(W('Това е краят не става.')))).toBe('Това е краят');
    expect(txt(stripMarkerWords(W('Това е краят не става стоп, отново')))).toBe('Това е краят');
  });
  it('keeps the same words in the middle of a sentence', () => {
    expect(txt(stripMarkerWords(W('Това не става така, пазим парите си')))).toBe('Това не става така, пазим парите си');
  });
  it('handles a phrase split across words', () => {
    expect(txt(stripMarkerWords(W('Кажи го. Стоп, отново')))).toBe('Кажи го.');
  });
  it('keeps "сцена" without a number', () => {
    expect(txt(stripMarkerWords(W('Сцена от филм')))).toBe('Сцена от филм');
  });
  it('returns empty and unchanged input safely', () => {
    expect(stripMarkerWords([])).toEqual([]);
    const a = W('нищо за махане');
    expect(stripMarkerWords(a)).toBe(a);
  });
  it('isMarkerPhrase', () => {
    expect(isMarkerPhrase('Пазим.')).toBe(true);
    expect(isMarkerPhrase('Сцена 2 дубъл 1')).toBe(true);
    expect(isMarkerPhrase('пазим парите')).toBe(false);
  });
});
