// ffmpeg and ffprobe: argument builder (pure, tested) and runners.
import { spawn } from 'node:child_process';
import { RenderError } from './types';

export const AUDIO_RATE = 48000;

/**
 * "Cover" the other way round: the region of the source that has the aspect of the output frame, centred (even numbers,
 * so 4:2:0 chroma stays aligned). Cropping first and scaling the small region is much cheaper than scaling up and cropping.
 */
export interface SourceCrop { cropW: number; cropH: number; cropX: number; cropY: number }

export function sourceCrop(width: number, height: number, outW: number, outH: number): SourceCrop {
  const even = (n: number) => Math.max(2, 2 * Math.floor(n / 2));
  let cropW = width;
  let cropH = height;
  if (width * outH > height * outW) cropW = even(Math.min(width, Math.round((height * outW) / outH)));
  else if (width * outH < height * outW) cropH = even(Math.min(height, Math.round((width * outH) / outW)));
  cropW = even(cropW);
  cropH = even(cropH);
  return { cropW, cropH, cropX: 2 * Math.floor((width - cropW) / 4), cropY: 2 * Math.floor((height - cropH) / 4) };
}

/** What the renderer knows about a downloaded clip (from ffprobe, displayed size after rotation). */
export interface SourceInfo { file: string; width: number; height: number; hasAudio: boolean; hdr?: boolean }

// ---------- runners ----------

const TAIL = 12000;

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

/** Runs ffmpeg and returns what it printed on stderr (for loudnorm's JSON); throws a RenderError on a non zero exit. */
export async function runFfmpegCapture(args: string[]): Promise<string> {
  const res = await run('ffmpeg', args);
  if (res.code !== 0) {
    console.error(`ffmpeg exit ${res.code}: ${res.stderr.split('\n').slice(-4).join(' | ').slice(0, 600)}`);
    throw new RenderError('Измерването на звука не успя. Опитай пак.', 'ffmpeg_measure');
  }
  return res.stderr;
}

export interface ProbeResult { width: number; height: number; hasAudio: boolean; durationS: number; fps: number; colorTransfer: string | null; hdr: boolean }

export const isHdrTransfer = (t: string | null | undefined): boolean => t === 'arib-std-b67' || t === 'smpte2084';

/** Displayed size (rotation applied), audio presence and duration of a media file. */
export async function probeFile(file: string): Promise<ProbeResult> {
  const res = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  if (res.code !== 0) throw new RenderError('Клип не може да се прочете. Пусни заданието отново.', 'probe');
  return parseProbe(res.stdout);
}

interface ProbeStream { codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; color_transfer?: string; tags?: { rotate?: string }; side_data_list?: Array<{ rotation?: number }>; disposition?: { attached_pic?: number } }

const rational = (r: string | undefined): number => {
  const m = /^(\d+)\/(\d+)$/.exec(r ?? '');
  return m && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : 0;
};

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
    fps: rational(v.avg_frame_rate) || rational(v.r_frame_rate),
    colorTransfer: v.color_transfer ?? null,
    hdr: isHdrTransfer(v.color_transfer),
  };
}
