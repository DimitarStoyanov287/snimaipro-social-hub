import { describe, expect, it } from 'vitest';
import { buildCues, buildSrt, SRT_MAX_CHARS, SRT_MAX_DUR, SRT_MIN_DUR, type TimedWord, wrapLines } from './srt';

function stream(text: string, start = 0, per = 0.3, gap = 0.05): TimedWord[] {
  let t = start;
  return text.split(' ').map((w) => {
    const s = t; t += per; const e = t; t += gap;
    return { text: w, start: s, end: e };
  });
}

describe('wrapLines', () => {
  it('keeps short text on one line and balances long text', () => {
    expect(wrapLines('Здравей свят'.split(' '))).toEqual(['Здравей свят']);
    const l = wrapLines('Искаш да снимаш, но камерата, която ти трябва, струва колкото кола'.split(' '))!;
    expect(l).toHaveLength(2);
    expect(l.every((x) => [...x].length <= SRT_MAX_CHARS)).toBe(true);
  });
  it('returns null when two lines are not enough', () => {
    expect(wrapLines(Array.from({ length: 30 }, () => 'дума').join(' ').split(' '))).toBeNull();
  });
});

describe('buildSrt', () => {
  const long = 'Искаш да снимаш, но камерата, която ти трябва, струва колкото кола. На snimai.pro наемаш професионална техника директно от хора, които снимат като теб. Избираш камерата и виждаш цената за всеки ден.';

  it('numbers cues from 1, uses CRLF and valid times', () => {
    const srt = buildSrt([stream(long, 2)]);
    expect(srt.startsWith('1\r\n00:00:02,000 --> ')).toBe(true);
    expect(srt).not.toMatch(/[^\r]\n/);
    const blocks = srt.trim().split('\r\n\r\n');
    blocks.forEach((b, i) => {
      const [n, time, ...text] = b.split('\r\n');
      expect(Number(n)).toBe(i + 1);
      expect(time).toMatch(/^\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}$/);
      expect(text.length).toBeGreaterThanOrEqual(1);
      expect(text.length).toBeLessThanOrEqual(2);
      text.forEach((line) => expect([...line].length).toBeLessThanOrEqual(SRT_MAX_CHARS));
    });
  });

  it('keeps cues between 1 and 6 seconds, ordered and not overlapping', () => {
    const cues = buildCues([stream(long, 0), stream('Да. Не. Може би така е най-добре за всички нас', 12)]);
    expect(cues.length).toBeGreaterThan(3);
    cues.forEach((c, i) => {
      expect(c.end - c.start).toBeGreaterThanOrEqual(SRT_MIN_DUR - 1e-9);
      expect(c.end - c.start).toBeLessThanOrEqual(SRT_MAX_DUR + 1e-9);
      if (i) expect(c.start).toBeGreaterThanOrEqual(cues[i - 1].end - 1e-9);
    });
  });

  it('splits at sentence ends and at pauses longer than 0.4 s', () => {
    const a = stream('Първото изречение свършва тук. Второто започва веднага след него', 0, 0.4, 0.02);
    const sentence = buildCues([a]);
    expect(sentence.map((c) => c.lines.join(' '))[0]).toBe('Първото изречение свършва тук.');
    const b = [...stream('Една дума и още една', 0, 0.3, 0.05), ...stream('след дълга пауза идва нова', 4, 0.3, 0.05)];
    const pause = buildCues([b]);
    expect(pause).toHaveLength(2);
    expect(pause[1].lines.join(' ')).toBe('след дълга пауза идва нова');
  });

  it('starts a new cue for every group', () => {
    const cues = buildCues([stream('Първи дубъл', 0), stream('Втори дубъл', 3)]);
    expect(cues).toHaveLength(2);
  });

  it('drops hesitation sounds but keeps real words', () => {
    const srt = buildSrt([stream('На ъъ значи ммм наемаш', 0, 0.1, 0.02)]);
    expect(srt).toContain('На значи наемаш');
    expect(srt).not.toContain('ъъ');
  });

  it('keeps Bulgarian text intact and returns empty for no words', () => {
    expect(buildSrt([stream('Щастие, чайка и ъгъл', 0)])).toContain('Щастие, чайка и ъгъл');
    expect(buildSrt([])).toBe('');
  });
});
