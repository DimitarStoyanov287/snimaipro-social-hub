// Local end to end run of the real render path (phase 0 benchmark): generated clips (SDR 16:9 25p, 9:16 30p, HLG 10 bit),
// a generated LUT and sfx, the real fonts from a local folder (never copied into the repo), a script with every v1 tag.
// Store, Drive and storage are local adapters; the final is written to <outDir>/drive-out instead of Drive.
// Usage: npx tsx e2e/e2e.ts <outDir> <fontDir>
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseScriptDoc } from '../../web/src/lib/montage/scriptdoc';
import { words } from '../../web/src/lib/montage/testData';
import { BrandAssets } from '../src/brand';
import { directoryFonts } from '../src/fonts';
import { ClipCache, previewPath, processFinal, processVariant, realTools } from '../src/render';
import type { BrandAssetRow, Drive, DriveUploader, EditClip, EditSegment, EditTake, PreviewStorage, RenderJob, Store, VariantRow } from '../src/types';

const [outDir = 'out', fontDir = '/home/claude/style/font'] = process.argv.slice(2);
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const ff = (args: string[]) => sh('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);

const VOICE = (hz: number) => `aevalsrc='0.35*sin(2*PI*${hz}*t)*(0.55+0.45*sin(2*PI*2.7*t))+0.12*sin(2*PI*${hz * 2.1}*t)':s=44100:d=`;

function makeMedia(src: string) {
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=25:duration=14', '-f', 'lavfi', '-i', `${VOICE(160)}14`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(src, 'a.mp4')]);
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=14', '-f', 'lavfi', '-i', `${VOICE(210)}14`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(src, 'b.mp4')]);
  // HLG tagged 10 bit
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=10', '-f', 'lavfi', '-i', `${VOICE(130)}10`,
    '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-color_trc', 'arib-std-b67', '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc',
    '-tag:v', 'hvc1', '-c:a', 'aac', '-shortest', join(src, 'c.mp4')]);
  // sfx: whoosh = filtered noise sweep
  ff(['-f', 'lavfi', '-i', 'anoisesrc=d=0.9:c=pink:a=0.8:r=48000', '-af', 'highpass=f=400,lowpass=f=5000,afade=t=in:d=0.45,afade=t=out:st=0.45:d=0.45,aformat=channel_layouts=stereo', join(src, 'whoosh.wav')]);
}

/** 17^3 warm tint: R up, B down. */
async function makeLut(file: string) {
  const n = 17;
  const lines = ['TITLE "snimai-warm"', `LUT_3D_SIZE ${n}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const R = r / (n - 1), G = g / (n - 1), B = b / (n - 1);
    lines.push(`${Math.min(1, R * 1.06 + 0.03).toFixed(5)} ${(G * 1.0).toFixed(5)} ${(B * 0.82).toFixed(5)}`);
  }
  await writeFile(file, `${lines.join('\n')}\n`);
}

const SCRIPT = `---
стил: A
зуум: авто
лут: snimai-warm
---
# Сцена 1: Hook
МИТКО: Колко струва **камера** за един снимачен ден? [зуум]
[звук: whoosh]
[преход: whip]
# Сцена 2
МИТКО: В snimai.pro я наемаш от колега за **50 евро** на ден. [текст: 50 евро на ден]
// бележка за екипа, игнорира се
[преход: fade]
[пауза 0.4]
МИТКО: Така спестяваш пари и време и никой не те пита нищо излишно.
[преход: punch]
МИТКО: Линк в профила. [CTA]
`;

const SAID = [
  'Колко струва камера за един снимачен ден?',
  'В snimai.pro я наемаш от колега за 50 евро на ден.',
  'Така спестяваш пари и време и никой не те пита нищо излишно. пазим',
  'Линк в профила.',
];

async function main() {
  await rm(outDir, { recursive: true, force: true });
  const src = join(outDir, 'src');
  const driveOut = join(outDir, 'drive-out');
  const store0 = join(outDir, 'storage');
  for (const d of [src, driveOut, store0]) await mkdir(d, { recursive: true });
  makeMedia(src);
  await makeLut(join(src, 'warm.cube'));

  const mkClip = (id: number, name: string, dur: number, fps: number, w: number, h: number): EditClip => ({
    id, job_id: 'job1', drive_file_id: `drive-${id}`, name, duration_s: dur, fps, width: w, height: h, start_tc: null, has_audio: true, sort_order: id,
  });
  const clips = [mkClip(1, 'a.mp4', 14, 25, 1920, 1080), mkClip(2, 'b.mp4', 14, 30, 1080, 1920), mkClip(3, 'c.mp4', 10, 30, 1920, 1080)];
  const files = ['', 'a.mp4', 'b.mp4', 'c.mp4'];
  const spec = [{ clip: 1, start: 1.0 }, { clip: 2, start: 2.0 }, { clip: 3, start: 1.5 }, { clip: 1, start: 8.0 }];
  const doc = parseScriptDoc(SCRIPT);
  if (doc.warnings.length) console.log('script warnings:', doc.warnings.length);

  const segments: EditSegment[] = [];
  const takes: EditTake[] = [];
  spec.forEach((s, i) => {
    const w = words(SAID[i], s.start);
    segments.push({ id: i + 1, job_id: 'job1', clip_id: s.clip, idx: i, start_s: w[0].s, end_s: w[w.length - 1].e, text: SAID[i], words: w });
    const takeEnd = w[w.length - (SAID[i].endsWith('пазим') ? 2 : 1)].e; // the take span excludes the marker
    takes.push({ id: i + 1, job_id: 'job1', line_idx: i, clip_id: s.clip, start_s: w[0].s, end_s: takeEnd, text: SAID[i], similarity: 0.9, fillers: 0, restarts: 0, words_per_sec: 3, score: 0.8, rank: 1, chosen: true });
  });
  const job: RenderJob = {
    id: 'job1', plan_id: null, title: 'Тест финален рендер', drive_folder_id: 'f', script: SCRIPT, script_lines: doc.lines.map((l) => l.text), script_doc: doc,
    language: 'bg', timeline_fps: null, caption_style: 'A', status: 'done', progress: 100, message: null, created_by: null, created_at: '', started_at: null, finished_at: null,
  };

  const events: string[] = [];
  let timeline: unknown = null;
  const ready: Record<string, unknown> = {};
  const store = {
    loadJobData: async () => ({ job, clips, segments, takes }),
    progress: async (_i: string, p: number) => { events.push(`p${p}`); },
    finalProgress: async (_i: string, p: number) => { events.push(`f${p}`); },
    saveTimeline: async (_i: string, t: unknown) => { timeline = t; },
    markReady: async (id: string, v: unknown) => { ready[`preview:${id}`] = v; },
    markError: async (id: string, m: string) => { throw new Error(`markError ${id} ${m}`); },
    markFinalReady: async (id: string, v: unknown) => { ready[`final:${id}`] = v; },
    markFinalError: async (id: string, m: string) => { throw new Error(`markFinalError ${id} ${m}`); },
  } as unknown as Store;
  const drive: Drive = { download: async (id, dest) => { await copyFile(join(src, files[Number(id.split('-')[1])]), dest); } };
  const storage: PreviewStorage = {
    upload: async (path, file) => { const d = join(store0, path); await mkdir(join(d, '..'), { recursive: true }); await copyFile(file, d); },
    remove: async () => {}, listAll: async () => [],
  };
  const uploader: DriveUploader = {
    upload: async (file, name) => { await copyFile(file, join(driveOut, name)); return { id: 'local-file-id', webViewLink: `file://${join(driveOut, name)}`, size: 0 }; },
  };
  const assets: BrandAssetRow[] = [
    { id: '1', kind: 'lut', name: 'snimai-warm', storage_path: 'luts/warm.cube', is_default: true },
    { id: '2', kind: 'sfx', name: 'whoosh', storage_path: 'sfx/whoosh.wav', is_default: false },
  ];
  const brand = new BrandAssets(
    { brandAssets: async () => assets },
    { download: async (p, dest) => { await copyFile(join(src, p.split('/').pop() as string), dest); } },
    join(outDir, 'work', 'brand'), (m) => console.log(m),
  );
  const cache = new ClipCache(join(outDir, 'work'), drive);
  const logs: string[] = [];
  const deps = {
    store, storage, fonts: directoryFonts(fontDir), cache, tools: realTools, brand, uploader, outputFolderId: 'LOCAL', workDir: join(outDir, 'work', 'out'),
    log: (m: string) => { logs.push(m); console.log(m); },
  };

  const items = takes.map((t) => ({ line_idx: t.line_idx, take_id: t.id, clip_id: t.clip_id, in_s: t.start_s, out_s: t.end_s }));
  const v: VariantRow = {
    id: 'variant-main', job_id: 'job1', kind: 'main', name: 'Основен', caption_style: 'A', items, duration_s: null, status: 'rendering', progress: 1,
    message: null, preview_path: null, preview_expires_at: null, selected: false, created_at: '', updated_at: '',
  };
  const t0 = Date.now();
  const okP = await processVariant(deps, v);
  const tPreview = Date.now() - t0;
  const t1 = Date.now();
  const okF = await processFinal(deps, v);
  const tFinal = Date.now() - t1;
  await writeFile(join(outDir, 'timeline.json'), JSON.stringify(timeline, null, 1));
  await writeFile(join(outDir, 'result.json'), JSON.stringify({ okP, okF, tPreview, tFinal, ready, previewFile: join(store0, previewPath(v)), driveOut, logs }, null, 1));
  console.log(JSON.stringify({ okP, okF, tPreview, tFinal, ready }));
}

main().catch((e) => { console.error(e); process.exit(1); });
