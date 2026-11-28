// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildCut, cutSubtitleGroups, takeRange } from './cut';
import { buildCutFcpxml, buildAllClipsFcpxml, xmlAttr } from './fcpxml';
import { buildSrt } from './srt';
import { fpsInfo, parseTimecode } from './timecode';
import { clipA, clipB, segments, takes } from './testData';
import { buildExports, safeName } from './exports';

const parse = (xml: string) => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  return doc;
};
/** "N/Ds" or "Ns" to seconds. */
const secs = (t: string) => {
  const m = t.match(/^(\d+)(?:\/(\d+))?s$/);
  expect(m, t).not.toBeNull();
  return Number(m![1]) / Number(m![2] ?? 1);
};
const lines = ['Здравей, това е <тест> с "кавички" & знаци.', 'Трети ред & още'];

describe('xmlAttr', () => {
  it('escapes special characters and collapses whitespace', () => {
    expect(xmlAttr('a & b < c > "d" \'e\'\n  f')).toBe('a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos; f');
    expect(xmlAttr('x\u0001y')).toBe('xy');
  });
});

describe('takeRange', () => {
  const f = fpsInfo(29.97);
  it('adds 0.12 s handles and snaps to frames', () => {
    const r = takeRange({ start_s: 5, end_s: 8 }, 20, f);
    expect(r.inFrames).toBe(Math.round((5 - 0.12) * f.fps));
    expect(r.durFrames).toBe(Math.round((8.12) * f.fps) - r.inFrames);
  });
  it('clamps handles at the clip bounds', () => {
    const start = takeRange({ start_s: 0.05, end_s: 3 }, 20, f);
    expect(start.inFrames).toBe(0);
    const end = takeRange({ start_s: 15, end_s: 19.99 }, 20, f);
    expect(end.inFrames + end.durFrames).toBeLessThanOrEqual(Math.floor(20 * f.fps));
    const over = takeRange({ start_s: 15, end_s: 25 }, 20, f);
    expect(over.inFrames + over.durFrames).toBe(Math.floor(20 * f.fps));
  });
  it('never returns an empty range', () => {
    expect(takeRange({ start_s: 30, end_s: 31 }, 20, f).durFrames).toBeGreaterThanOrEqual(1);
  });
});

describe('cut timeline', () => {
  const fps = fpsInfo(29.97);
  const plan = buildCut([clipA, clipB], takes, fps);

  it('uses only chosen takes in line order, back to back', () => {
    expect(plan.items.map((i) => [i.lineIdx, i.take.id])).toEqual([[0, 1], [1, 2]]);
    expect(plan.items[0].offsetFrames).toBe(0);
    expect(plan.items[1].offsetFrames).toBe(plan.items[0].durFrames);
    expect(plan.totalFrames).toBe(plan.items[0].durFrames + plan.items[1].durFrames);
  });

  const xml = buildCutFcpxml('Тест & "кавички"', plan, lines);
  const doc = parse(xml);

  it('is well-formed FCPXML 1.9 with escaped Bulgarian text', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(doc.documentElement.tagName).toBe('fcpxml');
    expect(doc.documentElement.getAttribute('version')).toBe('1.9');
    expect(doc.querySelector('project')!.getAttribute('name')).toBe('Тест & "кавички"');
    const markers = [...doc.querySelectorAll('marker')].map((m) => m.getAttribute('value'));
    expect(markers[0]).toBe('1. Здравей, това е <тест> с "кавички" & знаци.');
    expect(markers[1]).toBe('2. Трети ред & още');
  });

  it('has one asset per used clip with a name-based media-rep', () => {
    const assets = [...doc.querySelectorAll('asset')];
    expect(assets).toHaveLength(2);
    expect(assets[0].getAttribute('name')).toBe(clipA.name);
    const rep = assets[0].querySelector('media-rep')!;
    expect(rep.getAttribute('kind')).toBe('original-media');
    expect(decodeURIComponent(rep.getAttribute('src')!.replace('file:///', ''))).toBe(clipA.name);
    const fmt = doc.querySelector('format#r1, format[id="r1"]')!;
    expect([fmt.getAttribute('width'), fmt.getAttribute('height')]).toEqual(['1080', '1920']);
    expect(fmt.getAttribute('frameDuration')).toBe('1001/30000s');
  });

  it('snaps every time to timeline frames and keeps the spine contiguous', () => {
    const clips = [...doc.querySelectorAll('asset-clip')];
    expect(clips).toHaveLength(2);
    let at = 0;
    for (const c of clips) {
      const off = secs(c.getAttribute('offset')!), dur = secs(c.getAttribute('duration')!);
      expect(off).toBeCloseTo(at, 9);
      expect(dur * fps.fps).toBeCloseTo(Math.round(dur * fps.fps), 6);
      expect(off * fps.fps).toBeCloseTo(Math.round(off * fps.fps), 6);
      at = off + dur;
    }
    expect(secs(doc.querySelector('sequence')!.getAttribute('duration')!)).toBeCloseTo(at, 9);
  });

  it('honours the source timecode in asset and clip start', () => {
    const assets = [...doc.querySelectorAll('asset')];
    expect(secs(assets[0].getAttribute('start')!)).toBe(0);
    const tcStart = parseTimecode('14:22:10:07', fpsInfo(25))! / 25;
    expect(secs(assets[1].getAttribute('start')!)).toBeCloseTo(tcStart, 9);
    const second = doc.querySelectorAll('asset-clip')[1];
    const inSec = secs(second.getAttribute('start')!) - tcStart;
    expect(inSec).toBeCloseTo(plan.items[1].inFrames / fps.fps, 6);
    // clip at 25 fps gets its own format
    expect(assets[1].getAttribute('format')).not.toBe(assets[0].getAttribute('format'));
  });
});

describe('all clips timeline', () => {
  it('lists every clip in order with a marker per segment', () => {
    const fps = fpsInfo(25);
    const doc = parse(buildAllClipsFcpxml('Всички', [clipB, clipA], segments, fps));
    const names = [...doc.querySelectorAll('asset-clip')].map((c) => c.getAttribute('name'));
    expect(names).toEqual([clipA.name, clipB.name]);
    expect(doc.querySelectorAll('marker')).toHaveLength(3);
    expect(doc.querySelector('marker')!.getAttribute('value')).toContain('<тест>');
    const durs = [...doc.querySelectorAll('asset-clip')].map((c) => secs(c.getAttribute('duration')!));
    expect(durs).toEqual([20, 12.48]) // floored to whole frames so a clip never runs past its end;
  });
  it('handles clips without segments', () => {
    parse(buildAllClipsFcpxml('Празно', [clipA], [], fpsInfo(25)));
  });
});

describe('cut subtitles', () => {
  const fps = fpsInfo(25);
  const plan = buildCut([clipA, clipB], takes, fps);
  it('shifts words to timeline positions inside each take', () => {
    const groups = cutSubtitleGroups(plan, segments);
    expect(groups).toHaveLength(2);
    const second = plan.items[1];
    const firstWord = groups[1][0];
    expect(firstWord.start).toBeGreaterThanOrEqual(second.offsetFrames / 25 - 1e-9);
    expect(firstWord.start).toBeCloseTo(second.offsetFrames / 25 + (0.1 - second.inFrames / 25), 6);
    const last = groups[1][groups[1].length - 1];
    expect(last.end).toBeLessThanOrEqual((second.offsetFrames + second.durFrames) / 25 + 1e-9);
    const srt = buildSrt(groups);
    expect(srt.startsWith('1\r\n00:00:')).toBe(true);
    expect(srt).toContain('Здравей, това е <тест>');
  });
});

describe('exports', () => {
  it('builds every file and names them after the job', () => {
    const job = {
      id: 'j', plan_id: null, title: 'Моят: Reel/1', drive_folder_id: 'x', script: 'a', script_lines: lines, language: 'bg',
      timeline_fps: null, caption_style: 'A' as const, status: 'done' as const, progress: 100, message: null, created_by: null, created_at: '', started_at: null, finished_at: null,
    };
    const b = buildExports({ job, clips: [clipA, clipB], segments, takes });
    expect(b.fps.label).toBe(25); // tie between 29.97 and 25 goes to the lower rate
    expect(buildExports({ job, clips: [clipA, clipB], segments, takes }, 29.97).fps.label).toBe(29.97);
    expect(b.cutFcpxml!.name).toBe('Моят_Reel1_timeline.fcpxml');
    expect(b.cutSrt!.name).toBe('Моят_Reel1.srt');
    expect(b.perClip.map((c) => c.srt.name)).toEqual(['IMG_0001_A_&_B.srt', 'C0042.srt']);
    expect(b.perClip[0].txt.content).toContain('Втори ред');
    const none = buildExports({ job, clips: [clipA], segments, takes: [] });
    expect(none.cutFcpxml).toBeNull();
    expect(safeName('  ')).toBe('montage');
  });
});

describe('source frame grid', () => {
  it('puts a take in-point on the source clip frames when clip and timeline fps differ', async () => {
    const { buildCut } = await import('./cut');
    const { fpsInfo } = await import('./timecode');
    const clip = { id: 7, job_id: 'j', drive_file_id: 'f', name: 'C0001.MP4', duration_s: 30, fps: 25, width: 2160, height: 3840, start_tc: '01:00:00:00', has_audio: true, sort_order: 0 };
    const take = { id: 1, job_id: 'j', line_idx: 0, clip_id: 7, start_s: 3.37, end_s: 6.1, text: 'x', similarity: 1, fillers: 0, restarts: 0, words_per_sec: 3, score: 1, rank: 1, chosen: true };
    const plan = buildCut([clip as any], [take as any], fpsInfo(29.97));
    const xml = buildCutFcpxml('t', plan, ['x']);
    const m = xml.match(/<asset-clip[^>]* start="(\d+)\/(\d+)s"/)!;
    const frames25 = (Number(m[1]) / Number(m[2])) * 25;
    expect(Math.abs(frames25 - Math.round(frames25))).toBeLessThan(1e-9);
  });
});
