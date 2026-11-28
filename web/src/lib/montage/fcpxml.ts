import type { EditClip, EditSegment } from '../../types/db';
import type { CaptionStill } from './captions';
import type { CutPlan } from './cut';
import {
  clipStartRat, type FpsInfo, fpsInfo, framesRat, framesStr, ratAdd, ratStr, toFrames, toFramesFloor,
} from './timecode';

const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

/** Escape text for an XML attribute value (also collapses whitespace, newlines are not safe in attributes). */
export function xmlAttr(s: string): string {
  return s
    .replace(INVALID_XML, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Clip file name as a file URL; DaVinci relinks by file name, so only the name matters. */
export const mediaSrc = (name: string): string => `file:///${encodeURIComponent(name)}`;

/** Caption PNG as a file URL, keeping its folder (captions/...) so a relink to the export folder finds it. */
export const stillSrc = (file: string): string => `file:///${file.split('/').map(encodeURIComponent).join('/')}`;

const SEQ_W = 1080;
const SEQ_H = 1920;


class Resources {
  private formats = new Map<string, string>();
  private assets = new Map<number, string>();
  private n = 1;
  readonly xml: string[] = [];
  constructor(readonly seq: FpsInfo) {
    this.xml.push(`    <format id="r1" name="${xmlAttr(`Reels ${SEQ_W}x${SEQ_H} ${seq.label}p`)}" frameDuration="${framesStr(1, seq)}" width="${SEQ_W}" height="${SEQ_H}" colorSpace="1-1-1 (Rec. 709)"/>`);
  }
  private format(clip: EditClip): string {
    const f = clip.fps ? fpsInfo(clip.fps) : this.seq;
    const w = clip.width ?? SEQ_W, h = clip.height ?? SEQ_H;
    const key = `${w}x${h}@${f.label}`;
    let id = this.formats.get(key);
    if (!id) {
      id = `r${++this.n}`;
      this.formats.set(key, id);
      this.xml.push(`    <format id="${id}" name="${xmlAttr(`Clip ${w}x${h} ${f.label}p`)}" frameDuration="${framesStr(1, f)}" width="${w}" height="${h}"/>`);
    }
    return id;
  }
  private stillFmt: string | null = null;
  private stills = new Map<string, string>();
  /** Image asset for a caption PNG. Stills share one format of their own (no frame duration). */
  still(file: string): string {
    const known = this.stills.get(file);
    if (known) return known;
    if (!this.stillFmt) {
      this.stillFmt = `r${++this.n}`;
      this.xml.push(`    <format id="${this.stillFmt}" name="${xmlAttr(`FFVideoFormat${SEQ_W}x${SEQ_H}`)}" width="${SEQ_W}" height="${SEQ_H}" colorSpace="1-1-1 (Rec. 709)"/>`);
    }
    const id = `r${++this.n}`;
    this.stills.set(file, id);
    const base = file.split('/').pop() ?? file;
    this.xml.push(
      `    <asset id="${id}" name="${xmlAttr(base)}" start="0s" duration="0s" hasVideo="1" format="${this.stillFmt}">`,
      `      <media-rep kind="original-media" src="${xmlAttr(stillSrc(file))}"/>`,
      '    </asset>',
    );
    return id;
  }
  asset(clip: EditClip): string {
    const known = this.assets.get(clip.id);
    if (known) return known;
    const fmt = this.format(clip);
    const id = `r${++this.n}`;
    this.assets.set(clip.id, id);
    const f = clip.fps ? fpsInfo(clip.fps) : this.seq;
    const dur = framesStr(Math.max(1, toFrames(clip.duration_s, f)), f);
    const start = ratStr(clipStartRat(clip, this.seq));
    const audio = clip.has_audio ? ' audioSources="1" audioChannels="2" audioRate="48000"' : '';
    this.xml.push(
      `    <asset id="${id}" name="${xmlAttr(clip.name)}" start="${start}" duration="${dur}" hasVideo="1" hasAudio="${clip.has_audio ? 1 : 0}" format="${fmt}"${audio}>`,
      `      <media-rep kind="original-media" src="${xmlAttr(mediaSrc(clip.name))}"/>`,
      '    </asset>',
    );
    return id;
  }
}

function wrap(title: string, res: Resources, durationStr: string, spine: string[]): string {
  const name = xmlAttr(title);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.9">',
    '  <resources>',
    ...res.xml,
    '  </resources>',
    '  <library>',
    `    <event name="${name}">`,
    `      <project name="${name}">`,
    `        <sequence format="r1" duration="${durationStr}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
    '          <spine>',
    ...spine,
    '          </spine>',
    '        </sequence>',
    '      </project>',
    '    </event>',
    '  </library>',
    '</fcpxml>',
    '',
  ].join('\n');
}

/** The cut timeline: one asset-clip per chosen take in script line order, a marker with the line text on each. */
export function buildCutFcpxml(title: string, plan: CutPlan, scriptLines: string[], captions: CaptionStill[] = []): string {
  const res = new Resources(plan.fps);
  const spine: string[] = [];
  const oneFrame = framesStr(1, plan.fps);
  const byHost = new Map<number, CaptionStill[]>();
  if (plan.items.length) for (const st of captions) {
    const h = hostIndex(plan, st.startFrame);
    byHost.set(h, [...(byHost.get(h) ?? []), st]);
  }
  for (const [idx, it] of plan.items.entries()) {
    const ref = res.asset(it.clip);
    // The in-point lives in the source clip's timebase: snap it to the clip's own frames
    // (a 25p clip on a 29.97 timeline must not start between two of its frames).
    const clipFps = it.clip.fps ? fpsInfo(it.clip.fps) : plan.fps;
    const inSec = (it.inFrames * plan.fps.num) / plan.fps.den;
    const start = ratAdd(clipStartRat(it.clip, plan.fps), framesRat(toFrames(inSec, clipFps), clipFps));
    const label = `${it.lineIdx + 1}. ${scriptLines[it.lineIdx] ?? it.take.text}`;
    // Caption stills start inside this clip: connected on lane 1, offset in this clip's source time.
    const hosted = (byHost.get(idx) ?? []).map((st) => {
      const at = ratAdd(start, framesRat(st.startFrame - it.offsetFrames, plan.fps));
      return stillXml(res, st, ratStr(at), plan.fps, '              ');
    });
    spine.push(
      `            <asset-clip ref="${ref}" name="${xmlAttr(it.clip.name)}" offset="${framesStr(it.offsetFrames, plan.fps)}" start="${ratStr(start)}" duration="${framesStr(it.durFrames, plan.fps)}" tcFormat="NDF">`,
      ...hosted,
      `              <marker start="${ratStr(start)}" duration="${oneFrame}" value="${xmlAttr(label)}"/>`,
      '            </asset-clip>',
    );
  }
  return wrap(title, res, framesStr(plan.totalFrames, plan.fps), spine);
}

/** Which spine item hosts a still: the last item starting at or before the still's first frame (else the first). */
export function hostIndex(plan: CutPlan, startFrame: number): number {
  let host = 0;
  plan.items.forEach((it, i) => { if (it.offsetFrames <= startFrame) host = i; });
  return host;
}

function stillXml(res: Resources, st: CaptionStill, offset: string, fps: FpsInfo, pad: string): string {
  const ref = res.still(st.file);
  const name = xmlAttr(st.file.split('/').pop() ?? st.file);
  return `${pad}<video ref="${ref}" lane="1" name="${name}" offset="${offset}" start="0s" duration="${framesStr(st.durFrames, fps)}"/>`;
}

/** Captions alone: one gap as long as the timeline with every caption still connected on lane 1. */
export function buildCaptionsOnlyFcpxml(title: string, fps: FpsInfo, totalFrames: number, stills: CaptionStill[]): string {
  const res = new Resources(fps);
  const dur = framesStr(Math.max(1, totalFrames), fps);
  const spine = [
    `            <gap name="Captions" offset="0s" start="0s" duration="${dur}">`,
    ...stills.map((st) => stillXml(res, st, framesStr(st.startFrame, fps), fps, '              ')),
    '            </gap>',
  ];
  return wrap(title, res, dur, spine);
}

/** Every clip in sort order, a marker at the start of each transcript segment with its text. */
export function buildAllClipsFcpxml(title: string, clips: EditClip[], segments: EditSegment[], fps: FpsInfo): string {
  const res = new Resources(fps);
  const spine: string[] = [];
  const oneFrame = framesStr(1, fps);
  const sorted = [...clips].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  let offset = 0;
  for (const clip of sorted) {
    const ref = res.asset(clip);
    const durFrames = Math.max(1, toFramesFloor(clip.duration_s, fps));
    const tc = clipStartRat(clip, fps);
    const markers = segments
      .filter((s) => s.clip_id === clip.id)
      .sort((a, b) => a.idx - b.idx)
      .map((s) => {
        const f = Math.min(Math.max(0, toFrames(s.start_s, fps)), durFrames - 1);
        return `              <marker start="${ratStr(ratAdd(tc, framesRat(f, fps)))}" duration="${oneFrame}" value="${xmlAttr(s.text)}"/>`;
      });
    spine.push(
      `            <asset-clip ref="${ref}" name="${xmlAttr(clip.name)}" offset="${framesStr(offset, fps)}" start="${ratStr(tc)}" duration="${framesStr(durFrames, fps)}" tcFormat="NDF"${markers.length ? '>' : '/>'}`,
      ...(markers.length ? [...markers, '            </asset-clip>'] : []),
    );
    offset += durFrames;
  }
  return wrap(title, res, framesStr(offset, fps), spine);
}

