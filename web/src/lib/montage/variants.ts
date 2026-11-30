// Variant builder for v4 stage 1: pure, no DOM, no canvas. Used by the renderer and by the web.
import type { EditClip, EditTake } from '../../types/db';
import { buildCut, type CutPlan, HANDLE_S } from './cut';
import type { FpsInfo } from './timecode';

export type VariantKind = 'main' | 'short' | 'hook' | 'alt' | 'custom';

/** One entry of edit_variants.items. in_s and out_s are clip times of the take, before handles. */
export interface VariantItem {
  line_idx: number;
  take_id: number;
  clip_id: number;
  in_s: number;
  out_s: number;
}

export interface VariantDraft {
  name: string;
  kind: VariantKind;
  items: VariantItem[];
  duration_s: number;
}

export const VARIANT_NAMES: Record<VariantKind, string> = {
  main: 'Основен',
  short: 'Кратък',
  hook: 'Друг hook',
  alt: 'Други дублове',
  custom: 'Мой вариант',
};

/** The short variant is cut down to this many seconds. */
export const SHORT_MAX_S = 30;

type TakeLike = Pick<EditTake, 'id' | 'line_idx' | 'clip_id' | 'start_s' | 'end_s' | 'text' | 'score' | 'rank' | 'chosen'>;

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Duration of one item with handles on both sides (clip bounds are not known here). */
export const itemDuration = (it: Pick<VariantItem, 'in_s' | 'out_s'>): number => it.out_s - it.in_s + 2 * HANDLE_S;

/** Sum of the item durations, rounded to milliseconds. */
export const variantDuration = (items: Array<Pick<VariantItem, 'in_s' | 'out_s'>>): number =>
  round3(items.reduce((s, it) => s + itemDuration(it), 0));

const toItem = (t: TakeLike): VariantItem => ({
  line_idx: t.line_idx, take_id: t.id, clip_id: t.clip_id, in_s: t.start_s, out_s: t.end_s,
});

/** Takes grouped by line, best rank first. */
function byLine(takes: TakeLike[]): Map<number, TakeLike[]> {
  const m = new Map<number, TakeLike[]>();
  for (const t of takes) {
    const arr = m.get(t.line_idx);
    if (arr) arr.push(t); else m.set(t.line_idx, [t]);
  }
  for (const arr of m.values()) arr.sort((a, b) => a.rank - b.rank || a.id - b.id);
  return m;
}

/** The take used for a line: the explicit choice if valid, else the chosen one, else rank 1 (the best ranked). */
function pickTake(cands: TakeLike[], choice?: number): TakeLike {
  if (choice != null) {
    const c = cands.find((t) => t.id === choice);
    if (c) return c;
  }
  return cands.find((t) => t.chosen) ?? cands[0];
}

interface Line { idx: number; take: TakeLike; cands: TakeLike[] }

function lines(takes: TakeLike[], choices?: Record<number, number> | Map<number, number>): Line[] {
  const get = (idx: number) => (choices instanceof Map ? choices.get(idx) : choices?.[idx]);
  return [...byLine(takes).entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([idx, cands]) => ({ idx, cands, take: pickTake(cands, get(idx)) }));
}

const draft = (kind: VariantKind, ls: Array<{ take: TakeLike }>, name?: string): VariantDraft => {
  const items = ls.map((l) => toItem(l.take));
  return { name: name ?? VARIANT_NAMES[kind], kind, items, duration_s: variantDuration(items) };
};

const sameItems = (a: VariantItem[], b: VariantItem[]) =>
  a.length === b.length && a.every((x, i) => x.take_id === b[i].take_id);

const endsWithQuestion = (s: string | undefined) => !!s && /\?["'”’»)\s]*$/u.test(s.trim());

/** Short: drop the lowest scoring line (never the first, the last or a CTA line) until the total fits SHORT_MAX_S. */
function shortLines(ls: Line[], cta: Set<number>): Line[] {
  const cur = [...ls];
  const total = () => cur.reduce((s, l) => s + itemDuration(toItem(l.take)), 0);
  while (total() > SHORT_MAX_S && cur.length > 2) {
    let drop = -1;
    for (let i = 1; i < cur.length - 1; i++) {
      if (cta.has(cur[i].idx)) continue;
      if (drop < 0 || cur[i].take.score < cur[drop].take.score) drop = i;
    }
    if (drop < 0) break; // only first, last and CTA lines are left
    cur.splice(drop, 1);
  }
  return cur;
}

/**
 * Hook: a line ending in "?" (the best scoring one), else the best scoring line among lines 2..n, moved to the front.
 * A CTA line is never the hook and stays last (several CTA lines keep their order at the end). Null when there is no hook.
 */
function hookLines(ls: Line[], cta: Set<number>, scriptLines?: string[]): Line[] | null {
  const text = (l: Line) => scriptLines?.[l.idx] ?? l.take.text;
  const best = (cands: Line[]) => cands.reduce((a, b) => (b.take.score > a.take.score ? b : a));
  const questions = ls.filter((l) => !cta.has(l.idx) && endsWithQuestion(text(l)));
  const others = ls.slice(1).filter((l) => !cta.has(l.idx));
  const pool = questions.length ? questions : others;
  if (!pool.length) return null;
  const pick = best(pool);
  const rest = ls.filter((l) => l !== pick);
  return [pick, ...rest.filter((l) => !cta.has(l.idx)), ...rest.filter((l) => cta.has(l.idx))];
}

/**
 * The default variants of a job in order: main, short, hook. `takes` are all takes of the job; each line uses its chosen
 * take (rank 1 if none is marked). Lines without any take are skipped; no takes at all gives no variants.
 * `ctaLines` are the line indices marked `[CTA]` in the script: Short never drops them, Hook keeps them last.
 */
export function buildDefaultVariants(takes: TakeLike[], scriptLines?: string[], ctaLines?: Iterable<number>): VariantDraft[] {
  const ls = lines(takes);
  if (!ls.length) return [];
  const cta = new Set(ctaLines ?? []);
  const main = draft('main', ls);
  const out: VariantDraft[] = [main];
  if (main.duration_s > SHORT_MAX_S) {
    const s = draft('short', shortLines(ls, cta));
    if (!sameItems(s.items, main.items)) out.push(s);
  }
  if (ls.length >= 3) {
    const order = hookLines(ls, cta, scriptLines);
    const h = order ? draft('hook', order) : null;
    if (h && !sameItems(h.items, main.items)) out.push(h);
  }
  return out;
}

/** "Други дублове": the rank 2 take per line where there is one, the chosen take elsewhere. Null if no line has a rank 2. */
export function buildAltVariant(takes: TakeLike[]): VariantDraft | null {
  const ls = lines(takes);
  let any = false;
  const picked = ls.map((l) => {
    const second = l.cands.find((t) => t.rank === 2);
    if (second) { any = true; return { take: second }; }
    return { take: l.take };
  });
  return any ? draft('alt', picked) : null;
}

/**
 * "Направи вариант от избора": all lines in script order with the given choices (line_idx to take_id); lines without a
 * (valid) choice use the chosen take, then rank 1. Null if there are no takes.
 */
export function buildCustomVariant(
  takes: TakeLike[], choices?: Record<number, number> | Map<number, number>, name: string = VARIANT_NAMES.custom,
): VariantDraft | null {
  const ls = lines(takes, choices);
  return ls.length ? draft('custom', ls, name) : null;
}

/**
 * Cut plan for a variant: items in their order laid back to back, handles clamped to the clip like the FCPXML export.
 * The take rows give the text and the clip rows the bounds; in_s and out_s of the item win over the take's own range.
 */
export function variantCutPlan(clips: EditClip[], takes: EditTake[], items: VariantItem[], fps: FpsInfo): CutPlan {
  const takeById = new Map(takes.map((t) => [t.id, t]));
  const synthetic: EditTake[] = [];
  const order: number[] = [];
  items.forEach((it, i) => {
    const base = takeById.get(it.take_id);
    const t: EditTake = {
      id: it.take_id, job_id: base?.job_id ?? '', line_idx: i, clip_id: it.clip_id, start_s: it.in_s, end_s: it.out_s,
      text: base?.text ?? '', similarity: base?.similarity ?? 0, fillers: base?.fillers ?? 0, restarts: base?.restarts ?? 0,
      words_per_sec: base?.words_per_sec ?? null, score: base?.score ?? 0, rank: 1, chosen: true,
    };
    synthetic.push(t);
    order.push(it.line_idx);
  });
  // buildCut orders by line_idx, so the position in the variant is used as the line and mapped back afterwards.
  const plan = buildCut(clips, synthetic, fps);
  return { ...plan, items: plan.items.map((it) => ({ ...it, lineIdx: order[it.lineIdx] })) };
}
