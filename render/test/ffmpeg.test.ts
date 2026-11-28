import { describe, expect, it } from 'vitest';
import { buildCut } from '../../web/src/lib/montage/cut';
import { fpsInfo } from '../../web/src/lib/montage/timecode';
import { buildFfmpegArgs, coverCrop, itemTrim, parseProbe, type SourceInfo } from '../src/ffmpeg';
import type { EditClip, EditTake } from '../src/types';

const clip = (id: number, dur: number, w = 1920, h = 1080): EditClip => ({
  id, job_id: 'j', drive_file_id: `f${id}`, name: `c${id}.mp4`, duration_s: dur, fps: 25, width: w, height: h, start_tc: null, has_audio: true, sort_order: id,
});
const tk = (id: number, line: number, clipId: number, s: number, e: number): EditTake => ({
  id, job_id: 'j', line_idx: line, clip_id: clipId, start_s: s, end_s: e, text: 't', similarity: 1, fillers: 0, restarts: 0, words_per_sec: 3, score: 1, rank: 1, chosen: true,
});

describe('coverCrop', () => {
  it('16:9 1080p: scale to height, crop the middle', () => {
    expect(coverCrop(1920, 1080)).toEqual({ scaleW: 1707, scaleH: 960, cropX: 583, cropY: 0 });
  });
  it('9:16 1080x1920: exact half, no crop offset', () => {
    expect(coverCrop(1080, 1920)).toEqual({ scaleW: 540, scaleH: 960, cropX: 0, cropY: 0 });
  });
  it('4K 16:9', () => {
    const c = coverCrop(3840, 2160);
    expect(c.scaleH).toBe(960);
    expect(c.scaleW).toBeGreaterThanOrEqual(1707);
    expect(c.cropX).toBe(Math.floor((c.scaleW - 540) / 2));
  });
  it('4K portrait', () => {
    expect(coverCrop(2160, 3840)).toEqual({ scaleW: 540, scaleH: 960, cropX: 0, cropY: 0 });
  });
  it('4:3 and square cover the frame and never leave a gap', () => {
    for (const [w, h] of [[1440, 1080], [1080, 1080], [720, 1280], [4096, 2160]]) {
      const c = coverCrop(w, h);
      expect(c.scaleW).toBeGreaterThanOrEqual(540);
      expect(c.scaleH).toBeGreaterThanOrEqual(960);
      expect(c.cropX + 540).toBeLessThanOrEqual(c.scaleW);
      expect(c.cropY + 960).toBeLessThanOrEqual(c.scaleH);
    }
  });
});

describe('trim with handles and clamping', () => {
  const fps = fpsInfo(25);
  it('adds 0.12 s handles on both sides', () => {
    const plan = buildCut([clip(1, 20)], [tk(1, 0, 1, 5, 8)], fps);
    const t = itemTrim(plan.items[0], fps);
    expect(t.startS).toBeCloseTo(4.88, 6);
    expect(t.durS).toBeCloseTo(3.24, 6);
  });
  it('clamps at the clip start', () => {
    const plan = buildCut([clip(1, 20)], [tk(1, 0, 1, 0.05, 2)], fps);
    const t = itemTrim(plan.items[0], fps);
    expect(t.startS).toBe(0);
    expect(t.durS).toBeCloseTo(2.12, 6);
  });
  it('clamps at the clip end', () => {
    const plan = buildCut([clip(1, 10)], [tk(1, 0, 1, 8, 9.98)], fps);
    const t = itemTrim(plan.items[0], fps);
    expect(t.startS + t.durS).toBeLessThanOrEqual(10 + 1e-9);
  });
});

describe('buildFfmpegArgs', () => {
  const fps = fpsInfo(25);
  const clips = [clip(1, 20), clip(2, 12, 1080, 1920), clip(3, 8, 3840, 2160)];
  const plan = buildCut(clips, [tk(1, 0, 1, 5, 8), tk(2, 1, 2, 2, 4), tk(3, 2, 3, 1, 3)], fps);
  const src = (c: EditClip, audio = true): SourceInfo => ({ file: `/t/clip_${c.id}.mp4`, width: c.width!, height: c.height!, hasAudio: audio });
  const sources = new Map([[1, src(clips[0])], [2, src(clips[1])], [3, src(clips[2], false)]]);
  const args = buildFfmpegArgs({ items: plan.items, sources, fps, totalFrames: plan.totalFrames, captionList: '/t/captions.ffconcat', output: '/t/out.mp4' });
  const joined = args.join(' ');
  const graph = args[args.indexOf('-filter_complex') + 1];

  it('one accurate seek input per item, then the caption track', () => {
    const ss = args.map((a, i) => (a === '-ss' ? args[i + 1] : null)).filter(Boolean);
    expect(ss).toEqual(['4.88', '1.88', '0.88']);
    expect(joined).toContain('-ss 4.88 -t 3.24 -i /t/clip_1.mp4');
    expect(joined).toContain('-f concat -safe 0 -i /t/captions.ffconcat');
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
  });

  it('crop math per source and constant frame rate', () => {
    expect(graph).toContain('[0:v:0]scale=1707:960');
    expect(graph).toContain('crop=540:960:583:0');
    expect(graph).toContain('[1:v:0]scale=540:960');
    expect(graph).toContain('fps=25/1');
  });

  it('clip without audio gets silence of the item length', () => {
    expect(graph).toContain('anullsrc=r=48000:cl=stereo:d=2.24');
    expect(graph).toContain('[0:a:0]aresample');
  });

  it('concat, overlay, loudnorm and encoder settings', () => {
    expect(graph).toContain('concat=n=3:v=1:a=1[vc][ac]');
    expect(graph).toContain('[vc][cap]overlay=0:0');
    expect(graph).toContain('loudnorm=I=-14:TP=-1.5:LRA=11');
    for (const p of ['libx264', '-crf 28', '-preset veryfast', '-b:a 96k', '+faststart']) expect(joined).toContain(p);
    expect(args[args.indexOf('-t', args.indexOf('-movflags')) + 1]).toBe(String(plan.totalFrames / 25));
  });

  it('frame exact trims per item', () => {
    for (const it of plan.items) expect(graph).toContain(`trim=end_frame=${it.durFrames}`);
  });

  it('no caption list means no overlay', () => {
    const a = buildFfmpegArgs({ items: plan.items, sources, fps, totalFrames: plan.totalFrames, output: '/t/o.mp4' });
    expect(a.join(' ')).not.toContain('overlay');
    expect(a[a.indexOf('-map') + 1]).toBe('[vc]');
  });

  it('NTSC frame rate is passed as a rational', () => {
    const f = fpsInfo(29.97);
    const p = buildCut(clips, [tk(1, 0, 1, 5, 8)], f);
    const a = buildFfmpegArgs({ items: p.items, sources, fps: f, totalFrames: p.totalFrames, output: 'o' });
    expect(a.join(' ')).toContain('fps=30000/1001');
  });

  it('empty and missing source fail with a user message', () => {
    expect(() => buildFfmpegArgs({ items: [], sources, fps, totalFrames: 0, output: 'o' })).toThrow();
    expect(() => buildFfmpegArgs({ items: plan.items, sources: new Map(), fps, totalFrames: 1, output: 'o' })).toThrow();
  });
});

describe('parseProbe', () => {
  it('swaps width and height for rotated phone clips and detects audio', () => {
    const r = parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }, { codec_type: 'audio' }], format: { duration: '3.5' } }));
    expect(r).toEqual({ width: 1080, height: 1920, hasAudio: true, durationS: 3.5 });
  });
  it('no audio stream', () => {
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', width: 10, height: 20 }] })).hasAudio).toBe(false);
  });
  it('no video throws', () => {
    expect(() => parseProbe(JSON.stringify({ streams: [{ codec_type: 'audio' }] }))).toThrow();
  });
});
