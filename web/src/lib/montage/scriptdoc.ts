// Script format ("сценарий") v1. Pure, no DOM: used by the web form and by the renderer.
// Spec: docs/ARCHITECTURE.md, "v5 phase 0+1 > Script format".
import { splitScript } from './script';

export type ScriptZoom = 'авто' | 'не';
export type ScriptTransition = 'cut' | 'fade' | 'whip' | 'punch';

export interface ScriptMeta {
  /** Caption style from the front matter (`стил: A|B`), if given. */
  style?: 'A' | 'B';
  /** Automatic jump-cut zoom alternation (`зуум: авто|не`), default 'авто'. */
  zoom: ScriptZoom;
  /** Name of a brand LUT (`лут: <name>`), if given. */
  lut?: string;
}

export interface ScriptLine {
  /** Index in `ScriptDoc.lines`, also the `line_idx` of takes. */
  idx: number;
  scene: number;
  speaker: string | null;
  /** Spoken text: tags and `**` removed, whitespace collapsed. */
  text: string;
  /** Word indices in `text` (split on whitespace) that were wrapped in `**`. */
  emphasis: number[];
  zoom: boolean;
  cta: boolean;
  overlayText: string | null;
  broll: { id: string; description: string } | null;
  /** `старт|спад|стоп|удар` or whatever the author wrote; rendered in a later phase. */
  music: string | null;
}

/**
 * The boundary after line `afterLine` (-1 = before the first line). Only boundaries that carry something are listed
 * (a plain cut with no sound and no pause has no entry).
 */
export interface ScriptBoundary {
  afterLine: number;
  transition: ScriptTransition;
  sfx: string[];
  pauseS: number;
}

export interface ScriptDoc {
  meta: ScriptMeta;
  lines: ScriptLine[];
  boundaries: ScriptBoundary[];
  warnings: string[];
}

export const MAX_PAUSE_S = 5;
const TRANSITIONS: ScriptTransition[] = ['cut', 'fade', 'whip', 'punch'];

const SPEAKER_RE = /^[\p{L} ]{1,20}$/u;
const HEADING_RE = /^#+\s*(.*)$/u;
const SCENE_NO_RE = /^(?:сцена|scene|sc\.?)?\s*(\d{1,3})\b/iu;
const TAG_RE = /\[([^\[\]]*)\]/g;
const ONLY_TAGS_RE = /^(?:\s*\[[^\[\]]*\]\s*)+$/u;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

interface Tag { raw: string; name: string; arg: string }

/** `[текст: abc]` -> name `текст`, arg `abc`; `[пауза 0.4]` -> name `пауза`, arg `0.4`; `[зуум]` -> name `зуум`. */
function parseTag(inner: string): Tag {
  const raw = inner.trim();
  const m = /^([^\s:：]+)\s*[:：]?\s*(.*)$/su.exec(raw);
  return { raw, name: (m?.[1] ?? raw).toLowerCase(), arg: clean(m?.[2] ?? '') };
}

/** Removes `[...]` groups from a line; returns what is left and the tags in order. */
function takeTags(s: string): { rest: string; tags: Tag[] } {
  const tags: Tag[] = [];
  const rest = s.replace(TAG_RE, (_m, inner: string) => { tags.push(parseTag(inner)); return ' '; });
  return { rest, tags };
}

/** `**дума**` markers out of a line, giving the clean words and which of them were emphasised. */
function splitEmphasis(s: string): { text: string; emphasis: number[]; unbalanced: boolean } {
  let out = '';
  const flags: boolean[] = []; // per output character
  let on = false;
  for (let i = 0; i < s.length;) {
    if (s[i] === '*' && s[i + 1] === '*') {
      on = !on;
      i += 2;
      while (s[i] === '*') i++;
      continue;
    }
    out += s[i];
    flags.push(on);
    i++;
  }
  const emphasis: number[] = [];
  let wordNo = -1;
  let inWord = false;
  let wordHit = false;
  let text = '';
  const wordsOut: string[] = [];
  let cur = '';
  const flush = () => {
    if (inWord) {
      wordsOut.push(cur);
      if (wordHit) emphasis.push(wordNo);
    }
    inWord = false;
    wordHit = false;
    cur = '';
  };
  for (let i = 0; i < out.length; i++) {
    if (/\s/u.test(out[i])) { flush(); continue; }
    if (!inWord) { inWord = true; wordNo++; }
    cur += out[i];
    if (flags[i]) wordHit = true;
  }
  flush();
  text = wordsOut.join(' ');
  return { text, emphasis, unbalanced: on };
}

/** Speaker and text of a spoken line. A speaker is up to 20 letters/spaces, uppercase, before the first colon. */
function splitSpeaker(s: string): { speaker: string | null; text: string } {
  const i = s.indexOf(':');
  if (i > 0) {
    const head = s.slice(0, i).trim();
    if (head && SPEAKER_RE.test(head) && /\p{L}/u.test(head) && head === head.toUpperCase() && head !== head.toLowerCase()) {
      return { speaker: head, text: s.slice(i + 1).trim() };
    }
  }
  return { speaker: null, text: s };
}

const parseSeconds = (arg: string): number | null => {
  const m = /^(\d+(?:[.,]\d+)?)\s*(?:сек\.?|с|s)?$/iu.exec(arg.trim());
  return m ? Number(m[1].replace(',', '.')) : null;
};

function parseFrontMatter(lines: string[], warnings: string[]): { meta: ScriptMeta; next: number } {
  const meta: ScriptMeta = { zoom: 'авто' };
  let first = 0;
  while (first < lines.length && !lines[first].trim()) first++;
  if (first >= lines.length || lines[first].trim() !== '---') return { meta, next: 0 };
  let end = -1;
  for (let i = first + 1; i < lines.length; i++) if (lines[i].trim() === '---') { end = i; break; }
  if (end < 0) {
    warnings.push('Началото „---“ няма край. Игнорирам го като настройки.');
    return { meta, next: 0 };
  }
  for (let i = first + 1; i < end; i++) {
    const line = lines[i].replace(/(^|\s)#.*$/u, '').trim();
    if (!line) continue;
    const m = /^([^:：]+)[:：]\s*(.*)$/u.exec(line);
    if (!m) { warnings.push(`Настройка без стойност: „${line}“.`); continue; }
    const key = m[1].trim().toLowerCase();
    const val = m[2].trim();
    if (key === 'стил' || key === 'style') {
      const v = val.toUpperCase();
      if (v === 'A' || v === 'А') meta.style = 'A';
      else if (v === 'B' || v === 'В' || v === 'Б') meta.style = 'B';
      else warnings.push(`Стилът „${val}“ не е A или B.`);
    } else if (key === 'зуум' || key === 'zoom') {
      const v = val.toLowerCase();
      if (['авто', 'auto', 'да'].includes(v)) meta.zoom = 'авто';
      else if (['не', 'no', 'off', 'изкл'].includes(v)) meta.zoom = 'не';
      else warnings.push(`Зуум „${val}“ не е „авто“ или „не“.`);
    } else if (key === 'лут' || key === 'lut') {
      if (val) meta.lut = val;
    } else {
      warnings.push(`Непозната настройка „${m[1].trim()}“.`);
    }
  }
  return { meta, next: end + 1 };
}

/** True if a script has no structure at all: no front matter, scenes, tags, speakers, emphasis or comments. */
function isPlain(lines: string[]): boolean {
  const body = lines.filter((l) => l.trim());
  if (!body.length) return true;
  if (body[0].trim() === '---') return false;
  return body.every((l) => {
    const t = l.trim();
    if (t.startsWith('#') || t.startsWith('//') || t.includes('[') || t.includes('**')) return false;
    return splitSpeaker(t).speaker === null;
  });
}

const emptyLine = (idx: number, scene: number, text: string): ScriptLine => ({
  idx, scene, speaker: null, text, emphasis: [], zoom: false, cta: false, overlayText: null, broll: null, music: null,
});

/** Parses the text of a script. Never throws; problems end up in `warnings`. */
export function parseScriptDoc(input: string | null | undefined): ScriptDoc {
  const src = (input ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const rows = src.split('\n');
  const warnings: string[] = [];
  const { meta, next } = parseFrontMatter(rows, warnings);
  const body = rows.slice(next);

  // Legacy: a plain script with no tags is split exactly like before (sentences, long lines at a comma).
  if (next === 0 && isPlain(body)) {
    return { meta, lines: splitScript(src).map((text, i) => emptyLine(i, 1, text)), boundaries: [], warnings };
  }

  const lines: ScriptLine[] = [];
  const bounds = new Map<number, ScriptBoundary>();
  const boundary = (afterLine: number): ScriptBoundary => {
    let b = bounds.get(afterLine);
    if (!b) { b = { afterLine, transition: 'cut', sfx: [], pauseS: 0 }; bounds.set(afterLine, b); }
    return b;
  };
  let scene = 1;
  let sceneSeen = false;
  // Tags that belong to the next spoken line.
  let pending: { overlayText?: string; broll?: ScriptLine['broll']; music?: string } = {};

  /** Applies a tag; `target` is the spoken line it is attached to (null when it stands alone). */
  const apply = (tag: Tag, target: ScriptLine | null, inline: boolean, lineNo: number) => {
    const where = `ред ${lineNo}`;
    const prev = lines.length - 1;
    switch (tag.name) {
      case 'зуум': case 'zoom': {
        const t = inline ? target : lines[prev];
        if (t) t.zoom = true; else warnings.push(`[зуум] без реплика (${where}).`);
        return;
      }
      case 'cta': {
        const t = inline ? target : lines[prev];
        if (t) t.cta = true; else warnings.push(`[CTA] без реплика (${where}).`);
        return;
      }
      case 'текст': case 'text': {
        if (!tag.arg) { warnings.push(`[текст:] е празен (${where}).`); return; }
        if (inline && target) target.overlayText = tag.arg; else pending.overlayText = tag.arg;
        return;
      }
      case 'б-рол': case 'broll': case 'b-roll': {
        if (!tag.arg) { warnings.push(`[Б-рол:] е празен (${where}).`); return; }
        const m = /^(\S+)\s*(.*)$/u.exec(tag.arg);
        const v = { id: m?.[1] ?? tag.arg, description: m?.[2] ?? '' };
        if (inline && target) target.broll = v; else pending.broll = v;
        return;
      }
      case 'музика': case 'music': {
        if (!tag.arg) { warnings.push(`[музика:] е празен (${where}).`); return; }
        if (inline && target) target.music = tag.arg; else pending.music = tag.arg;
        return;
      }
      case 'преход': case 'transition': {
        const v = tag.arg.toLowerCase() as ScriptTransition;
        if (!TRANSITIONS.includes(v)) { warnings.push(`Непознат преход „${tag.arg}“ (${where}). Има cut, fade, whip, punch.`); return; }
        boundary(prev).transition = v;
        return;
      }
      case 'звук': case 'sfx': {
        if (!tag.arg) { warnings.push(`[звук:] е празен (${where}).`); return; }
        boundary(prev).sfx.push(tag.arg.toLowerCase());
        return;
      }
      case 'пауза': case 'pause': {
        const s = parseSeconds(tag.arg);
        if (s === null) { warnings.push(`Паузата „${tag.arg}“ не е число секунди (${where}).`); return; }
        if (s > MAX_PAUSE_S) warnings.push(`Паузата е ограничена до ${MAX_PAUSE_S} секунди (${where}).`);
        boundary(prev).pauseS += Math.min(s, MAX_PAUSE_S);
        return;
      }
      default:
        warnings.push(`Непознат таг [${tag.raw}] (${where}).`);
    }
  };

  const finishBoundaries = () => {
    for (const b of bounds.values()) {
      b.pauseS = Math.min(MAX_PAUSE_S, Math.round(b.pauseS * 1000) / 1000);
    }
  };

  body.forEach((rawLine, i) => {
    const lineNo = next + i + 1;
    const t = rawLine.trim();
    if (!t || t.startsWith('//')) return;

    const heading = HEADING_RE.exec(t);
    if (heading) {
      const m = SCENE_NO_RE.exec(heading[1].trim());
      if (m) scene = Number(m[1]);
      else if (sceneSeen || lines.length) scene += 1;
      sceneSeen = true;
      return;
    }

    if (ONLY_TAGS_RE.test(t)) {
      for (const tag of takeTags(t).tags) apply(tag, null, false, lineNo);
      return;
    }

    const { speaker, text: afterSpeaker } = splitSpeaker(t);
    const { rest, tags } = takeTags(afterSpeaker);
    const em = splitEmphasis(clean(rest));
    if (em.unbalanced) warnings.push(`Липсва затварящо ** (ред ${lineNo}).`);
    if (!em.text) {
      // Nothing is spoken (e.g. "МИТКО: [зуум]"): the tags stand alone.
      for (const tag of tags) apply(tag, null, false, lineNo);
      return;
    }
    const line: ScriptLine = {
      idx: lines.length, scene, speaker, text: em.text, emphasis: em.emphasis, zoom: false, cta: false,
      overlayText: pending.overlayText ?? null, broll: pending.broll ?? null, music: pending.music ?? null,
    };
    pending = {};
    lines.push(line);
    for (const tag of tags) apply(tag, line, true, lineNo);
  });

  if (pending.overlayText || pending.broll || pending.music) {
    warnings.push('Таг за следващата реплика стои накрая без реплика след него.');
  }
  finishBoundaries();
  const boundaries = [...bounds.values()]
    .filter((b) => b.transition !== 'cut' || b.sfx.length || b.pauseS > 0)
    .sort((a, b) => a.afterLine - b.afterLine);
  return { meta, lines, boundaries, warnings };
}

/** Lines the worker matches takes against (`edit_jobs.script_lines`). */
export const scriptLinesOf = (doc: ScriptDoc): string[] => doc.lines.map((l) => l.text);

/** True if the text uses anything of the v1 format (front matter, scenes, tags, speakers, emphasis, comments). */
export function hasScriptStructure(input: string | null | undefined): boolean {
  const rows = (input ?? '').replace(/\r\n?/g, '\n').split('\n');
  const { next } = parseFrontMatter(rows, []);
  return !(next === 0 && isPlain(rows));
}
