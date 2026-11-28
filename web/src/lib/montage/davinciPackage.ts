// The "video + captions" package for DaVinci: FCPXML with captions, captions-only FCPXML, SRT and the PNGs, as a zip.
import type { EditJobDetail } from '../../types/db';
import { captionStyleOf } from './captionStyles';
import { renderCaptionSet } from './captionRender';
import { buildCaptionsOnlyFcpxml, buildCutFcpxml } from './fcpxml';
import { buildExports, safeName } from './exports';
import { ensureFonts } from './fonts';

export interface PackageProgress { phase: 'fonts' | 'render' | 'zip'; done: number; total: number }

export interface DavinciPackage { zipName: string; bytes: Uint8Array; captionCount: number; pngCount: number }

/** Render everything and zip it. Throws FontsMissingError when the style's font is not uploaded. */
export async function buildDavinciPackage(
  detail: EditJobDetail, fpsOverride: number | null, onProgress?: (p: PackageProgress) => void,
): Promise<DavinciPackage> {
  const { job } = detail;
  const style = captionStyleOf(job.caption_style);
  const bundle = buildExports(detail, fpsOverride);
  if (!bundle.hasCut || bundle.cues.length === 0) throw new Error('Няма избрани дублове с говор за надписи.');
  onProgress?.({ phase: 'fonts', done: 0, total: 1 });
  await ensureFonts(style.id);

  const base = safeName(job.title);
  const pngs = await renderCaptionSet(bundle.cues, style, bundle.fps, (done, total) => onProgress?.({ phase: 'render', done, total }));
  onProgress?.({ phase: 'zip', done: 0, total: 1 });

  const { zipSync, strToU8 } = await import('fflate');
  const data: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  const put = (name: string, content: string) => { data[`${base}/${name}`] = [strToU8(content), { level: 6 }]; };
  put(`${base}_timeline.fcpxml`, buildCutFcpxml(job.title, bundle.plan, job.script_lines, bundle.stills));
  put(`${base}_captions_only.fcpxml`, buildCaptionsOnlyFcpxml(job.title, bundle.fps, bundle.plan.totalFrames, bundle.stills));
  put(`${base}.srt`, bundle.cutSrt?.content ?? '');
  for (const p of pngs) data[`${base}/${p.path}`] = [new Uint8Array(await p.blob.arrayBuffer()), { level: 0 }]; // PNG is already compressed
  const bytes = zipSync(data);
  return { zipName: `${base}.zip`, bytes, captionCount: bundle.cues.length, pngCount: pngs.length };
}

export function downloadBytes(name: string, bytes: Uint8Array, mime = 'application/zip'): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
