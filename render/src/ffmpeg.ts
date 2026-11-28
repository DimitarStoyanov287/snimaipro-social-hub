// ffmpeg and ffprobe: argument builder (pure, tested) and runners.
import { spawn } from 'node:child_process';
import type { CutItem } from '../../web/src/lib/montage/cut';
import type { FpsInfo } from '../../web/src/lib/montage/timecode';
import { RenderError } from './types';

export const OUT_W = 540;
export const OUT_H = 960;
export const AUDIO_RATE = 48000;

/** Scale and crop for "cover" into the output frame: scale to cover, then crop the middle. */
export interface CoverCrop { scaleW: number; scaleH: number; cropX: number; cropY: number }

export function coverCrop(width: number, height: number, outW = OUT_W, outH = OUT_H): CoverCrop {
  const k = Math.max(outW / width, outH / height);
  const scaleW = Math.max(outW, Math.ceil(width * k - 1e-6));
  const scaleH = Math.max(outH, Math.ceil(height * k - 1e-6));
  return { scaleW, scaleH, cropX: Math.floor((scaleW - outW) / 2), cropY: Math.floor((scaleH - outH) / 2) };
}

/** What the renderer knows about a downloaded clip (from ffprobe, displayed size after rotation). */
export interface SourceInfo { file: string; width: number; height: number; hasAudio: boolean }

export interface FfmpegJob {
  items: CutItem[];
  /** Per clip id. */
  sources: Map<number, SourceInfo>;
  fps: FpsInfo;
  totalFrames: number;
  /** ffconcat list of the caption track, if any. */
  captionList?: string | null;
  output: string;
}

const num = (n: number) => (Math.round(n * 1e6) / 1e6).toString();
/** Frame rate as an ffmpeg rational (our FpsInfo holds the frame duration). */
export const rateOf = (f: FpsInfo): string => `${f.den}/${f.num}`;

/** Start and length in seconds of one cut item (handles and clip bounds are already in the plan). */
export function itemTrim(it: CutItem, fps: FpsInfo): { startS: number; durS: number } {
  return { startS: it.inFrames / fps.fps, durS: it.durFrames / fps.fps };
}

export function buildFfmpegArgs(job: FfmpegJob): string[] {
  const { items, fps, totalFrames } = job;
  if (!items.length) throw new RenderError('Вариантът е празен.', 'empty');
  const args: string[] = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-progress', 'pipe:1', '-nostats'];
  const f: string[] = [];
  const rate = rateOf(fps);
  items.forEach((it, i) => {
    const src = job.sources.get(it.clip.id);
    if (!src) throw new RenderError('Част от клиповете липсва. Пусни заданието отново.', 'no_source');
    const { startS, durS } = itemTrim(it, fps);
    // -ss before -i is an accurate seek when transcoding.
    args.push('-ss', num(startS), '-t', num(durS), '-i', src.file);
    const c = coverCrop(src.width, src.height);
    f.push(
      `[${i}:v:0]scale=${c.scaleW}:${c.scaleH}:flags=bicubic,crop=${OUT_W}:${OUT_H}:${c.cropX}:${c.cropY},fps=${rate},setsar=1,format=yuv420p,` +
      `tpad=stop_mode=clone:stop=4,trim=end_frame=${it.durFrames},setpts=PTS-STARTPTS[v${i}]`,
    );
    const a = src.hasAudio
      ? `[${i}:a:0]aresample=${AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${num(durS)},atrim=end=${num(durS)},asetpts=PTS-STARTPTS[a${i}]`
      : `anullsrc=r=${AUDIO_RATE}:cl=stereo:d=${num(durS)},aformat=sample_fmts=fltp,atrim=end=${num(durS)},asetpts=PTS-STARTPTS[a${i}]`;
    f.push(a);
  });
  f.push(`${items.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${items.length}:v=1:a=1[vc][ac]`);
  let last = 'vc';
  if (job.captionList) {
    const k = items.length;
    args.push('-f', 'concat', '-safe', '0', '-i', job.captionList);
    f.push(`[${k}:v:0]scale=${OUT_W}:${OUT_H}:flags=lanczos,format=rgba,fps=${rate}[cap]`);
    f.push('[vc][cap]overlay=0:0:format=auto:eof_action=pass:shortest=0,format=yuv420p[vo]');
    last = 'vo';
  }
  f.push(`[ac]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=${AUDIO_RATE},aformat=channel_layouts=stereo[ao]`);
  args.push(
    '-filter_complex', f.join(';'),
    '-map', `[${last}]`, '-map', '[ao]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k',
    '-movflags', '+faststart',
    '-t', num(totalFrames / fps.fps),
    '-y', job.output,
  );
  return args;
}

// ---------- runners ----------

const TAIL = 4000;

function run(cmd: string, args: string[], onStdout?: (chunk: string) => void, timeoutMs = 90 * 60_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d: Buffer) => {
      const s = d.toString();
      if (onStdout) onStdout(s); else stdout = (stdout + s).slice(-200_000);
    });
    p.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-TAIL); });
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}

/** Runs ffmpeg; `onProgress(seconds)` fires from the -progress stream. */
export async function runFfmpeg(args: string[], onProgress?: (outSeconds: number) => void): Promise<void> {
  let buf = '';
  const res = await run('ffmpeg', args, (chunk) => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const l of lines) {
      const m = /^out_time_(?:us|ms)=(\d+)/.exec(l);
      if (m) onProgress?.(Number(m[1]) / 1e6);
    }
  });
  if (res.code !== 0) {
    // errors only (loglevel error): our temp file names, never clip names
    console.error(`ffmpeg exit ${res.code}: ${res.stderr.split('\n').slice(-6).join(' | ').slice(0, 800)}`);
    throw new RenderError('Рендерирането на видеото не успя. Опитай пак или пусни заданието отново.', 'ffmpeg');
  }
}

export interface ProbeResult { width: number; height: number; hasAudio: boolean; durationS: number }

/** Displayed size (rotation applied), audio presence and duration of a media file. */
export async function probeFile(file: string): Promise<ProbeResult> {
  const res = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  if (res.code !== 0) throw new RenderError('Клип не може да се прочете. Пусни заданието отново.', 'probe');
  return parseProbe(res.stdout);
}

interface ProbeStream { codec_type?: string; width?: number; height?: number; tags?: { rotate?: string }; side_data_list?: Array<{ rotation?: number }>; disposition?: { attached_pic?: number } }

export function parseProbe(json: string): ProbeResult {
  let d: { streams?: ProbeStream[]; format?: { duration?: string } };
  try { d = JSON.parse(json); } catch { throw new RenderError('Клип не може да се прочете. Пусни заданието отново.', 'probe'); }
  const streams = d.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!v?.width || !v.height) throw new RenderError('Клип няма видео. Пусни заданието отново.', 'probe_novideo');
  const rot = Math.abs(Number(v.side_data_list?.find((s) => s.rotation != null)?.rotation ?? v.tags?.rotate ?? 0)) % 180;
  const swap = rot === 90;
  return {
    width: swap ? v.height : v.width,
    height: swap ? v.width : v.height,
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    durationS: Number(d.format?.duration ?? 0) || 0,
  };
}
