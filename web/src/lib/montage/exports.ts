import type { EditClip, EditJobDetail, EditSegment } from '../../types/db';
import { buildCaptionCues, buildCaptionSrt, type CaptionCue, type CaptionStill, planStills } from './captions';
import { captionStyleOf } from './captionStyles';
import { clipSubtitleGroups, buildCut, type CutPlan } from './cut';
import { buildAllClipsFcpxml, buildCutFcpxml } from './fcpxml';
import { buildSrt } from './srt';
import { clock, type FpsInfo, pickTimelineFps } from './timecode';

/** Safe file name part: no path characters, spaces become underscores, Cyrillic is kept. */
export function safeName(name: string, fallback = 'montage'): string {
  const s = name
    .replace(/\.[A-Za-z0-9]{2,4}$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001F]+/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/^\.+/, '');
  return s.slice(0, 80) || fallback;
}

/** Plain transcript of a clip: one line per segment with its position. */
export function clipTranscriptTxt(clip: EditClip, segments: EditSegment[]): string {
  const lines = segments
    .filter((s) => s.clip_id === clip.id)
    .sort((a, b) => a.idx - b.idx)
    .map((s) => `[${clock(s.start_s)}] ${s.text}`);
  return `${clip.name}\r\n\r\n${lines.join('\r\n')}\r\n`;
}

export interface ExportFile { name: string; mime: string; content: string }

export interface ExportBundle {
  fps: FpsInfo;
  plan: CutPlan;
  /** Caption cues of the cut in the job's style, and the stills that cover them on the timeline. */
  cues: CaptionCue[];
  stills: CaptionStill[];
  hasCut: boolean;
  cutFcpxml: ExportFile | null;
  cutSrt: ExportFile | null;
  allClipsFcpxml: ExportFile;
  perClip: Array<{ clip: EditClip; srt: ExportFile; txt: ExportFile }>;
}

const XML = 'application/xml';
const SRT = 'application/x-subrip';
const TXT = 'text/plain';

/** Everything the export panel can download, built from the job's rows. */
export function buildExports(detail: EditJobDetail, fpsOverride?: number | null): ExportBundle {
  const { job, clips, segments, takes } = detail;
  const fps = pickTimelineFps(fpsOverride ?? job.timeline_fps, clips);
  const base = safeName(job.title);
  const plan = buildCut(clips, takes, fps);
  const hasCut = plan.items.length > 0;
  const style = captionStyleOf(job.caption_style);
  const cues = buildCaptionCues(plan, segments, style);
  const used = new Set<string>();
  const unique = (name: string) => {
    let n = name, i = 2;
    while (used.has(n)) n = `${name}_${i++}`;
    used.add(n);
    return n;
  };
  return {
    fps,
    plan,
    cues,
    stills: planStills(cues, style, fps),
    hasCut,
    cutFcpxml: hasCut ? { name: `${base}_timeline.fcpxml`, mime: XML, content: buildCutFcpxml(job.title, plan, job.script_lines) } : null,
    cutSrt: hasCut ? { name: `${base}.srt`, mime: SRT, content: buildCaptionSrt(cues, style) } : null,
    allClipsFcpxml: { name: `${base}_all-clips.fcpxml`, mime: XML, content: buildAllClipsFcpxml(job.title, clips, segments, fps) },
    perClip: [...clips].sort((a, b) => a.sort_order - b.sort_order).map((clip) => {
      const n = unique(safeName(clip.name, `clip_${clip.id}`));
      return {
        clip,
        srt: { name: `${n}.srt`, mime: SRT, content: buildSrt(clipSubtitleGroups(segments, clip.id)) },
        txt: { name: `${n}.txt`, mime: TXT, content: clipTranscriptTxt(clip, segments) },
      };
    }),
  };
}

/** Trigger a browser download. */
export function downloadFile(file: ExportFile): void {
  const blob = new Blob([file.content], { type: `${file.mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** All files in one zip (fflate is loaded on demand). */
export async function downloadZip(zipName: string, files: ExportFile[]): Promise<void> {
  const { zipSync, strToU8 } = await import('fflate');
  const data: Record<string, Uint8Array> = {};
  for (const f of files) data[f.name] = strToU8(f.content);
  const bytes = zipSync(data, { level: 6 });
  const blob = new Blob([bytes as BlobPart], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = zipName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function allFiles(b: ExportBundle): ExportFile[] {
  return [
    ...(b.cutFcpxml ? [b.cutFcpxml] : []),
    ...(b.cutSrt ? [b.cutSrt] : []),
    b.allClipsFcpxml,
    ...b.perClip.flatMap((c) => [c.srt, c.txt].map((f) => ({ ...f, name: `clips/${f.name}` }))),
  ];
}
