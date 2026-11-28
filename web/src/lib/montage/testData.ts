// Small fixtures for the montage unit tests.
import type { EditClip, EditSegment, EditTake, EditWord } from '../../types/db';

export function words(text: string, start: number, per = 0.3, gap = 0.05): EditWord[] {
  let t = start;
  return text.split(' ').map((w) => {
    const s = t;
    t += per;
    const e = t;
    t += gap;
    return { w, s: +s.toFixed(3), e: +e.toFixed(3), p: 0.95 };
  });
}

export const clipA: EditClip = {
  id: 1, job_id: 'j', drive_file_id: 'fa', name: 'IMG_0001 "A" & B.MOV', duration_s: 20.0, fps: 29.97,
  width: 1080, height: 1920, start_tc: null, has_audio: true, sort_order: 0,
};
export const clipB: EditClip = {
  id: 2, job_id: 'j', drive_file_id: 'fb', name: 'C0042.MP4', duration_s: 12.5, fps: 25,
  width: 2160, height: 3840, start_tc: '14:22:10:07', has_audio: true, sort_order: 1,
};

const seg = (id: number, clip: number, idx: number, text: string, start: number): EditSegment => {
  const w = words(text, start);
  return { id, job_id: 'j', clip_id: clip, idx, start_s: w[0].s, end_s: w[w.length - 1].e, text, words: w };
};

export const segments: EditSegment[] = [
  seg(1, 1, 0, 'Здравей, това е <тест> с "кавички" & знаци.', 0.5),
  seg(2, 1, 1, 'Втори ред от първия клип, който е по-дълъг от обичайното.', 6),
  seg(3, 2, 0, 'Трети ред от втория клип.', 0.1),
];

const take = (id: number, line: number, clip: number, s: EditSegment, rank: number, chosen: boolean): EditTake => ({
  id, job_id: 'j', line_idx: line, clip_id: clip, start_s: s.start_s, end_s: s.end_s, text: s.text,
  similarity: 0.9, fillers: 0, restarts: 0, words_per_sec: 3, score: 0.8, rank, chosen,
});

export const takes: EditTake[] = [
  take(1, 0, 1, segments[0], 1, true),
  take(2, 1, 2, segments[2], 1, true),
  take(3, 1, 1, segments[1], 2, false),
];
