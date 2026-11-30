import { describe, expect, it } from 'vitest';
import { splitScript } from './script';
import { hasScriptStructure, parseScriptDoc, scriptLinesOf } from './scriptdoc';

const EXAMPLE = `---
стил: A            # A | B (caption style), optional
зуум: авто         # авто | не : automatic jump-cut zoom alternation, default авто
---
# Сцена 1: Hook
МИТКО: Колко струва **камера** за един снимачен ден? [зуум]
[текст: 3000 евро?]
[звук: whoosh]
[преход: whip]
# Сцена 2
МИТКО: В snimai.pro я наемаш от колега за **50 евро** на ден.
// бележка за екипа, игнорира се
[пауза 0.4]
МИТКО: Линк в профила. [CTA]
`;

describe('parseScriptDoc: the ARCHITECTURE example', () => {
  const d = parseScriptDoc(EXAMPLE);
  it('reads the front matter', () => {
    expect(d.meta).toEqual({ style: 'A', zoom: 'авто' });
    expect(d.warnings).toEqual([]);
  });
  it('gives three spoken lines in two scenes', () => {
    expect(d.lines.map((l) => [l.idx, l.scene, l.speaker, l.text])).toEqual([
      [0, 1, 'МИТКО', 'Колко струва камера за един снимачен ден?'],
      [1, 2, 'МИТКО', 'В snimai.pro я наемаш от колега за 50 евро на ден.'],
      [2, 2, 'МИТКО', 'Линк в профила.'],
    ]);
  });
  it('maps emphasis to word indices after tag and ** removal', () => {
    expect(d.lines[0].emphasis).toEqual([2]); // Колко струва камера
    expect(d.lines[1].emphasis).toEqual([7, 8]); // 50 евро
    expect(d.lines[2].emphasis).toEqual([]);
  });
  it('applies inline tags to their line', () => {
    expect(d.lines[0].zoom).toBe(true);
    expect(d.lines[2].cta).toBe(true);
    expect(d.lines[1].zoom).toBe(false);
  });
  it('attaches a standalone [текст] to the next spoken line', () => {
    // it stands after line 0, so it belongs to line 1
    expect(d.lines[0].overlayText).toBeNull();
    expect(d.lines[1].overlayText).toBe('3000 евро?');
  });
  it('puts standalone tags on the boundary after the previous line', () => {
    expect(d.boundaries).toEqual([
      { afterLine: 0, transition: 'whip', sfx: ['whoosh'], pauseS: 0 },
      { afterLine: 1, transition: 'cut', sfx: [], pauseS: 0.4 },
    ]);
  });
  it('scriptLinesOf gives the text for the worker', () => {
    expect(scriptLinesOf(d)).toHaveLength(3);
    expect(scriptLinesOf(d)[2]).toBe('Линк в профила.');
  });
});

describe('parseScriptDoc: structure', () => {
  it('works without front matter and defaults the zoom to авто', () => {
    const d = parseScriptDoc('# Сцена 3\nАНА: Здравейте.\n');
    expect(d.meta).toEqual({ zoom: 'авто' });
    expect(d.lines[0].scene).toBe(3);
    expect(d.lines[0].speaker).toBe('АНА');
  });
  it('reads стил B, зуум не and лут', () => {
    const d = parseScriptDoc('---\nстил: B\nзуум: не\nлут: snimai-warm\n---\nМИТКО: Привет.');
    expect(d.meta).toEqual({ style: 'B', zoom: 'не', lut: 'snimai-warm' });
  });
  it('warns about unknown or invalid front matter keys but never fails', () => {
    const d = parseScriptDoc('---\nстил: Z\nцвят: червен\nзуум: може би\n---\nМИТКО: Привет.');
    expect(d.warnings).toHaveLength(3);
    expect(d.lines).toHaveLength(1);
  });
  it('ignores an unclosed --- block with a warning', () => {
    const d = parseScriptDoc('---\nМИТКО: Привет.');
    expect(d.warnings.length).toBeGreaterThan(0);
    expect(d.lines.map((l) => l.text)).toContain('Привет.');
  });
  it('numbers scenes: from the heading, else counting on', () => {
    const d = parseScriptDoc('# Сцена 4\nА: едно\n# Без номер\nА: две\n# Сцена 9: край\nА: три');
    expect(d.lines.map((l) => l.scene)).toEqual([4, 5, 9]);
  });
  it('puts lines before the first heading into scene 1', () => {
    const d = parseScriptDoc('МИТКО: Преди.\n# Сцена\nМИТКО: След.');
    expect(d.lines.map((l) => l.scene)).toEqual([1, 2]);
  });
  it('skips comments and empty lines', () => {
    const d = parseScriptDoc('\n\n// само за екипа\nМИТКО: Едно.\n\n   \n// пак\nМИТКО: Две.\n\n');
    expect(d.lines.map((l) => l.text)).toEqual(['Едно.', 'Две.']);
  });
  it('handles CRLF and a BOM', () => {
    const d = parseScriptDoc('﻿---\r\nстил: B\r\n---\r\nМИТКО: Едно.\r\nМИТКО: Две.\r\n');
    expect(d.meta.style).toBe('B');
    expect(d.lines).toHaveLength(2);
  });
  it('does not re-split a long structured line: one spoken line is one take', () => {
    const d = parseScriptDoc('МИТКО: Първо изречение. Второ изречение! Трето?');
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0].text).toBe('Първо изречение. Второ изречение! Трето?');
  });
  it('gives empty input no lines', () => {
    expect(parseScriptDoc('').lines).toEqual([]);
    expect(parseScriptDoc(null).lines).toEqual([]);
    expect(parseScriptDoc('---\nстил: A\n---\n').lines).toEqual([]);
  });
});

describe('parseScriptDoc: speakers', () => {
  it('takes uppercase Cyrillic and Latin names', () => {
    expect(parseScriptDoc('МИТКО: а').lines[0].speaker).toBe('МИТКО');
    expect(parseScriptDoc('МАРИЯ ПЕТРОВА: а').lines[0].speaker).toBe('МАРИЯ ПЕТРОВА');
    expect(parseScriptDoc('NIKI: a').lines[0].speaker).toBe('NIKI');
  });
  it('does not treat normal text with a colon as a speaker', () => {
    const l = parseScriptDoc('МИТКО: Внимание: цената пада.\nЗапомнете: това е важно.').lines;
    expect(l[0].speaker).toBe('МИТКО');
    expect(l[0].text).toBe('Внимание: цената пада.');
    expect(l[1].speaker).toBeNull();
    expect(l[1].text).toBe('Запомнете: това е важно.');
  });
  it('rejects names over 20 characters and names with digits', () => {
    const long = `${'А'.repeat(21)}: текст`;
    expect(parseScriptDoc(long).lines[0].speaker).toBeNull();
    expect(parseScriptDoc('СЦЕНА 2: текст').lines[0].speaker).toBeNull();
  });
});

describe('parseScriptDoc: tags', () => {
  it('handles inline and standalone tags on the same kind of line', () => {
    const d = parseScriptDoc('МИТКО: Първо. [зуум]\nМИТКО: Второ.\n[CTA]\n[зуум]');
    expect(d.lines[0].zoom).toBe(true);
    expect(d.lines[1].cta).toBe(true); // standalone [CTA] marks the line before it
    expect(d.lines[1].zoom).toBe(true);
  });
  it('lets inline [текст] belong to its own line and standalone to the next', () => {
    const d = parseScriptDoc('МИТКО: Едно. [текст: Горе]\n[текст: Долу]\nМИТКО: Две.');
    expect(d.lines[0].overlayText).toBe('Горе');
    expect(d.lines[1].overlayText).toBe('Долу');
  });
  it('warns about a [текст] with no line after it', () => {
    const d = parseScriptDoc('МИТКО: Едно.\n[текст: Загубен]');
    expect(d.warnings.some((w) => w.includes('без реплика'))).toBe(true);
  });
  it('keeps unknown tags out of the text and in warnings', () => {
    const d = parseScriptDoc('МИТКО: Здравей [мига] свят. [нещо: x]');
    expect(d.lines[0].text).toBe('Здравей свят.');
    expect(d.warnings).toHaveLength(2);
    expect(d.warnings[0]).toContain('мига');
  });
  it('does not fail on stray brackets', () => {
    const d = parseScriptDoc('МИТКО: цена [ 50 евро');
    expect(d.lines).toHaveLength(1);
  });
  it('parses [пауза] with dot, comma, colon and unit', () => {
    const d = parseScriptDoc('А: едно\n[пауза 0.4]\nА: две\n[пауза: 1,5]\nА: три\n[пауза 2 сек]\nА: четири\n[пауза много]');
    expect(d.boundaries.map((b) => [b.afterLine, b.pauseS])).toEqual([[0, 0.4], [1, 1.5], [2, 2]]);
    expect(d.warnings).toHaveLength(1);
  });
  it('adds up pauses on one boundary and caps them', () => {
    const d = parseScriptDoc('А: едно\n[пауза 0.5]\n[пауза 0.25]\nА: две\n[пауза 99]\nА: три');
    expect(d.boundaries[0].pauseS).toBe(0.75);
    expect(d.boundaries[1].pauseS).toBe(5);
    expect(d.warnings.some((w) => w.includes('ограничена'))).toBe(true);
  });
  it('accepts several sfx and keeps the last transition; rejects unknown transitions', () => {
    const d = parseScriptDoc('А: едно\n[звук: Whoosh]\n[звук: удар]\n[преход: fade]\n[преход: whip]\n[преход: spin]\nА: две');
    expect(d.boundaries).toEqual([{ afterLine: 0, transition: 'whip', sfx: ['whoosh', 'удар'], pauseS: 0 }]);
    expect(d.warnings).toHaveLength(1);
  });
  it('puts tags before the first line on boundary -1', () => {
    const d = parseScriptDoc('[звук: whoosh]\nА: едно');
    expect(d.boundaries).toEqual([{ afterLine: -1, transition: 'cut', sfx: ['whoosh'], pauseS: 0 }]);
  });
  it('lets inline boundary tags attach after their own line', () => {
    const d = parseScriptDoc('А: едно [преход: fade]\nА: две');
    expect(d.boundaries).toEqual([{ afterLine: 0, transition: 'fade', sfx: [], pauseS: 0 }]);
  });
  it('parses music and b-roll for later phases', () => {
    const d = parseScriptDoc('[музика: старт]\nА: едно [Б-рол: B12 камера на статив]\nА: две [музика: удар]');
    expect(d.lines[0].music).toBe('старт');
    expect(d.lines[0].broll).toEqual({ id: 'B12', description: 'камера на статив' });
    expect(d.lines[1].music).toBe('удар');
    expect(d.warnings).toEqual([]);
  });
  it('treats a line with a speaker and only tags as standalone tags', () => {
    const d = parseScriptDoc('МИТКО: Едно.\nМИТКО: [преход: fade]\nМИТКО: Две.');
    expect(d.lines).toHaveLength(2);
    expect(d.boundaries[0].transition).toBe('fade');
  });
});

describe('parseScriptDoc: emphasis', () => {
  it('counts word indices after tags are removed, including a tag in the middle', () => {
    const d = parseScriptDoc('А: [зуум] Много **важна** тема [CTA] днес');
    expect(d.lines[0].text).toBe('Много важна тема днес');
    expect(d.lines[0].emphasis).toEqual([1]);
  });
  it('handles punctuation, multi-word spans and partial words', () => {
    const d = parseScriptDoc('А: **Цена?** Само **две думи** и **ка**мера.');
    expect(d.lines[0].text).toBe('Цена? Само две думи и камера.');
    expect(d.lines[0].emphasis).toEqual([0, 2, 3, 5]);
  });
  it('warns about an unclosed ** and treats the rest as emphasised', () => {
    const d = parseScriptDoc('А: Едно **две три');
    expect(d.lines[0].text).toBe('Едно две три');
    expect(d.lines[0].emphasis).toEqual([1, 2]);
    expect(d.warnings).toHaveLength(1);
  });
  it('never leaves ** in the text', () => {
    const d = parseScriptDoc('А: ****празно**** и ** ** край');
    expect(d.lines[0].text).not.toContain('*');
  });
});

describe('parseScriptDoc: legacy plain scripts', () => {
  const plain = 'Здравей! Как си? Добре съм.\n\nНов абзац без точка\nЦената е 3.5 евро. после още';
  it('behave like splitScript', () => {
    const d = parseScriptDoc(plain);
    expect(scriptLinesOf(d)).toEqual(splitScript(plain));
    expect(d.lines.every((l) => l.scene === 1 && !l.zoom && !l.cta && l.emphasis.length === 0 && l.speaker === null)).toBe(true);
    expect(d.boundaries).toEqual([]);
    expect(d.meta).toEqual({ zoom: 'авто' });
  });
  it('split long lines at a comma like before', () => {
    const left = Array.from({ length: 14 }, (_, i) => `а${i}`).join(' ');
    const right = Array.from({ length: 14 }, (_, i) => `б${i}`).join(' ');
    const text = `${left}, ${right}.`;
    expect(scriptLinesOf(parseScriptDoc(text))).toEqual(splitScript(text));
  });
  it('are detected by hasScriptStructure', () => {
    expect(hasScriptStructure(plain)).toBe(false);
    expect(hasScriptStructure('МИТКО: привет')).toBe(true);
    expect(hasScriptStructure('Привет [зуум]')).toBe(true);
    expect(hasScriptStructure('---\nстил: A\n---\nПривет')).toBe(true);
    expect(hasScriptStructure('// бележка\nПривет')).toBe(true);
    expect(hasScriptStructure('')).toBe(false);
  });
});
