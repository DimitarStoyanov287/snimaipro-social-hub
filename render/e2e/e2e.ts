// Local end to end run of the real render path: generated clips, in memory store, local "Drive" and storage,
// real fonts from a local folder (never copied into the repo). Usage: npx tsx e2e/e2e.ts <outDir> <fontDir>
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildCaptionCues } from '../../web/src/lib/montage/captions';
import { captionStyleOf } from '../../web/src/lib/montage/captionStyles';
import { pickTimelineFps } from '../../web/src/lib/montage/timecode';
import { variantCutPlan } from '../../web/src/lib/montage/variants';
import { words } from '../../web/src/lib/montage/testData';
import { directoryFonts } from '../src/fonts';
import { ClipCache, processVariant, realTools, previewPath } from '../src/render';
import type { Drive, EditClip, EditJob, EditSegment, EditTake, PreviewStorage, Store, VariantRow } from '../src/types';

const [outDir = 'out', fontDir = '/home/claude/style/font'] = process.argv.slice(2);
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

async function makeClip(file: string, size: string, fps: number, secs: number, audio: boolean) {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${fps}:duration=${secs}`];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${secs}`);
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac', '-shortest');
  args.push(file);
  sh('ffmpeg', args);
}

const TEXTS = [
  'Здравейте, днес ще ви покажа как работи нашата платформа.',
  'Първо избираме камерата, после обектива и накрая светлината.',
  'Колко струва всичко това на ден?',
  'Заповядайте и наемете техниката още днес без излишни въпроси.',
];

async function main() {
  await rm(outDir, { recursive: true, force: true });
  const src = join(outDir, 'src');
  const store0 = join(outDir, 'storage');
  await mkdir(src, { recursive: true });
  await mkdir(store0, { recursive: true });
  await makeClip(join(src, 'a.mp4'), '1920x1080', 25, 12, true);
  await makeClip(join(src, 'b.mp4'), '1080x1920', 30, 12, true);
  await makeClip(join(src, 'c.mp4'), '3840x2160', 25, 8, false);

  const mkClip = (id: number, name: string, dur: number, fps: number, w: number, h: number, audio: boolean): EditClip => ({
    id, job_id: 'job1', drive_file_id: `drive-${id}`, name, duration_s: dur, fps, width: w, height: h, start_tc: null, has_audio: audio, sort_order: id,
  });
  const clips = [mkClip(1, 'a.mp4', 12, 25, 1920, 1080, true), mkClip(2, 'b.mp4', 12, 30, 1080, 1920, true), mkClip(3, 'c.mp4', 8, 25, 3840, 2160, false)];
  const spec = [
    { line: 0, clip: 1, start: 1.0 },
    { line: 1, clip: 2, start: 2.0 },
    { line: 2, clip: 3, start: 1.0 },
    { line: 3, clip: 1, start: 6.0 },
  ];
  const segments: EditSegment[] = [];
  const takes: EditTake[] = [];
  spec.forEach((s, i) => {
    const w = words(TEXTS[s.line], s.start);
    segments.push({ id: i + 1, job_id: 'job1', clip_id: s.clip, idx: i, start_s: w[0].s, end_s: w[w.length - 1].e, text: TEXTS[s.line], words: w });
    takes.push({
      id: i + 1, job_id: 'job1', line_idx: s.line, clip_id: s.clip, start_s: w[0].s, end_s: w[w.length - 1].e, text: TEXTS[s.line],
      similarity: 0.9, fillers: 0, restarts: 0, words_per_sec: 3, score: 0.8, rank: 1, chosen: true,
    });
  });
  const job: EditJob = {
    id: 'job1', plan_id: null, title: 'e2e', drive_folder_id: 'f', script: TEXTS.join('\n'), script_lines: TEXTS, language: 'bg',
    timeline_fps: null, caption_style: 'A', status: 'done', progress: 100, message: null, created_by: null, created_at: '', started_at: null, finished_at: null,
  };

  const progress: string[] = [];
  const ready: Record<string, { preview_path: string; duration_s: number }> = {};
  const store = {
    loadJobData: async () => ({ job, clips, segments, takes }),
    progress: async (_id: string, p: number) => { progress.push(String(p)); },
    markReady: async (id: string, v: { preview_path: string; duration_s: number }) => { ready[id] = v; },
    markError: async (id: string, m: string) => { throw new Error(`markError ${id} ${m}`); },
  } as unknown as Store;
  const drive: Drive = { download: async (id, dest) => { await copyFile(join(src, ['', 'a', 'b', 'c'][Number(id.split('-')[1])] + '.mp4'), dest); } };
  const storage: PreviewStorage = {
    upload: async (path, file) => { const d = join(store0, path); await mkdir(join(d, '..'), { recursive: true }); await copyFile(file, d); },
    remove: async () => {}, listAll: async () => [],
  };
  const cache = new ClipCache(join(outDir, 'work'), drive);
  const deps = { store, storage, fonts: directoryFonts(fontDir), cache, tools: realTools, workDir: join(outDir, 'work', 'out'), log: (m: string) => console.log(m) };

  const fps = pickTimelineFps(null, clips);
  const results: unknown[] = [];
  for (const styleId of ['A', 'B'] as const) {
    const items = spec.map((s, i) => ({ line_idx: s.line, take_id: i + 1, clip_id: s.clip, in_s: takes[i].start_s, out_s: takes[i].end_s }));
    const v: VariantRow = {
      id: `variant-${styleId}`, job_id: 'job1', kind: 'main', name: 'Основен', caption_style: styleId, items, duration_s: null,
      status: 'rendering', progress: 1, message: null, preview_path: null, preview_expires_at: null, selected: false, created_at: '', updated_at: '',
    };
    const t = Date.now();
    const ok = await processVariant(deps, v);
    const ms = Date.now() - t;
    const file = join(store0, previewPath(v));
    const plan = variantCutPlan(clips, takes, items, fps);
    const cues = buildCaptionCues(plan, segments, captionStyleOf(styleId));
    const probe = JSON.parse(sh('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]));
    results.push({
      style: styleId, ok, ms, bytes: Number(probe.format.size), fmtDuration: Number(probe.format.duration),
      expected: plan.totalFrames / fps.fps, frame: 1 / fps.fps, fps: fps.label,
      streams: probe.streams.map((s: { codec_type: string; width?: number; height?: number; duration?: string }) => ({ t: s.codec_type, w: s.width, h: s.height, d: s.duration })),
      cues: cues.map((c) => ({ i: c.index, start: +c.start.toFixed(3), end: +c.end.toFixed(3), text: c.text })),
      file,
    });
  }
  await writeFile(join(outDir, 'result.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results.map((r) => ({ ...(r as object), cues: undefined })), null, 1));
}

main().catch((e) => { console.error(e); process.exit(1); });
