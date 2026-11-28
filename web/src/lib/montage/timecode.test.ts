import { describe, expect, it } from 'vitest';
import {
  clipTimecode, fpsInfo, framesStr, framesToTimecode, parseTimecode, pickTimelineFps, ratStr, ratValue, framesRat, srtTime,
  toFrames, TIMELINE_FPS_OPTIONS,
} from './timecode';

describe('fpsInfo', () => {
  it('snaps near values to standard rates', () => {
    expect(fpsInfo(23.98).label).toBe(23.976);
    expect(fpsInfo(29.970029).label).toBe(29.97);
    expect(fpsInfo(59.94).label).toBe(59.94);
    expect(fpsInfo(25.0).label).toBe(25);
  });
  it('uses exact NTSC fractions', () => {
    const f = fpsInfo(23.976);
    expect([f.num, f.den, f.base]).toEqual([1001, 24000, 24]);
    const g = fpsInfo(29.97);
    expect([g.num, g.den, g.base]).toEqual([1001, 30000, 30]);
    expect(fpsInfo(25)).toMatchObject({ num: 1, den: 25, base: 25 });
  });
  it('keeps every offered option stable', () => {
    for (const o of TIMELINE_FPS_OPTIONS) expect(fpsInfo(o).label).toBe(o);
  });
});

describe('frame snapping', () => {
  it('snaps seconds to whole frames at 23.976', () => {
    const f = fpsInfo(23.976);
    expect(toFrames(1, f)).toBe(24);
    expect(toFrames(1.001, f)).toBe(24);
    expect(toFrames(10.4, f)).toBe(249); // 10.4 * 23.976 = 249.3
    expect(framesStr(24, f)).toBe('1001/1000s');
    expect(framesStr(1, f)).toBe('1001/24000s');
  });
  it('snaps seconds to whole frames at 29.97', () => {
    const f = fpsInfo(29.97);
    expect(toFrames(1, f)).toBe(30);
    expect(toFrames(0.5, f)).toBe(15);
    const r = framesRat(toFrames(3.3, f), f);
    expect(ratValue(r) * f.fps).toBeCloseTo(Math.round(3.3 * f.fps), 9);
    expect(ratStr(r)).toMatch(/^\d+\/\d+s$/);
  });
  it('writes integer rates and zero compactly', () => {
    expect(framesStr(0, fpsInfo(25))).toBe('0s');
    expect(framesStr(50, fpsInfo(25))).toBe('2s');
    expect(framesStr(3, fpsInfo(25))).toBe('3/25s');
  });
});

describe('pickTimelineFps', () => {
  it('prefers the request, then the most common clip rate, then 25', () => {
    expect(pickTimelineFps(24, [{ fps: 30 }]).label).toBe(24);
    expect(pickTimelineFps(null, [{ fps: 29.97 }, { fps: 29.97 }, { fps: 25 }]).label).toBe(29.97);
    expect(pickTimelineFps(null, [{ fps: 30.0 }, { fps: 25 }, { fps: 25 }]).label).toBe(25);
    expect(pickTimelineFps(null, []).label).toBe(25);
  });
});

describe('timecode', () => {
  it('formats and parses HH:MM:SS:FF', () => {
    expect(framesToTimecode(0, 25)).toBe('00:00:00:00');
    expect(framesToTimecode(25 * 3661 + 7, 25)).toBe('01:01:01:07');
    const f = fpsInfo(25);
    expect(parseTimecode('14:22:10:07', f)).toBe(((14 * 60 + 22) * 60 + 10) * 25 + 7);
    expect(parseTimecode('01:00:00:30', f)).toBeNull();
    expect(parseTimecode('nonsense', f)).toBeNull();
    expect(parseTimecode(null, f)).toBeNull();
  });
  it('adds the source timecode offset at the clip fps', () => {
    const tc = clipTimecode({ fps: 25, start_tc: '01:00:00:00' }, 2.48, fpsInfo(29.97));
    expect(tc).toBe('01:00:02:12');
    expect(clipTimecode({ fps: 29.97, start_tc: null }, 61.5, fpsInfo(25))).toBe('00:01:01:13');
  });
  it('formats SRT times', () => {
    expect(srtTime(0)).toBe('00:00:00,000');
    expect(srtTime(3661.2345)).toBe('01:01:01,235');
  });
});
