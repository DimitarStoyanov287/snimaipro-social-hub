import { describe, expect, it } from 'vitest';
import { planStills, animFrameCount } from '../../web/src/lib/montage/captions';
import { CAPTION_STYLES } from '../../web/src/lib/montage/captionStyles';
import { fpsInfo } from '../../web/src/lib/montage/timecode';
import { BRAND_FONTS } from '../src/brandFonts';
import { BLANK_FILE, buildConcatList, planTrack, totalSeconds } from '../src/captions';

const mkCue = (index: number, startFrame: number, endFrame: number, fps: number) => ({
  index, startFrame, endFrame, start: startFrame / fps, end: endFrame / fps, text: `c${index}`,
});

describe('caption track', () => {
  it('style A: blank, cue, gap, cue, blank; totals equal the timeline', () => {
    const fps = fpsInfo(25);
    const cues = [mkCue(1, 10, 50, 25), mkCue(2, 60, 100, 25)];
    const e = planTrack(cues, CAPTION_STYLES.A, fps, 125);
    expect(e.map((x) => [x.file, x.startFrame, x.frames])).toEqual([
      [BLANK_FILE, 0, 10], ['captions/cap_0001.png', 10, 40], [BLANK_FILE, 50, 10], ['captions/cap_0002.png', 60, 40], [BLANK_FILE, 100, 25],
    ]);
    expect(totalSeconds(e)).toBeCloseTo(5, 6);
  });

  it('style B: animation frames are 1 frame entries followed by the static still', () => {
    const fps = fpsInfo(25);
    const n = animFrameCount(CAPTION_STYLES.B, fps);
    expect(n).toBe(6);
    const e = planTrack([mkCue(1, 5, 30, 25)], CAPTION_STYLES.B, fps, 40);
    expect(e.slice(1, 1 + n).every((x) => x.frames === 1 && /_in_\d\d\.png$/.test(x.file))).toBe(true);
    expect(e[1 + n]).toMatchObject({ file: 'captions/cap_0001.png', startFrame: 5 + n, frames: 25 - n });
    expect(e.reduce((s, x) => s + x.frames, 0)).toBe(40);
  });

  it('a cue shorter than the animation is cut to its length', () => {
    const fps = fpsInfo(25);
    const e = planTrack([mkCue(1, 0, 3, 25)], CAPTION_STYLES.B, fps, 10);
    expect(e.filter((x) => x.file !== BLANK_FILE)).toHaveLength(3);
    expect(e.reduce((s, x) => s + x.frames, 0)).toBe(10);
  });

  it('NTSC rates: no drift, microsecond total equals the exact timeline', () => {
    const fps = fpsInfo(29.97);
    const stills = planStills([mkCue(1, 7, 4007, 29.97)], CAPTION_STYLES.A, fps);
    expect(stills).toHaveLength(1);
    const e = planTrack([mkCue(1, 7, 4007, 29.97)], CAPTION_STYLES.A, fps, 5000);
    expect(totalSeconds(e)).toBeCloseTo((5000 * 1001) / 30000, 5);
  });

  it('concat list: header, duration after each file, last file repeated without duration', () => {
    const fps = fpsInfo(25);
    const text = buildConcatList(planTrack([mkCue(1, 10, 20, 25)], CAPTION_STYLES.A, fps, 30));
    const lines = text.trim().split('\n');
    expect(lines[0]).toBe('ffconcat version 1.0');
    expect(lines.slice(1, 3)).toEqual([`file '${BLANK_FILE}'`, 'duration 0.400000']);
    expect(lines[lines.length - 1]).toBe(`file '${BLANK_FILE}'`);
    expect(lines[lines.length - 2]).toBe('duration 0.400000');
    const durs = lines.filter((l) => l.startsWith('duration')).map((l) => Number(l.split(' ')[1]));
    expect(durs.reduce((a, b) => a + b, 0)).toBeCloseTo(1.2, 6);
  });

  it('empty list is just the header', () => {
    expect(buildConcatList([])).toBe('ffconcat version 1.0\n');
  });

  it('brand font table matches the caption styles', () => {
    for (const s of Object.values(CAPTION_STYLES)) {
      expect(BRAND_FONTS.find((f) => f.file === s.fontFile)?.family).toBe(s.fontFamily);
    }
  });
});
