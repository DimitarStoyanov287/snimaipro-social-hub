import { describe, expect, it } from 'vitest';
import type { TimelineVideoItem } from '../../web/src/lib/montage/timeline';
import {
  concatListText, FINAL_PROFILE, finalEncodeArgs, HDR_TONEMAP, loudnormApply, normaliseArgs, normaliseFilter, normaliseRanges, parseLoudnorm,
  placeSfx, planJoin, PREVIEW_PROFILE, segmentArgs, segmentAudioFilter, segmentVideoFilter, sfxMixArgs, xfadeArgs, zoomAt, zoomExpr,
} from '../src/stages';

const item = (o: Partial<TimelineVideoItem> & { atMs: number; durMs: number }): TimelineVideoItem => ({
  id: 'v', clipId: 1, srcInMs: 1000, srcOutMs: 1000 + o.durMs - (o.holdMs ?? 0), scale: 1, punch: [], transitionIn: { type: 'cut', durMs: 0 }, ...o,
});
const arg = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const graphOf = (args: string[]) => arg(args, '-filter_complex');

describe('normalise', () => {
  const base = { src: '/s.mp4', startMs: 2000, durMs: 6000, width: 1920, height: 1080, hasAudio: true, hdr: false, profile: FINAL_PROFILE, out: '/n.mkv' };
  it('accurate seek, CFR 30, cover crop to the target, bt709 tags', () => {
    const a = normaliseArgs(base);
    expect(a.slice(a.indexOf('-ss'), a.indexOf('-i') + 2)).toEqual(['-ss', '2.000000', '-t', '6.000000', '-i', '/s.mp4']);
    const vf = arg(a, '-vf');
    expect(vf).toContain('fps=30:round=near');
    expect(vf).toContain('crop=608:1080:656:0');
    expect(vf).toContain('scale=1080:1920');
    expect(vf).not.toContain('zscale');
    expect(vf).not.toContain('lut3d');
    expect(a).toContain('cfr');
    expect(a.join(' ')).toContain('-color_trc bt709');
  });
  it('preview profile crops to 540x960', () => {
    expect(normaliseFilter({ ...base, profile: PREVIEW_PROFILE })).toContain('scale=540:960');
  });
  it('HDR source gets the tonemap chain from the spec, after the scale', () => {
    const vf = normaliseFilter({ ...base, hdr: true });
    expect(vf).toContain(HDR_TONEMAP);
    expect(vf).toContain('tonemap=hable:desat=0');
    expect(vf.indexOf('crop=608')).toBeLessThan(vf.indexOf('zscale'));
    expect(vf.indexOf('scale=1080:1920')).toBeLessThan(vf.indexOf('zscale'));
  });
  it('LUT: tetrahedral lut3d between bt709 RGB conversions, path escaped', () => {
    const vf = normaliseFilter({ ...base, lutFile: '/tmp/a b:c/lut_1.cube' });
    expect(vf).toContain('lut3d=file=/tmp/a b\\:c/lut_1.cube:interp=tetrahedral');
    expect(vf).toContain('in_color_matrix=bt709');
    expect(vf).toContain('out_color_matrix=bt709');
    expect(vf.indexOf('format=gbrp')).toBeLessThan(vf.indexOf('lut3d'));
  });
  it('HDR plus LUT: tonemap first, LUT after it', () => {
    const vf = normaliseFilter({ ...base, hdr: true, lutFile: '/l.cube' });
    expect(vf.indexOf('tonemap')).toBeLessThan(vf.indexOf('lut3d'));
  });
  it('no audio stream means no audio mapping', () => {
    const a = normaliseArgs({ ...base, hasAudio: false });
    expect(a.join(' ')).not.toContain('0:a:0');
    expect(a).not.toContain('pcm_s16le');
  });
});

describe('normaliseRanges', () => {
  it('adds a second of slack on whole seconds and clamps to the clip', () => {
    expect(normaliseRanges([{ srcInMs: 2500, srcOutMs: 6100 }], 60_000)).toEqual([{ startMs: 1000, endMs: 8000 }]);
    expect(normaliseRanges([{ srcInMs: 100, srcOutMs: 59_900 }], 60_000)).toEqual([{ startMs: 0, endMs: 60_000 }]);
  });
  it('merges spans that are close, keeps far ones apart', () => {
    const r = normaliseRanges([{ srcInMs: 40_000, srcOutMs: 45_000 }, { srcInMs: 5000, srcOutMs: 8000 }, { srcInMs: 15_000, srcOutMs: 17_000 }], 120_000);
    expect(r).toEqual([{ startMs: 4000, endMs: 18_000 }, { startMs: 39_000, endMs: 46_000 }]);
  });
});

describe('zoom and punch windows', () => {
  const punch = [{ atMs: 900, durMs: 1200, scale: 1.12 }];
  it('no zoom at scale 1 and no punch', () => {
    expect(zoomExpr(1, [])).toBeNull();
    expect(segmentVideoFilter(item({ atMs: 0, durMs: 3000 }), FINAL_PROFILE)).not.toContain('scale=');
  });
  it('a constant scale is a plain scale plus crop', () => {
    const f = segmentVideoFilter(item({ atMs: 0, durMs: 3000, scale: 1.08 }), FINAL_PROFILE);
    expect(f).toContain('scale=1166:2072:flags=bicubic');
    expect(f).toContain('crop=1080:1920');
    expect(f).not.toContain('eval=frame');
  });
  it('punch windows use a per frame scale expression', () => {
    const f = segmentVideoFilter(item({ atMs: 0, durMs: 3000, punch }), FINAL_PROFILE);
    expect(f).toContain('eval=frame');
    expect(f).toContain('crop=1080:1920');
    expect(f).toContain('(2.1-t)/0.15');
    expect(f).toContain('(t-0.9)/0.1');
  });
  it('the expression evaluates like zoomAt: base outside, peak inside, eased edges', () => {
    const expr = zoomExpr(1, punch) as string;
    const clip = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
    const ev = (t: number) => new Function('t', 'clip', 'min', `return ${expr};`)(t, clip, Math.min) as number;
    for (const t of [0, 0.5, 0.9, 0.95, 1.0, 1.5, 1.95, 2.05, 2.1, 3]) expect(ev(t)).toBeCloseTo(zoomAt(1, punch, t), 9);
    expect(zoomAt(1, punch, 0.5)).toBe(1);
    expect(zoomAt(1, punch, 1.5)).toBeCloseTo(1.12, 9);
    expect(zoomAt(1, punch, 0.95)).toBeGreaterThan(1);
    expect(zoomAt(1, punch, 0.95)).toBeLessThan(1.12);
    expect(zoomAt(1, punch, 2.5)).toBe(1);
  });
  it('a window at the start of the item has no ramp in', () => {
    const p = [{ atMs: 0, durMs: 600, scale: 1.12 }];
    expect(zoomAt(1, p, 0)).toBeCloseTo(1.12, 9);
    expect(zoomAt(1, p, 0.2)).toBeCloseTo(1.12, 9);
    expect(zoomAt(1, p, 0.6)).toBe(1);
    expect(zoomExpr(1, p)).not.toContain('(t-');
  });
  it('punches rise from the item base scale and ignore windows below it', () => {
    expect(zoomAt(1.08, [{ atMs: 0, durMs: 600, scale: 1.12 }], 0.1)).toBeCloseTo(1.12, 9);
    expect(zoomExpr(1.12, [{ atMs: 0, durMs: 600, scale: 1.12 }])).toBe('1.12');
  });
  it('several windows add up', () => {
    const two = [{ atMs: 0, durMs: 600, scale: 1.12 }, { atMs: 2000, durMs: 600, scale: 1.12 }];
    expect(zoomAt(1, two, 0.3)).toBeCloseTo(1.12, 9);
    expect(zoomAt(1, two, 2.3)).toBeCloseTo(1.12, 9);
    expect(zoomAt(1, two, 1.2)).toBe(1);
  });
});

describe('segment: hold (pause) and exact length', () => {
  it('pads the video with cloned frames and trims to the item length in frames', () => {
    const it = item({ atMs: 0, durMs: 3400, holdMs: 400 });
    const f = segmentVideoFilter(it, FINAL_PROFILE);
    // 400 ms = 12 frames of hold, plus 4 frames of safety; 3400 ms = 102 frames
    expect(f).toContain('tpad=stop_mode=clone:stop=16');
    expect(f).toContain('trim=end_frame=102');
  });
  it('reads only the source span, the hold is silence', () => {
    const it = item({ atMs: 0, durMs: 3400, holdMs: 400, srcInMs: 5000, srcOutMs: 8000 });
    const a = segmentArgs({ item: it, pieceFile: '/n.mkv', pieceStartMs: 4000, pieceHasAudio: true, profile: FINAL_PROFILE, voiceGainDb: 0, out: '/s.mkv' });
    expect(a.slice(a.indexOf('-ss'), a.indexOf('-i') + 2)).toEqual(['-ss', '1.000000', '-t', '3.000000', '-i', '/n.mkv']);
    const g = graphOf(a);
    expect(g).toContain('apad=whole_dur=3.400000,atrim=end=3.400000');
    expect(arg(a, '-t')).toBe('3.000000'); // input -t, the output one comes last
    expect(a[a.lastIndexOf('-t') + 1]).toBe('3.400000');
  });
  it('voice chain from the spec; a clip without audio gets silence of the item length', () => {
    const it = item({ atMs: 0, durMs: 2000 });
    expect(segmentAudioFilter(it, true, 0)).toContain('highpass=f=80,afftdn=nf=-25,acompressor=threshold=-18dB:ratio=3:attack=5:release=120');
    expect(segmentAudioFilter(it, true, -3)).toContain('volume=-3dB');
    expect(segmentAudioFilter(it, false, 0)).toContain('anullsrc=r=48000:cl=stereo:d=2.000000');
  });
});

describe('join: runs and xfade offsets', () => {
  const fade = { type: 'fade' as const, durMs: 200 };
  const whip = { type: 'whip' as const, durMs: 267 };
  // item 0: 0..3000; item 1 (cut) 3000..5000; item 2 (fade 200) 4800..8000; item 3 (whip 267) 7733..10000; item 4 (cut) 10000..
  const video = [
    item({ atMs: 0, durMs: 3000 }),
    item({ atMs: 3000, durMs: 2000 }),
    item({ atMs: 4800, durMs: 3200, transitionIn: fade }),
    item({ atMs: 7733, durMs: 2267, transitionIn: whip }),
    item({ atMs: 10000, durMs: 1500, transitionIn: { type: 'punch', durMs: 0 } }),
  ];
  const plan = planJoin(video);
  it('cuts and punches stay inside a run, fades and whips start a new one', () => {
    expect(plan.runs).toEqual([[0, 1], [2], [3, 4]]);
  });
  it('xfade offset = atMs of the first item of the new run, across several transitions', () => {
    expect(plan.xfades).toEqual([
      { type: 'fade', xfade: 'fade', durMs: 200, offsetMs: 4800 },
      { type: 'whip', xfade: 'slideleft', durMs: 267, offsetMs: 7733 },
    ]);
    // the result so far when xfade k starts: end of the previous run, i.e. offset + duration
    expect(plan.xfades[0].offsetMs + 200).toBe(video[1].atMs + video[1].durMs);
    expect(plan.xfades[1].offsetMs + 267).toBe(video[2].atMs + video[2].durMs);
  });
  it('the arguments carry the offset and duration in seconds, acrossfade with the same duration', () => {
    const g = graphOf(xfadeArgs('/a.mkv', '/b.mkv', plan.xfades[1], '/o.mkv'));
    expect(g).toContain('xfade=transition=slideleft:duration=0.267000:offset=7.733000');
    expect(g).toContain('acrossfade=d=0.267000');
  });
  it('no transitions means one run and no xfade', () => {
    const p = planJoin([item({ atMs: 0, durMs: 1000 }), item({ atMs: 1000, durMs: 1000 })]);
    expect(p.runs).toEqual([[0, 1]]);
    expect(p.xfades).toEqual([]);
  });
  it('a zero length fade counts as a cut', () => {
    expect(planJoin([item({ atMs: 0, durMs: 1000 }), item({ atMs: 1000, durMs: 1000, transitionIn: { type: 'fade', durMs: 0 } })]).runs).toEqual([[0, 1]]);
  });
  it('concat list quotes file names', () => {
    expect(concatListText(["/t/it's.mkv", '/t/b.mkv'])).toBe("ffconcat version 1.0\nfile '/t/it'\\''s.mkv'\nfile '/t/b.mkv'\n");
  });
});

describe('sfx mix', () => {
  it('delays each effect to its time with its gain and mixes without normalising', () => {
    const a = sfxMixArgs('/j.mkv', [{ file: '/w.wav', atMs: 3200, gainDb: -8 }, { file: '/x.wav', atMs: 9000, gainDb: -6 }], '/m.wav');
    const g = graphOf(a);
    expect(g).toContain('volume=-8dB,adelay=3200|3200[s1]');
    expect(g).toContain('volume=-6dB,adelay=9000|9000[s2]');
    expect(g).toContain('amix=inputs=3:normalize=0:duration=first');
  });
  it('placeSfx drops names without a file and matches case-insensitively', () => {
    const r = placeSfx({ audio: { voiceGainDb: 0, music: null, sfx: [{ name: 'whoosh', atMs: 1, gainDb: -8 }, { name: 'удар', atMs: 2, gainDb: -6 }] } }, new Map([['whoosh', '/w.wav']]));
    expect(r.placed).toEqual([{ file: '/w.wav', atMs: 1, gainDb: -8 }]);
    expect(r.missing).toBe(1);
  });
});

describe('loudnorm and final encode', () => {
  const json = `[Parsed_loudnorm_0 @ 0x1] \n{\n\t"input_i" : "-23.45",\n\t"input_tp" : "-5.10",\n\t"input_lra" : "3.20",\n\t"input_thresh" : "-33.80",\n\t"output_i" : "-14.5",\n\t"output_tp" : "-1.6",\n\t"output_lra" : "2.0",\n\t"output_thresh" : "-24.7",\n\t"normalization_type" : "dynamic",\n\t"target_offset" : "0.12"\n}\n`;
  it('parses the pass 1 block', () => {
    expect(parseLoudnorm(`some log\n${json}`)).toEqual({ input_i: -23.45, input_tp: -5.1, input_lra: 3.2, input_thresh: -33.8, target_offset: 0.12 });
  });
  it('silence (-inf) or garbage gives null', () => {
    expect(parseLoudnorm(json.replace('-23.45', '-inf'))).toBeNull();
    expect(parseLoudnorm('nothing')).toBeNull();
  });
  it('pass 2 is linear with the measured values and ends at 48 kHz', () => {
    const f = loudnormApply({ input_i: -23.45, input_tp: -5.1, input_lra: 3.2, input_thresh: -33.8, target_offset: 0.12 });
    expect(f).toBe('loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=-23.45:measured_TP=-5.1:measured_LRA=3.2:measured_thresh=-33.8:offset=0.12:linear=true,aresample=48000,aformat=channel_layouts=stereo');
    expect(loudnormApply(null)).toBe('aresample=48000,aformat=channel_layouts=stereo');
  });
  const L = { input_i: -20, input_tp: -3, input_lra: 2, input_thresh: -30, target_offset: 0 };
  it('final: 1080x1920 High CRF 18 medium, AAC 192k 48 kHz, bt709, faststart, exact length', () => {
    const a = finalEncodeArgs({ joined: '/j.mkv', audio: '/m.wav', tracks: ['/c.ffconcat', '/t.ffconcat'], loudness: L, profile: FINAL_PROFILE, durationFrames: 840, out: '/o.mp4' });
    const s = a.join(' ');
    for (const p of ['-profile:v high', '-preset medium', '-crf 18', '-b:a 192k', '-ar 48000', '-colorspace bt709', '-color_primaries bt709', '-color_trc bt709', '+faststart']) expect(s).toContain(p);
    expect(a[a.lastIndexOf('-t') + 1]).toBe('28.000000');
    const g = graphOf(a);
    expect(g).toContain('[1:a]loudnorm=');
    expect(g).toContain('[b0][t0]overlay=0:0');
    expect(g).toContain('[b1][t1]overlay=0:0');
    expect(g).not.toContain('scale=1080:1920'); // tracks already have the final size
  });
  it('preview: 540x960 CRF 28 veryfast AAC 96k, tracks scaled down, audio from the joined file when there is no mix', () => {
    const a = finalEncodeArgs({ joined: '/j.mkv', audio: null, tracks: ['/c.ffconcat'], loudness: null, profile: PREVIEW_PROFILE, durationFrames: 30, out: '/o.mp4' });
    const s = a.join(' ');
    for (const p of ['-preset veryfast', '-crf 28', '-b:a 96k']) expect(s).toContain(p);
    const g = graphOf(a);
    expect(g).toContain('[1:v:0]scale=540:960');
    expect(g).toContain('[0:a]aresample=48000');
  });
  it('no tracks means no overlay', () => {
    const a = finalEncodeArgs({ joined: '/j.mkv', audio: null, tracks: [], loudness: L, profile: FINAL_PROFILE, durationFrames: 30, out: '/o.mp4' });
    expect(graphOf(a)).not.toContain('overlay');
  });
});
