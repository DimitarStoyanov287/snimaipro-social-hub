// Demo data for the montage workshop (v3). Words get deterministic timings, takes are scored with the
// same formula the worker uses (docs/ARCHITECTURE.md), so the demo looks like real output.
import type { BrandAsset, EditClip, EditJob, EditSegment, EditTake, EditVariant, EditWord, TimelineV1, VariantItem } from '../types/db';
import { customItems, itemsDuration } from '../components/montage/variantItems';
import { splitScript } from '../lib/montage/script';
import { isFiller, tokensOf } from '../lib/montage/text';

export const DEMO_SCRIPT = [
  'Искаш да снимаш, но камерата, която ти трябва, струва колкото кола?',
  'На snimai.pro наемаш професионална техника директно от хора, които снимат като теб.',
  'Избираш камерата, обектива и светлините и виждаш цената за всеки ден.',
  'Резервираш за секунди и се разбираш с човека къде и кога ще си вземеш техниката.',
  'Връщаш я след снимките и плащаш само за дните, в които наистина си снимал.',
  'Намери камерата си на snimai.pro и снимай още този уикенд.',
].join('\n');

interface Utt { text: string; line?: number }
interface ClipDef {
  name: string; fps: number; width: number; height: number; tc: string | null; hasAudio?: boolean; utts: Utt[];
}

/** Word timings: longer words take longer, commas leave a short pause. */
function timeWords(text: string, start: number, seed: number): EditWord[] {
  let t = start;
  return text.split(' ').map((w, i) => {
    const s = t;
    const e = s + 0.11 + 0.034 * [...w.replace(/[^\p{L}\p{N}]/gu, '')].length;
    t = e + 0.05 + (/[,.?!]$/.test(w) ? 0.17 : 0);
    const p = 0.86 + ((seed * 31 + i * 17) % 14) / 100;
    return { w, s: +s.toFixed(2), e: +e.toFixed(2), p: +Math.min(p, 0.99).toFixed(2) };
  });
}

function ratio(a: string, b: string): number {
  if (!a && !b) return 1;
  const n = a.length, m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  return (2 * dp[0][0]) / (n + m);
}

/** Port of worker/takes.py count_restarts (back to back repeats, plus the opening reappearing early). */
function countRestarts(tokens: string[]): number {
  const n = tokens.length;
  let count = 0;
  for (let i = 0; i < n;) {
    let hit = 0;
    for (const k of [3, 2, 1]) {
      if (i + 2 * k <= n && tokens.slice(i, i + k).join(' ') === tokens.slice(i + k, i + 2 * k).join(' ')) { hit = k; break; }
    }
    if (hit) { count++; i += hit; } else i++;
  }
  for (const k of [3, 2, 1]) {
    if (n < 2 * k) continue;
    const head = tokens.slice(0, k).join(' ');
    let found = false;
    for (let j = k + 1; j <= n - k && j < 0.4 * n; j++) if (tokens.slice(j, j + k).join(' ') === head) { found = true; break; }
    if (found) { count++; break; }
  }
  return count;
}

export interface MontageSeed {
  variants: EditVariant[];
  jobs: EditJob[];
  clips: EditClip[];
  segments: EditSegment[];
  takes: EditTake[];
}

const JOB_A = 'a3f1c2d4-0001-4b6e-9a10-5e0c7d1f2a01';
const JOB_B = 'a3f1c2d4-0002-4b6e-9a10-5e0c7d1f2a02';
const JOB_C = 'a3f1c2d4-0003-4b6e-9a10-5e0c7d1f2a03';

export function buildMontageSeed(planId: string | null, now = Date.now()): MontageSeed {
  const ago = (min: number) => new Date(now - min * 60000).toISOString();
  const clips: EditClip[] = [];
  const segments: EditSegment[] = [];
  const takes: EditTake[] = [];
  let clipId = 100, segId = 1000, takeId = 5000;

  function addClips(jobId: string, defs: ClipDef[], lines: string[] | null) {
    const made: Array<{ clip: EditClip; utts: Array<{ utt: Utt; seg: EditSegment }> }> = [];
    defs.forEach((d, order) => {
      let t = 1.1 + order * 0.3;
      const entry: Array<{ utt: Utt; seg: EditSegment }> = [];
      const clip: EditClip = {
        id: ++clipId, job_id: jobId, drive_file_id: `drv${clipId}x7Qa2LmN`, name: d.name, duration_s: 0, fps: d.fps,
        width: d.width, height: d.height, start_tc: d.tc, has_audio: d.hasAudio ?? true, sort_order: order,
      };
      d.utts.forEach((utt, idx) => {
        const w = timeWords(utt.text, t, clipId + idx);
        const seg: EditSegment = {
          id: ++segId, job_id: jobId, clip_id: clip.id, idx, start_s: w[0].s, end_s: w[w.length - 1].e, text: utt.text, words: w,
        };
        segments.push(seg);
        entry.push({ utt, seg });
        t = seg.end_s + 1.3 + ((idx * 7 + clipId) % 10) / 6;
      });
      clip.duration_s = +(t + 2.4).toFixed(3);
      clips.push(clip);
      made.push({ clip, utts: entry });
    });
    if (!lines) return;
    // Candidate takes per line, scored with the architecture formula.
    lines.forEach((line, lineIdx) => {
      const cands = made.flatMap(({ clip, utts }) => utts.filter((u) => u.utt.line === lineIdx).map((u) => ({ clip, seg: u.seg })));
      if (!cands.length) return;
      const scored = cands.map((c, order) => {
        const toks = tokensOf(c.seg.text);
        const similarity = +ratio(tokensOf(line).join(' '), toks.join(' ')).toFixed(4);
        const fillers = toks.filter(isFiller).length;
        const restarts = countRestarts(toks);
        const dur = c.seg.end_s - c.seg.start_s;
        const wps = +(c.seg.words.length / dur).toFixed(2);
        const recency = cands.length > 1 ? order / (cands.length - 1) : 1;
        const pace = wps >= 2 && wps <= 3.8 ? 1 : 0.5;
        const score = +(0.6 * similarity + 0.15 * (1 - Math.min(fillers, 4) / 4) + 0.1 * (1 - Math.min(restarts, 3) / 3) + 0.1 * recency + 0.05 * pace).toFixed(4);
        return { c, similarity, fillers, restarts, wps, score };
      }).sort((a, b) => b.score - a.score);
      scored.slice(0, 5).forEach((s, i) => {
        takes.push({
          id: ++takeId, job_id: jobId, line_idx: lineIdx, clip_id: s.c.clip.id, start_s: s.c.seg.start_s, end_s: s.c.seg.end_s,
          text: s.c.seg.text, similarity: s.similarity, fillers: s.fillers, restarts: s.restarts, words_per_sec: s.wps,
          score: s.score, rank: i + 1, chosen: i === 0,
        });
      });
    });
  }

  const linesA = splitScript(DEMO_SCRIPT);
  addClips(JOB_A, [
    {
      name: 'IMG_2318.MOV', fps: 29.97, width: 1080, height: 1920, tc: null, utts: [
        { text: 'Добре, започваме.' },
        { text: 'Искаш да снимаш, но камерата, която ти трябва, струва колкото кола?', line: 0 },
        { text: 'На snimai.pro наемаш ъъ професионална техника директно от хора, които снимат като теб.', line: 1 },
        { text: 'Чакай, пак.' },
        { text: 'Избираш камерата, обектива и светлините и виждаш цената за всеки ден.', line: 2 },
        { text: 'Резервираш за секунди и значи се разбираш с човека къде и кога ще си вземеш техниката.', line: 3 },
        { text: 'Връщаш я след снимките и плащаш само за дните, в които наистина си снимал.', line: 4 },
        { text: 'Заповядайте в snimai.pro, там ви чака всичко за следващия ви проект.' },
      ],
    },
    {
      name: 'IMG_2319.MOV', fps: 29.97, width: 1080, height: 1920, tc: null, utts: [
        { text: 'Искаш да снимаш, ъъ, но камерата, която ти трябва, струва колкото една кола?', line: 0 },
        { text: 'На snimai.pro наемаш професионална техника директно от хора, които снимат като теб.', line: 1 },
        { text: 'Избираш камерата, обектива и светлините и виждаш цената за всеки ден.', line: 2 },
        { text: 'Резервираш за секунди и се разбираш с човека къде и кога ще си вземеш техниката.', line: 3 },
        { text: 'Връщаш я след снимките и ъъ плащаш само за дните, в които наистина си снимал.', line: 4 },
        { text: 'Намери камерата си на snimai.pro, ами, снимай още този уикенд.' },
      ],
    },
    {
      name: 'C0041.MP4', fps: 25, width: 2160, height: 3840, tc: '14:22:10:07', utts: [
        { text: 'Искаш да снимаш, но камерата, която ти трябва, струва колкото кола?', line: 0 },
        { text: 'На snimai.pro наемаш, на snimai.pro наемаш професионална техника директно от хора, които снимат като теб.', line: 1 },
        { text: 'Избираш камерата, обектива и ъъ светлините и виждаш цената за всеки ден.', line: 2 },
        { text: 'Резервираш за секунди и се разбираш с човека къде и кога ще вземеш техниката.', line: 3 },
      ],
    },
  ], linesA);

  addClips(JOB_C, [
    {
      name: 'IMG_2402.MOV', fps: 29.97, width: 1080, height: 1920, tc: null, utts: [
        { text: 'Здравейте, аз съм Мария и днес ви показвам как изглежда един снимачен ден.' },
        { text: 'Това е нашата основна камера, а тук до нея са обективите и светлините.' },
        { text: 'Всичко това го наехме през snimai.pro за два дни.' },
        { text: 'Чакай, да започна пак отначало.' },
      ],
    },
    {
      name: 'IMG_2403.MOV', fps: 29.97, width: 1080, height: 1920, tc: null, utts: [
        { text: 'Най-хубавото е, че не трябва да купуваш скъпа техника за един проект.' },
        { text: 'Взимаш каквото ти трябва, снимаш и го връщаш.' },
      ],
    },
  ], null);

  const jobs: EditJob[] = [
    {
      id: JOB_A, plan_id: planId, title: 'Сравнение: наем или покупка', drive_folder_id: '1AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      script: DEMO_SCRIPT, script_lines: linesA, language: 'bg', timeline_fps: null, caption_style: 'A', script_doc: null, status: 'done', progress: 100,
      message: 'Готово: 3 клипа, 6 реда, 5 с намерен дубъл', created_by: 'demo@snimai.pro',
      created_at: ago(2 * 24 * 60 + 35), started_at: ago(2 * 24 * 60 + 20), finished_at: ago(2 * 24 * 60 + 4),
    },
    {
      id: JOB_B, plan_id: null, title: 'Оператор на седмицата: интервю', drive_folder_id: '1ZyXwVuTsRqPoNmLkJiHgFeDcBa987654',
      script: 'Той снима от петнайсет години.\nНаема техника само през snimai.pro.\nПитайте го за любимия му обектив.',
      script_lines: [], language: 'bg', timeline_fps: 25, caption_style: 'B', script_doc: null, status: 'processing', progress: 40,
      message: 'Транскрибиране на клип 2 от 5', created_by: 'smm@snimai.pro', created_at: ago(25), started_at: ago(11), finished_at: null,
    },
    {
      id: JOB_C, plan_id: null, title: 'Бекстейдж: ден на снимки', drive_folder_id: '1QwErTyUiOpAsDfGhJkLzXcVbNm135792',
      script: null, script_lines: [], language: 'bg', timeline_fps: null, caption_style: 'A', script_doc: null, status: 'done', progress: 100,
      message: 'Готово: 2 клипа', created_by: 'smm@snimai.pro', created_at: ago(5 * 24 * 60), started_at: ago(5 * 24 * 60 - 12), finished_at: ago(5 * 24 * 60 - 19),
    },
  ];

  // Demo variants of the first job: main and short ready, hook still rendering, one alt with an expired preview.
  const mainItems = customItems(takes.filter((t) => t.job_id === JOB_A));
  const byScore = (a: VariantItem, b: VariantItem) =>
    (takes.find((t) => t.id === a.take_id)?.score ?? 0) - (takes.find((t) => t.id === b.take_id)?.score ?? 0);
  const dropLowest = [...mainItems.slice(1, -1)].sort(byScore)[0];
  const shortItems = mainItems.filter((i) => i !== dropLowest);
  const hookItems = mainItems.length >= 3 ? [mainItems[2], ...mainItems.filter((_, i) => i !== 2)] : mainItems;
  const mkVariant = (n: number, kind: EditVariant['kind'], name: string, items: VariantItem[], over: Partial<EditVariant>): EditVariant => ({
    id: `b7e2d9a0-000${n}-4c1f-8d00-7a5b3c9e1f0${n}`, job_id: JOB_A, kind, name, caption_style: 'A', items,
    duration_s: itemsDuration(items), status: 'ready', progress: 100, message: null, preview_path: null, preview_expires_at: null,
    timeline: null, final_status: null, final_progress: 0, final_message: null, final_drive_file_id: null, final_drive_url: null,
    final_size_bytes: null, final_requested_at: null, final_finished_at: null,
    selected: false, created_by: 'demo@snimai.pro', created_at: ago(2 * 24 * 60 - 6 - n), updated_at: ago(2 * 24 * 60 - 6 - n), ...over,
  });
  const inDays = (d: number) => new Date(now + d * 86400000).toISOString();
  const variants: EditVariant[] = [
    mkVariant(1, 'main', 'Основен', mainItems, {
      duration_s: 10, preview_path: `${JOB_A}/b7e2d9a0-0001.mp4`, preview_expires_at: inDays(6), selected: true,
      timeline: demoTimeline(mainItems), final_status: 'ready', final_progress: 100, final_drive_file_id: 'demo-final-1',
      final_drive_url: 'https://drive.google.com/file/d/demo-final-1/view', final_size_bytes: 38_400_000,
      final_requested_at: ago(2 * 24 * 60 - 30), final_finished_at: ago(2 * 24 * 60 - 41),
    }),
    mkVariant(2, 'short', 'Кратък', shortItems, {
      duration_s: 7, preview_path: `${JOB_A}/b7e2d9a0-0002.mp4`, preview_expires_at: inDays(6), timeline: demoTimeline(shortItems),
      final_status: 'rendering', final_progress: 55, final_message: 'Кодиране на финала', final_requested_at: ago(4),
    }),
    mkVariant(3, 'hook', 'Друг hook', hookItems, { duration_s: null, status: 'rendering', progress: 40, message: 'Кадри с надписи: 3 от 6' }),
    mkVariant(4, 'alt', 'Други дублове', mainItems, { duration_s: 8, preview_path: `${JOB_A}/b7e2d9a0-0004.mp4`, preview_expires_at: inDays(-1) }),
  ];
  return { jobs, clips, segments, takes, variants };
}

/** A small believable timeline for the demo: a whip into line 2, a punch on line 3, a fade into the last line. */
function demoTimeline(items: VariantItem[]): TimelineV1 {
  let at = 0;
  const video: TimelineV1['video'] = items.map((it, i) => {
    const durMs = Math.round(((it.out_s - it.in_s) + 0.24) * 1000 / 33.333) * 33;
    const type = i === 1 ? 'whip' : i === 2 ? 'punch' : i === items.length - 1 && i > 0 ? 'fade' : 'cut';
    const v = {
      id: `v${i}`, clipId: it.clip_id, srcInMs: Math.round(it.in_s * 1000), srcOutMs: Math.round(it.out_s * 1000), atMs: at, durMs,
      scale: i % 2 ? 1.08 : 1, punch: i === 2 ? [{ atMs: at + 900, durMs: 1200, scale: 1.12 }] : [],
      transitionIn: { type: type as 'cut', durMs: type === 'fade' ? 200 : type === 'whip' ? 250 : 0 },
    };
    at += durMs;
    return v;
  });
  return {
    version: 1, fps: 30, width: 1080, height: 1920, durationMs: at, video,
    overlays: [{ kind: 'caption', atMs: 200, durMs: 1400, text: 'Искаш да снимаш', style: 'A' }, { kind: 'text', atMs: 0, durMs: 2000, text: '3000 евро?', style: 'A' }],
    audio: { voiceGainDb: 0, sfx: [{ name: 'whoosh', atMs: video[1]?.atMs ?? 0, gainDb: -8 }, { name: 'pop', atMs: video[2]?.atMs ?? 0, gainDb: -6 }], music: null },
    grade: { lut: 'snimai-warm' },
  };
}

export function buildAssetSeed(now = Date.now()): BrandAsset[] {
  const ago = (d: number) => new Date(now - d * 86400000).toISOString();
  const base = { duration_s: null, bpm: null, notes: null, created_by: 'demo@snimai.pro' };
  return [
    { ...base, id: 'c1a00000-0001-4000-8000-000000000001', kind: 'lut', name: 'snimai-warm', storage_path: 'lut/snimai-warm.cube', is_default: true, license: 'Собствена', source_url: null, created_at: ago(9) },
    { ...base, id: 'c1a00000-0002-4000-8000-000000000002', kind: 'sfx', name: 'whoosh', storage_path: 'sfx/whoosh.wav', is_default: false, duration_s: 0.62, license: 'Pixabay Content License', source_url: 'https://pixabay.com/sound-effects/', created_at: ago(8) },
    { ...base, id: 'c1a00000-0003-4000-8000-000000000003', kind: 'sfx', name: 'pop', storage_path: 'sfx/pop.wav', is_default: false, duration_s: 0.18, license: 'CC0', source_url: 'https://freesound.org/', created_at: ago(8) },
  ];
}
