import { describe, expect, it } from 'vitest';
import type { EditClip, EditSegment, EditTake } from '../../types/db';
import { parseScriptDoc } from './scriptdoc';
import { buildTimeline, framesToMs, isTimelineV1, msToFrames, timelineDurationMs } from './timeline';
import type { VariantItem } from './variants';
import { words } from './testData';

const clip = (id: number, dur = 40): EditClip => ({
  id, job_id: 'j', drive_file_id: `f${id}`, name: `c${id}.mp4`, duration_s: dur, fps: 30, width: 1080, height: 1920,
  start_tc: null, has_audio: true, sort_order: id,
});
const clips = [clip(1), clip(2)];

/** One take per line: the words of `text` start at `start` seconds of clip 1 (0.3 s per word, 0.05 s gaps). */
function setup(texts: string[], script: string, start = 2, gap = 5) {
  const segments: EditSegment[] = [];
  const takes: EditTake[] = [];
  const items: VariantItem[] = [];
  texts.forEach((text, i) => {
    const s = start + i * gap;
    const w = words(text, s);
    segments.push({ id: i + 1, job_id: 'j', clip_id: 1, idx: i, start_s: w[0].s, end_s: w[w.length - 1].e, text, words: w });
    takes.push({
      id: i + 1, job_id: 'j', line_idx: i, clip_id: 1, start_s: w[0].s, end_s: w[w.length - 1].e, text, similarity: 0.9, fillers: 0,
      restarts: 0, words_per_sec: 3, score: 0.8, rank: 1, chosen: true,
    });
    items.push({ line_idx: i, take_id: i + 1, clip_id: 1, in_s: w[0].s, out_s: w[w.length - 1].e });
  });
  return { job: { script }, segments, takes, items };
}

const L = ['Колко струва камера за един ден', 'В snimai.pro я наемаш от колега', 'Линк в профила'];
const frameGrid = (ms: number) => framesToMs(msToFrames(ms)) === ms;

describe('buildTimeline basics', () => {
  const s = setup(L, 'МИТКО: Колко струва камера за един ден\nМИТКО: В snimai.pro я наемаш от колега\nМИТКО: Линк в профила');
  const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items);

  it('is a v1 timeline at 30 fps, 1080x1920', () => {
    expect(isTimelineV1(t)).toBe(true);
    expect([t.version, t.fps, t.width, t.height]).toEqual([1, 30, 1080, 1920]);
  });
  it('lays items back to back with handles and snaps everything to frames', () => {
    expect(t.video).toHaveLength(3);
    let at = 0;
    for (const v of t.video) {
      expect(v.atMs).toBe(at);
      expect(msToFrames(v.durMs)).toBe(msToFrames(v.srcOutMs) - msToFrames(v.srcInMs));
      for (const x of [v.atMs, v.durMs, v.srcInMs, v.srcOutMs]) expect(frameGrid(x)).toBe(true);
      at += v.durMs;
    }
    expect(t.durationMs).toBe(at);
    expect(timelineDurationMs(t)).toBe(at);
    // first item: take 2.0..3.6 s -> with 0.12 s handles
    const first = s.items[0];
    expect(t.video[0].srcInMs).toBeCloseTo((first.in_s - 0.12) * 1000, -2);
  });
  it('has no transition, pause or sfx by default and the brand LUT is unset', () => {
    expect(t.video.every((v) => v.transitionIn.type === 'cut' && v.transitionIn.durMs === 0 && !v.holdMs)).toBe(true);
    expect(t.audio).toEqual({ voiceGainDb: 0, sfx: [], music: null });
    expect(t.grade.lut).toBeNull();
  });
  it('makes captions inside the timeline from the word timings', () => {
    const caps = t.overlays.filter((o) => o.kind === 'caption');
    expect(caps.length).toBeGreaterThan(2);
    expect(caps.every((c) => c.style === 'A' && c.atMs >= 0 && c.atMs + c.durMs <= t.durationMs)).toBe(true);
    expect(caps[0].atMs).toBeGreaterThanOrEqual(t.video[0].atMs);
  });
});

describe('transitions', () => {
  const script = 'А: Първо [преход: x]\nА: едно\n[преход: fade]\nА: две\n[преход: whip]\n[звук: удар]\nА: три\n[преход: punch]\nА: четири';
  const s = setup(['едно две три четири пет', 'едно две три четири пет', 'едно две три четири пет', 'едно две три четири пет', 'едно две три четири пет'], script);
  const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items, { sfxNames: ['whoosh', 'удар'] });

  it('overlaps the incoming item by the transition length and shortens the total', () => {
    const sum = t.video.reduce((n, v) => n + v.durMs, 0);
    expect(t.video.map((v) => v.transitionIn.type)).toEqual(['cut', 'cut', 'fade', 'whip', 'punch']);
    // 200 ms = 6 frames; 250 ms = 7.5 frames, rounded to 8 frames = 267 ms
    expect(t.video.map((v) => v.transitionIn.durMs)).toEqual([0, 0, 200, 267, 0]);
    expect(Math.abs(t.durationMs - (sum - 200 - 267))).toBeLessThanOrEqual(1);
  });
  it('xfade offsets accumulate across several transitions', () => {
    // offset of item i = atMs(i) = end of previous item minus the overlap
    for (let i = 1; i < t.video.length; i++) {
      const prev = t.video[i - 1];
      expect(t.video[i].atMs).toBe(prev.atMs + prev.durMs - t.video[i].transitionIn.durMs);
    }
  });
  it('adds a punch window at the start of a punch transition item', () => {
    const last = t.video[4];
    expect(last.punch[0]).toMatchObject({ atMs: 0, scale: 1.12 });
    expect(last.punch[0].durMs).toBe(600);
  });
  it('keeps the explicit sfx and does not add the automatic whoosh on the same boundary', () => {
    expect(t.audio.sfx).toHaveLength(1);
    expect(t.audio.sfx[0]).toMatchObject({ name: 'удар', gainDb: -6 });
    expect(t.audio.sfx[0].atMs).toBe(framesToMs(msToFrames(t.video[3].atMs) - 3));
  });
  it('adds the automatic whoosh at -8 dB on a whip only if that asset exists', () => {
    const s2 = setup(['едно две три четири пет', 'едно две три четири пет'], 'А: едно\n[преход: whip]\nА: две');
    const withAsset = buildTimeline(s2.job, clips, s2.segments, s2.takes, s2.items, { sfxNames: ['Whoosh'] });
    expect(withAsset.audio.sfx).toEqual([{ name: 'whoosh', atMs: framesToMs(msToFrames(withAsset.video[1].atMs) - 3), gainDb: -8 }]);
    const without = buildTimeline(s2.job, clips, s2.segments, s2.takes, s2.items, {});
    expect(without.audio.sfx).toEqual([]);
  });
  it('clamps a transition to half of the shorter neighbour', () => {
    const s3 = setup(['едно'], 'А: едно\n[преход: fade]\nА: две');
    const items = [
      { line_idx: 0, take_id: 1, clip_id: 1, in_s: 5, out_s: 5.05 },
      { line_idx: 1, take_id: 1, clip_id: 1, in_s: 8, out_s: 12 },
    ];
    const tl = buildTimeline(s3.job, clips, s3.segments, s3.takes, items);
    const a = tl.video[0];
    expect(tl.video[1].transitionIn.durMs).toBeLessThanOrEqual(Math.floor(a.durMs / 2) + 1);
    expect(tl.video[1].atMs).toBe(a.atMs + a.durMs - tl.video[1].transitionIn.durMs);
  });
  it('never lets two consecutive transitions overlap each other inside one item', () => {
    const s4 = setup(['едно', 'едно', 'едно'], 'А: едно\n[преход: fade]\nА: две\n[преход: fade]\nА: три');
    const items = [
      { line_idx: 0, take_id: 1, clip_id: 1, in_s: 5, out_s: 6 },
      { line_idx: 1, take_id: 2, clip_id: 1, in_s: 8, out_s: 8.05 },
      { line_idx: 2, take_id: 3, clip_id: 1, in_s: 12, out_s: 13 },
    ];
    const tl = buildTimeline(s4.job, clips, s4.segments, s4.takes, items);
    const mid = tl.video[1];
    expect(tl.video[1].transitionIn.durMs + tl.video[2].transitionIn.durMs).toBeLessThanOrEqual(mid.durMs);
  });
});

describe('pause', () => {
  const s = setup(['едно две три', 'четири пет шест'], 'А: едно две три\n[пауза 0.4]\nА: четири пет шест');
  const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items);
  it('holds the last frame of the previous item', () => {
    expect(t.video[0].holdMs).toBe(400);
    expect(msToFrames(t.video[0].durMs)).toBe(msToFrames(t.video[0].srcOutMs) - msToFrames(t.video[0].srcInMs) + 12);
    expect(t.video[1].atMs).toBe(t.video[0].durMs);
  });
  it('shifts later captions by the pause', () => {
    const noPause = setup(['едно две три', 'четири пет шест'], 'А: едно две три\nА: четири пет шест');
    const t0 = buildTimeline(noPause.job, clips, noPause.segments, noPause.takes, noPause.items);
    expect(Math.abs(t.video[1].atMs - t0.video[1].atMs - 400)).toBeLessThanOrEqual(1);
    expect(Math.abs(t.durationMs - t0.durationMs - 400)).toBeLessThanOrEqual(1);
  });
});

describe('zoom', () => {
  const texts = ['един два три четири', 'един два три четири', 'един два три четири', 'един два три четири'];
  it('alternates 1.00 / 1.08 on consecutive items within a scene and restarts per scene', () => {
    const s = setup(texts, '# Сцена 1\nА: един два три четири\nА: един два три четири\nА: един два три четири\n# Сцена 2\nА: един два три четири');
    const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items);
    expect(t.video.map((v) => v.scale)).toEqual([1, 1.08, 1, 1]);
  });
  it('uses 1.12 for a [зуум] line the whole item', () => {
    const s = setup(texts, 'А: един два три четири\nА: един два три четири [зуум]\nА: един два три четири\nА: един два три четири');
    const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items);
    expect(t.video.map((v) => v.scale)).toEqual([1, 1.12, 1, 1.08]);
  });
  it('turns the automatic alternation off with зуум: не but still honours [зуум]', () => {
    const s = setup(texts, '---\nзуум: не\n---\nА: един два три четири\nА: един два три четири\nА: един два три четири [зуум]\nА: един два три четири');
    const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items);
    expect(t.video.map((v) => v.scale)).toEqual([1, 1, 1.12, 1]);
  });
});

describe('emphasis punches', () => {
  const text = 'Колко струва камера за един снимачен ден';
  const s = setup([text], 'МИТКО: Колко струва **камера** за един снимачен ден');
  const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items);
  it('starts at the word and ends with its caption cue, at least 600 ms', () => {
    expect(t.video[0].punch).toHaveLength(1);
    const p = t.video[0].punch[0];
    expect(p.scale).toBe(1.12);
    expect(p.durMs).toBeGreaterThanOrEqual(600);
    // word 3 starts 2 * 0.35 s into the take; the item starts 0.12 s earlier (handle)
    const wordStartInItem = (2 * 0.35 + 0.12) * 1000;
    expect(Math.abs(p.atMs - wordStartInItem)).toBeLessThanOrEqual(34);
    expect(p.atMs + p.durMs).toBeLessThanOrEqual(t.video[0].durMs);
  });
  it('maps indices by word match when the transcript has another word count', () => {
    const spoken = 'Колко струва ъъ камера за един снимачен ден'; // an extra word in the transcript
    const s2 = setup([spoken], 'МИТКО: Колко струва **камера** за един снимачен ден');
    const t2 = buildTimeline(s2.job, clips, s2.segments, s2.takes, s2.items);
    const wordStartInItem = (3 * 0.35 + 0.12) * 1000;
    expect(Math.abs(t2.video[0].punch[0].atMs - wordStartInItem)).toBeLessThanOrEqual(34);
  });
  it('adds no emphasis punch on an item that is already at 1.12', () => {
    const s3 = setup([text], 'МИТКО: Колко струва **камера** за един снимачен ден [зуум]');
    expect(buildTimeline(s3.job, clips, s3.segments, s3.takes, s3.items).video[0].punch).toEqual([]);
  });
  it('merges overlapping windows of neighbouring emphasised words', () => {
    const s4 = setup([text], 'МИТКО: Колко **струва** **камера** за един снимачен ден');
    expect(buildTimeline(s4.job, clips, s4.segments, s4.takes, s4.items).video[0].punch).toHaveLength(1);
  });
});

describe('text overlays, CTA, grade', () => {
  it('makes a text overlay for the line it is attached to, over the whole item', () => {
    const s = setup(['едно две три', 'четири пет шест'], 'А: едно две три\n[текст: 3000 евро?]\nА: четири пет шест');
    const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items, { style: 'B' });
    const txt = t.overlays.filter((o) => o.kind === 'text');
    expect(txt).toEqual([{ kind: 'text', atMs: t.video[1].atMs, durMs: t.video[1].durMs, text: '3000 евро?', style: 'B' }]);
  });
  it('uses the front matter LUT when it exists, else the default', () => {
    const s = setup(['едно две три'], '---\nлут: studio-cool\n---\nА: едно две три');
    expect(buildTimeline(s.job, clips, s.segments, s.takes, s.items, { defaultLut: 'snimai-warm' }).grade.lut).toBe('studio-cool');
    expect(buildTimeline(s.job, clips, s.segments, s.takes, s.items, { defaultLut: 'snimai-warm', lutNames: ['snimai-warm'] }).grade.lut).toBe('snimai-warm');
    const plain = setup(['едно две три'], 'едно две три');
    expect(buildTimeline(plain.job, clips, plain.segments, plain.takes, plain.items, { defaultLut: 'snimai-warm' }).grade.lut).toBe('snimai-warm');
  });
  it('takes the style from the front matter unless the variant gives one', () => {
    const s = setup(['едно две три'], '---\nстил: B\n---\nА: едно две три');
    expect(buildTimeline(s.job, clips, s.segments, s.takes, s.items).overlays[0].style).toBe('B');
    expect(buildTimeline(s.job, clips, s.segments, s.takes, s.items, { style: 'A' }).overlays[0].style).toBe('A');
  });
  it('prefers job.script_doc over parsing the script', () => {
    const s = setup(['едно две три'], 'едно две три');
    const doc = parseScriptDoc('А: едно две три [зуум]');
    const t = buildTimeline({ ...s.job, script_doc: doc }, clips, s.segments, s.takes, s.items);
    expect(t.video[0].scale).toBe(1.12);
  });
  it('skips items of missing clips and gives an empty timeline for nothing', () => {
    const s = setup(['едно две три'], 'А: едно две три');
    const t = buildTimeline(s.job, [], s.segments, s.takes, s.items);
    expect(t.video).toEqual([]);
    expect(t.durationMs).toBe(0);
    expect(t.overlays).toEqual([]);
  });
});

describe('spoken markers in captions', () => {
  it('leaves "пазим", "не става", "стоп отново" and the slate out of the captions', () => {
    const text = 'сцена три дубъл две Колко струва камера за един ден пазим';
    const s = setup([text], 'А: Колко струва камера за един ден');
    const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items);
    const all = t.overlays.filter((o) => o.kind === 'caption').map((o) => o.text).join(' ').toLowerCase();
    expect(all).not.toContain('пазим');
    expect(all).not.toContain('сцена');
    expect(all).not.toContain('дубъл');
    expect(all).toContain('колко');
    expect(all).toContain('ден');
  });
  it('removes "стоп, отново" and "не става" at the edges only', () => {
    const s = setup(['Това не става да го правим стоп, отново'], 'А: Това не става да го правим');
    const t = buildTimeline(s.job, clips, s.segments, s.takes, s.items);
    const all = t.overlays.filter((o) => o.kind === 'caption').map((o) => o.text).join(' ').toLowerCase();
    expect(all).toContain('не става');
    expect(all).not.toContain('стоп');
  });
});
