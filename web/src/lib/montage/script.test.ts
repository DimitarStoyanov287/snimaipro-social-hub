import { describe, expect, it } from 'vitest';
import { splitScript, stripTimePrefixes } from './script';

describe('splitScript', () => {
  it('returns nothing for empty input', () => {
    expect(splitScript(null)).toEqual([]);
    expect(splitScript('  \n \n')).toEqual([]);
  });
  it('splits on sentence ends and line breaks', () => {
    expect(splitScript('Здравей! Как си? Добре съм.\n\nНов абзац без точка')).toEqual([
      'Здравей!', 'Как си?', 'Добре съм.', 'Нов абзац без точка',
    ]);
    expect(splitScript('Един\r\nДва')).toEqual(['Един', 'Два']);
  });
  it('keeps abbreviations together', () => {
    expect(splitScript('Камери, обективи и др. техника на snimai.pro. Следва втори.')).toEqual([
      'Камери, обективи и др. техника на snimai.pro.', 'Следва втори.',
    ]);
    expect(splitScript('Това е т.е. примерът. Край.')).toEqual(['Това е т.е. примерът.', 'Край.']);
  });
  it('does not split a dot followed by a lowercase word', () => {
    expect(splitScript('Цената е 3.5 евро. после още')).toEqual(['Цената е 3.5 евро. после още']);
  });
  it('treats ellipsis and quotes as sentence ends', () => {
    expect(splitScript('И така… Продължаваме "тук." Да!')).toEqual(['И така…', 'Продължаваме "тук."', 'Да!']);
  });
  it('splits lines over 25 words at the comma nearest the middle', () => {
    const left = Array.from({ length: 14 }, (_, i) => `а${i}`).join(' ');
    const right = Array.from({ length: 14 }, (_, i) => `б${i}`).join(' ');
    const lines = splitScript(`${left}, ${right}.`);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(left);
    expect(lines[1]).toBe(`${right}.`);
  });
  it('leaves a long line without commas alone', () => {
    const long = Array.from({ length: 30 }, (_, i) => `дума${i}`).join(' ');
    expect(splitScript(long)).toEqual([long]);
  });
});

describe('stripTimePrefixes', () => {
  it('drops planner time ranges', () => {
    expect(stripTimePrefixes('0 до 3 сек: POV надпис\n3 до 10 сек: суетене')).toBe('POV надпис\nсуетене');
    expect(stripTimePrefixes('Без префикс')).toBe('Без префикс');
  });
});
