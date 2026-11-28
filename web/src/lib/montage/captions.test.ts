// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  buildCaptionCues, buildCaptionCuesFromGroups, buildCaptionSrt, chunkWords, cleanCueText, estimateLines, planStills,
} from './captions';
import { CAPTION_STYLES } from './captionStyles';
import { buildCut } from './cut';
import { buildCaptionsOnlyFcpxml, buildCutFcpxml, hostIndex } from './fcpxml';
import type { TimedWord } from './srt';
import { clipA, clipB, segments, takes } from './testData';
import { fpsInfo } from './timecode';

const A = CAPTION_STYLES.A;
const B = CAPTION_STYLES.B;
const f25 = fpsInfo(25);

function stream(text: string, start = 0, per = 0.3, gap = 0.05): TimedWord[] {
  let t = start;
  return text.split(' ').map((w) => { const s = t; t += per; const e = t; t += gap; return { text: w, start: s, end: e }; });
}
const parse = (xml: string) => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  return doc;
};
const secs = (t: string) => { const m = t.match(/^(\d+)(?:\/(\d+))?s$/)!; return Number(m[1]) / Number(m[2] ?? 1); };

describe('text cleanup', () => {
  it('drops a final period, keeps ? ! , and case', () => {
    expect(cleanCueText([{ text: 'Здравей,' }, { text: 'Свят.' }])).toBe('Здравей, Свят');
    expect(cleanCueText([{ text: 'Какво?' }])).toBe('Какво?');
    expect(cleanCueText([{ text: 'Ура!' }])).toBe('Ура!');
    expect(cleanCueText([{ text: 'snimai.pro' }])).toBe('snimai.pro');
    expect(cleanCueText([{ text: 'ЕКИП,' }])).toBe('ЕКИП,');
  });
});

describe('chunking per style', () => {
  const sentence = 'Искаш да снимаш но камерата която ти трябва струва колкото кола';
  it('A: up to 9 words and never more than 2 lines', () => {
    const chunks = chunkWords(stream(sentence), A);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(9);
      expect(estimateLines(c.map((w) => w.text).join(' '), A).length).toBeLessThanOrEqual(2);
    }
    expect(chunks.flat().map((w) => w.text).join(' ')).toBe(sentence);
  });
  it('A: breaks at a sentence end and at a pause longer than 0.4 s', () => {
    const w = [...stream('Здравей приятелю.', 0), ...stream('Днес снимаме нещо ново', 1.5)];
    expect(chunkWords(w, A).map((c) => c.length)).toEqual([2, 4]);
    const p = [...stream('Днес снимаме нещо', 0), ...stream('съвсем ново', 1.8)];
    expect(chunkWords(p, A).map((c) => c.length)).toEqual([3, 2]);
  });
  it('A: a comma only breaks once the cue has 5 words', () => {
    expect(chunkWords(stream('да бе пише, че на втора програма'), A)).toHaveLength(1);
    expect(chunkWords(stream('една две три четири пет, шест седем'), A).map((c) => c.length)).toEqual([5, 2]);
  });
  it('B: 2 to 4 words, never more than 6, one line', () => {
    const chunks = chunkWords(stream('почваме снимки днес и всичко върви по план чак до края на деня'), B);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(6);
      expect(c.length).toBeGreaterThanOrEqual(2);
    }
    expect(chunks[0]).toHaveLength(4);
  });
  it('B: breaks at punctuation and at pauses over 0.3 s, a lone last word joins the previous cue', () => {
    expect(chunkWords(stream('първо, второ трето четвърто'), B).map((c) => c.length)).toEqual([4]); // no one word cue
    expect(chunkWords(stream('първо второ, трето четвърто пето'), B).map((c) => c.length)).toEqual([2, 3]);
    const pause = [...stream('един два', 0), ...stream('три четири', 1.0)];
    expect(chunkWords(pause, B).map((c) => c.length)).toEqual([2, 2]);
    expect(chunkWords(stream('един два три четири пет'), B).map((c) => c.length)).toEqual([5]);
  });
});

describe('cue timing', () => {
  it('A: in = first word + 0.20 s, out = last word end + 0.15 s, snapped to frames', () => {
    const cues = buildCaptionCuesFromGroups([stream('Здравей приятелю добре дошъл', 1)], A, f25, 1000);
    expect(cues).toHaveLength(1);
    const lastEnd = 1 + 3 * 0.35 + 0.3;
    expect(cues[0].startFrame).toBe(Math.round(1.2 * 25));
    expect(cues[0].endFrame).toBe(Math.round((lastEnd + 0.15) * 25));
    expect(cues[0].start).toBeCloseTo(cues[0].startFrame / 25, 9);
  });
  it('B uses +0.15 and +0.04', () => {
    const cues = buildCaptionCuesFromGroups([stream('почваме снимки', 2)], B, f25, 1000);
    expect(cues[0].startFrame).toBe(Math.round(2.15 * 25));
    expect(cues[0].endFrame).toBe(Math.round((2 + 0.35 + 0.3 + 0.04) * 25));
  });
  it('applies the minimum duration', () => {
    const cues = buildCaptionCuesFromGroups([[{ text: 'Да', start: 1, end: 1.1 }]], A, f25, 1000);
    expect(cues[0].endFrame - cues[0].startFrame).toBe(Math.round(0.7 * 25));
    const b = buildCaptionCuesFromGroups([[{ text: 'Да', start: 1, end: 1.05 }, { text: 'бе', start: 1.06, end: 1.1 }]], B, f25, 1000);
    expect(b[0].endFrame - b[0].startFrame).toBe(Math.round(0.3 * 25));
  });
  it('closes gaps shorter than the style threshold and keeps longer ones', () => {
    // Pause 0.5 s between phrases: out(prev)=end+0.15, in(next)=start+0.2, gap = 0.55 -> kept for A
    const long = buildCaptionCuesFromGroups([[...stream('един два три', 0), ...stream('четири пет шест', 2.0)]], A, f25, 1000);
    expect(long).toHaveLength(2);
    expect(long[1].startFrame - long[0].endFrame).toBeGreaterThan(0.25 * 25 - 1);
    // Sentence end with a tiny pause: the gap is below 0.25 s and closes
    const tight = buildCaptionCuesFromGroups([[...stream('Един два три.', 0), ...stream('четири пет шест', 1.1)]], A, f25, 1000);
    expect(tight).toHaveLength(2);
    expect(tight[0].endFrame).toBe(tight[1].startFrame);
  });
  it('never overlaps, even with overlapping input words', () => {
    const g = [stream('Един два три.', 0, 0.5, 0), stream('четири пет шест', 0.9, 0.5, 0), stream('седем осем', 1.0, 0.3, 0)];
    for (const style of [A, B]) {
      const cues = buildCaptionCuesFromGroups(g, style, f25, 1000);
      for (let i = 0; i < cues.length; i++) {
        expect(cues[i].endFrame).toBeGreaterThan(cues[i].startFrame);
        if (i) expect(cues[i].startFrame).toBeGreaterThanOrEqual(cues[i - 1].endFrame);
      }
    }
  });
  it('clips cues to the timeline length and drops cues that start after it', () => {
    const cues = buildCaptionCuesFromGroups([stream('един два три четири', 0), stream('пет шест', 9)], B, f25, 50);
    expect(cues.every((c) => c.endFrame <= 50)).toBe(true);
    expect(cues.every((c) => c.startFrame < 50)).toBe(true);
  });
  it('drops hesitations from the text', () => {
    const cues = buildCaptionCuesFromGroups([stream('Искаш ъъ да снимаш', 0)], A, f25, 1000);
    expect(cues[0].text).toBe('Искаш да снимаш');
  });
});

describe('SRT from cues', () => {
  it('numbers from 1, CRLF, A in at most 2 lines and B in 1', () => {
    const g = [stream('Искаш да снимаш но камерата която ти трябва струва колкото кола. Резервираш за секунди и се разбираш с човека', 0)];
    for (const style of [A, B]) {
      const cues = buildCaptionCuesFromGroups(g, style, f25, 5000);
      const srt = buildCaptionSrt(cues, style);
      expect(srt.startsWith('1\r\n00:00:')).toBe(true);
      expect(srt).not.toMatch(/[^\r]\n/);
      srt.trim().split('\r\n\r\n').forEach((b, i) => {
        const [n, time, ...text] = b.split('\r\n');
        expect(Number(n)).toBe(i + 1);
        expect(time).toMatch(/^\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}$/);
        expect(text.length).toBeLessThanOrEqual(style.maxLines);
      });
    }
  });
});

describe('cues on the cut', () => {
  const plan = buildCut([clipA, clipB], takes, f25);
  it('maps words to timeline time for both styles', () => {
    for (const st of ['A', 'B'] as const) {
      const cues = buildCaptionCues(plan, segments, st);
      expect(cues.length).toBeGreaterThan(0);
      expect(cues[0].startFrame).toBeGreaterThanOrEqual(0);
      expect(cues[cues.length - 1].endFrame).toBeLessThanOrEqual(plan.totalFrames);
    }
  });
});

describe('stills and FCPXML placement', () => {
  it('style A: one still per cue covering it exactly; B: one frame still per animation frame then a static one', () => {
    const cues = buildCaptionCuesFromGroups([stream('един два три четири пет шест седем осем', 0.5)], B, f25, 1000);
    const stills = planStills(cues, B, f25);
    const n = Math.round(0.24 * 25);
    expect(stills.filter((s) => s.file.includes('_in_'))).toHaveLength(n * cues.length);
    for (const c of cues) {
      const mine = stills.filter((s) => s.file.startsWith(`captions/cap_${String(c.index).padStart(4, '0')}`));
      expect(mine[0].startFrame).toBe(c.startFrame);
      expect(mine.reduce((a, s) => a + s.durFrames, 0)).toBe(c.endFrame - c.startFrame);
    }
    const a = planStills(buildCaptionCuesFromGroups([stream('един два три', 0)], A, f25, 1000), A, f25);
    expect(a).toHaveLength(1);
    expect(a[0].file).toBe('captions/cap_0001.png');
  });

  const fps = fpsInfo(29.97);
  const plan = buildCut([clipA, clipB], takes, fps);
  const second = plan.items[1];

  it('connects stills on lane 1 inside the spine clip, offset in the clip source time', () => {
    const cue = { index: 1, startFrame: second.offsetFrames + 10, endFrame: second.offsetFrames + 40 };
    const stills = [{ file: 'captions/cap_0001.png', startFrame: cue.startFrame, durFrames: 30 }];
    const doc = parse(buildCutFcpxml('t', plan, ['a', 'b'], stills));
    const clips = [...doc.querySelectorAll('asset-clip')];
    const vids = doc.querySelectorAll('video[lane="1"]');
    expect(vids).toHaveLength(1);
    expect(vids[0].parentElement).toBe(clips[1]);
    const clipStart = secs(clips[1].getAttribute('start')!);
    expect(secs(vids[0].getAttribute('offset')!) - clipStart).toBeCloseTo(10 / fps.fps, 9);
    expect(vids[0].getAttribute('start')).toBe('0s');
    expect(secs(vids[0].getAttribute('duration')!) * fps.fps).toBeCloseTo(30, 6);
    const asset = doc.querySelector(`asset[id="${vids[0].getAttribute('ref')}"]`)!;
    expect(asset.getAttribute('format')).toBeTruthy();
    expect(asset.querySelector('media-rep')!.getAttribute('src')).toBe('file:///captions/cap_0001.png');
  });

  it('a cue crossing a clip boundary stays on the clip it starts in, and its duration runs on', () => {
    const first = plan.items[0];
    const start = first.offsetFrames + first.durFrames - 5;
    const stills = [{ file: 'captions/cap_0001.png', startFrame: start, durFrames: 20 }];
    const doc = parse(buildCutFcpxml('t', plan, ['a', 'b'], stills));
    const clips = [...doc.querySelectorAll('asset-clip')];
    expect(clips[0].querySelectorAll('video')).toHaveLength(1);
    expect(clips[1].querySelectorAll('video')).toHaveLength(0);
    expect(hostIndex(plan, start)).toBe(0);
    expect(secs(clips[0].querySelector('video')!.getAttribute('duration')!) * fps.fps).toBeCloseTo(20, 6);
  });

  it('a cue starting in the handle (first frames of a take) is anchored at the take start', () => {
    const stills = [{ file: 'captions/cap_0001.png', startFrame: second.offsetFrames, durFrames: 10 }];
    const doc = parse(buildCutFcpxml('t', plan, ['a', 'b'], stills));
    const clips = [...doc.querySelectorAll('asset-clip')];
    expect(clips[1].querySelectorAll('video')).toHaveLength(1);
    // offset equals the parent's start (in-point incl. handle) exactly
    expect(clips[1].querySelector('video')!.getAttribute('offset')).toBe(clips[1].getAttribute('start'));
  });

  it('keeps the offset on the timeline frame grid when clip and timeline frame rates differ', () => {
    const p25 = buildCut([clipA, clipB], takes, fpsInfo(25));
    const it = p25.items[0];
    const st = [{ file: 'captions/cap_0001.png', startFrame: it.offsetFrames + 7, durFrames: 3 }];
    const doc = parse(buildCutFcpxml('t', p25, ['a', 'b'], st));
    const c = doc.querySelector('asset-clip')!;
    const d = secs(c.querySelector('video')!.getAttribute('offset')!) - secs(c.getAttribute('start')!);
    expect(d * 25).toBeCloseTo(7, 6);
  });

  it('captions-only: one gap of the full length with stills on lane 1 at their start frames', () => {
    const stills = [
      { file: 'captions/cap_0001_in_01.png', startFrame: 30, durFrames: 1 },
      { file: 'captions/cap_0001.png', startFrame: 31, durFrames: 40 },
    ];
    const doc = parse(buildCaptionsOnlyFcpxml('Само надписи', f25, 200, stills));
    const gaps = doc.querySelectorAll('spine > gap');
    expect(gaps).toHaveLength(1);
    expect(secs(gaps[0].getAttribute('duration')!)).toBe(8);
    const vids = [...gaps[0].querySelectorAll('video[lane="1"]')];
    expect(vids.map((v) => secs(v.getAttribute('offset')!))).toEqual([1.2, 1.24]);
    expect(doc.querySelectorAll('asset')).toHaveLength(2);
    expect(secs(doc.querySelector('sequence')!.getAttribute('duration')!)).toBe(8);
  });
});
