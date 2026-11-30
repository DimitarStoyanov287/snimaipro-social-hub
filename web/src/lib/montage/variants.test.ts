import { describe, expect, it } from 'vitest';
import { clipA, clipB } from './testData';
import { HANDLE_S } from './cut';
import { fpsInfo } from './timecode';
import { buildAltVariant, buildCustomVariant, buildDefaultVariants, itemDuration, variantCutPlan, variantDuration } from './variants';
import type { EditTake } from '../../types/db';

let nextId = 1;
/** A take of `len` seconds on a line. */
const T = (line: number, rank: number, o: Partial<EditTake> & { len?: number } = {}): EditTake => {
  const start = o.start_s ?? 1;
  const len = o.len ?? 4;
  return {
    id: nextId++, job_id: 'j', line_idx: line, clip_id: 1, start_s: start, end_s: o.end_s ?? start + len, text: `line ${line}`,
    similarity: 0.9, fillers: 0, restarts: 0, words_per_sec: 3, score: 0.8, rank, chosen: rank === 1, ...o,
  };
};
const lineOf = (v: { items: Array<{ line_idx: number }> }) => v.items.map((i) => i.line_idx);

describe('buildDefaultVariants', () => {
  it('no takes gives nothing', () => {
    expect(buildDefaultVariants([])).toEqual([]);
  });

  it('main has every line in script order with the chosen take and the duration with handles', () => {
    const t = [T(2, 1), T(0, 1, { len: 3 }), T(1, 1, { len: 5 })];
    const [main, ...rest] = buildDefaultVariants(t);
    expect(main.kind).toBe('main');
    expect(main.name).toBe('Основен');
    expect(lineOf(main)).toEqual([0, 1, 2]);
    expect(main.items[0]).toEqual({ line_idx: 0, take_id: t[1].id, clip_id: 1, in_s: 1, out_s: 4 });
    expect(main.duration_s).toBeCloseTo(3 + 5 + 4 + 6 * HANDLE_S, 3);
    expect(rest.every((v) => v.kind !== 'main')).toBe(true);
  });

  it('uses the chosen take, not rank 1, when they differ', () => {
    const a = T(0, 1, { chosen: false });
    const b = T(0, 2, { chosen: true, start_s: 8, end_s: 10 });
    const [main] = buildDefaultVariants([a, b]);
    expect(main.items[0].take_id).toBe(b.id);
  });

  it('falls back to rank 1 when no take is chosen', () => {
    const a = T(0, 2, { chosen: false });
    const b = T(0, 1, { chosen: false });
    const [main] = buildDefaultVariants([a, b]);
    expect(main.items[0].take_id).toBe(b.id);
  });

  it('skips lines without takes (gaps in line_idx)', () => {
    const v = buildDefaultVariants([T(0, 1), T(3, 1)]);
    expect(lineOf(v[0])).toEqual([0, 3]);
  });

  it('short: absent when main is at most 30 s', () => {
    const v = buildDefaultVariants([T(0, 1), T(1, 1), T(2, 1)]);
    expect(v.map((x) => x.kind)).not.toContain('short');
  });

  it('short: exactly 30 s is not shortened', () => {
    const per = (30 - 2 * HANDLE_S * 3) / 3;
    const v = buildDefaultVariants([T(0, 1, { len: per }), T(1, 1, { len: per }), T(2, 1, { len: per })]);
    expect(v[0].duration_s).toBeCloseTo(30, 2);
    expect(v.map((x) => x.kind)).not.toContain('short');
  });

  it('short: drops the lowest scoring lines, never first or last, until it fits', () => {
    const t = [
      T(0, 1, { len: 9, score: 0.1 }), T(1, 1, { len: 9, score: 0.5 }), T(2, 1, { len: 9, score: 0.3 }),
      T(3, 1, { len: 9, score: 0.9 }), T(4, 1, { len: 9, score: 0.05 }),
    ];
    const short = buildDefaultVariants(t).find((v) => v.kind === 'short')!;
    expect(short.name).toBe('Кратък');
    expect(short.duration_s).toBeLessThanOrEqual(30);
    expect(lineOf(short)).toEqual([0, 3, 4]);
    expect(short.items[0].line_idx).toBe(0);
  });

  it('short: two long lines cannot be cut, so no short variant', () => {
    const v = buildDefaultVariants([T(0, 1, { len: 25 }), T(1, 1, { len: 25 })]);
    expect(v.map((x) => x.kind)).toEqual(['main']);
  });

  it('short: three lines drop only the middle one', () => {
    const v = buildDefaultVariants([T(0, 1, { len: 14 }), T(1, 1, { len: 14, score: 0.1 }), T(2, 1, { len: 14 })]);
    const s = v.find((x) => x.kind === 'short')!;
    expect(lineOf(s)).toEqual([0, 2]);
    expect(s.duration_s).toBeCloseTo(28 + 4 * HANDLE_S, 3);
  });

  it('hook: needs at least 3 lines', () => {
    expect(buildDefaultVariants([T(0, 1), T(1, 1, { score: 0.99 })]).map((v) => v.kind)).toEqual(['main']);
  });

  it('hook: a line ending in ? moves to the front (from the script line)', () => {
    const t = [T(0, 1), T(1, 1, { score: 0.99 }), T(2, 1, { score: 0.2 })];
    const hook = buildDefaultVariants(t, ['Едно.', 'Две.', 'Три ли?']).find((v) => v.kind === 'hook')!;
    expect(hook.name).toBe('Друг hook');
    expect(lineOf(hook)).toEqual([2, 0, 1]);
  });

  it('hook: question detected in the take text when no script lines are given', () => {
    const t = [T(0, 1), T(1, 1, { score: 0.99 }), T(2, 1, { text: 'Колко струва?', score: 0.2 })];
    expect(lineOf(buildDefaultVariants(t).find((v) => v.kind === 'hook')!)).toEqual([2, 0, 1]);
  });

  it('hook: without a question the best scoring of lines 2..n wins', () => {
    const t = [T(0, 1, { score: 1 }), T(1, 1, { score: 0.4 }), T(2, 1, { score: 0.9 }), T(3, 1, { score: 0.6 })];
    expect(lineOf(buildDefaultVariants(t).find((v) => v.kind === 'hook')!)).toEqual([2, 0, 1, 3]);
  });

  it('hook: skipped when it would equal main', () => {
    // the only question is already the first line
    const t = [T(0, 1, { text: 'Готови ли сте?' }), T(1, 1), T(2, 1)];
    expect(buildDefaultVariants(t).map((v) => v.kind)).toEqual(['main']);
  });

  it('keeps the same duration for hook as main (same takes)', () => {
    const t = [T(0, 1), T(1, 1, { score: 0.9 }), T(2, 1)];
    const [main, hook] = buildDefaultVariants(t);
    expect(hook.duration_s).toBeCloseTo(main.duration_s, 3);
  });
});

describe('buildAltVariant and buildCustomVariant', () => {
  it('alt uses rank 2 where it exists and the chosen take elsewhere', () => {
    const t = [T(0, 1), T(0, 2, { start_s: 10, end_s: 12 }), T(1, 1)];
    const alt = buildAltVariant(t)!;
    expect(alt.kind).toBe('alt');
    expect(alt.name).toBe('Други дублове');
    expect(alt.items.map((i) => i.take_id)).toEqual([t[1].id, t[2].id]);
    expect(alt.items[0]).toMatchObject({ in_s: 10, out_s: 12 });
  });

  it('alt keeps the chosen take for lines without a rank 2, so the whole script is covered', () => {
    const t = [T(0, 1), T(1, 1), T(1, 2, { start_s: 9, end_s: 11 }), T(2, 1)];
    const alt = buildAltVariant(t)!;
    expect(lineOf(alt)).toEqual([0, 1, 2]);
    expect(alt.items.map((i) => i.take_id)).toEqual([t[0].id, t[2].id, t[3].id]);
  });

  it('alt is null when no line has a second take', () => {
    expect(buildAltVariant([T(0, 1), T(1, 1)])).toBeNull();
    expect(buildAltVariant([])).toBeNull();
  });

  it('custom takes the given choices and falls back to chosen, then rank 1', () => {
    const a1 = T(0, 1), a2 = T(0, 2), b1 = T(1, 1, { chosen: false }), b2 = T(1, 2, { chosen: false }), c1 = T(2, 1);
    const v = buildCustomVariant([a1, a2, b1, b2, c1], { 0: a2.id, 2: 99999 })!;
    expect(v.kind).toBe('custom');
    expect(v.items.map((i) => i.take_id)).toEqual([a2.id, b1.id, c1.id]);
    const m = buildCustomVariant([a1, a2], new Map([[0, a2.id]]))!;
    expect(m.items[0].take_id).toBe(a2.id);
  });

  it('custom with no takes is null', () => {
    expect(buildCustomVariant([])).toBeNull();
  });
});

describe('durations and cut plan', () => {
  it('variantDuration sums out - in + 2 handles', () => {
    expect(itemDuration({ in_s: 1, out_s: 3 })).toBeCloseTo(2 + 2 * HANDLE_S, 6);
    expect(variantDuration([{ in_s: 0, out_s: 1 }, { in_s: 5, out_s: 7 }])).toBeCloseTo(3 + 4 * HANDLE_S, 3);
    expect(variantDuration([])).toBe(0);
  });

  it('variantCutPlan keeps the item order, clamps to clip bounds and records the variant line', () => {
    const t = [T(0, 1, { clip_id: 1, start_s: 0.05, end_s: 19.99 }), T(1, 1, { clip_id: 2, start_s: 1, end_s: 3 })];
    const items = [
      { line_idx: 1, take_id: t[1].id, clip_id: 2, in_s: 1, out_s: 3 },
      { line_idx: 0, take_id: t[0].id, clip_id: 1, in_s: 0.05, out_s: 19.99 },
    ];
    const fps = fpsInfo(25);
    const plan = variantCutPlan([clipA, clipB], t, items, fps);
    expect(plan.items.map((i) => i.lineIdx)).toEqual([1, 0]);
    expect(plan.items[0].offsetFrames).toBe(0);
    expect(plan.items[1].offsetFrames).toBe(plan.items[0].durFrames);
    expect(plan.items[1].inFrames).toBe(0);
    // second item clamps at the clip end (20 s)
    expect(plan.items[1].inFrames + plan.items[1].durFrames).toBeLessThanOrEqual(Math.floor(20 * 25));
    expect(plan.totalFrames).toBe(plan.items[0].durFrames + plan.items[1].durFrames);
  });
});

describe('CTA lines (v5)', () => {
  it('short never drops a CTA line, even the lowest scoring one in the middle', () => {
    const t = [
      T(0, 1, { len: 9, score: 0.9 }), T(1, 1, { len: 9, score: 0.8 }), T(2, 1, { len: 9, score: 0.01 }),
      T(3, 1, { len: 9, score: 0.7 }), T(4, 1, { len: 9, score: 0.6 }),
    ];
    const short = buildDefaultVariants(t, undefined, [2]).find((v) => v.kind === 'short')!;
    expect(lineOf(short)).toContain(2);
    expect(lineOf(short)).toEqual([0, 2, 4]); // 1 and 3 had to go instead
  });

  it('short stops dropping when only first, last and CTA lines are left', () => {
    const t = [T(0, 1, { len: 12 }), T(1, 1, { len: 12 }), T(2, 1, { len: 12 }), T(3, 1, { len: 12 })];
    const v = buildDefaultVariants(t, undefined, [1, 2]);
    // nothing can be dropped, so short equals main and is not offered
    expect(v.map((x) => x.kind)).not.toContain('short');
  });

  it('hook keeps the CTA line last and never makes it the hook', () => {
    const t = [T(0, 1, { score: 0.5 }), T(1, 1, { score: 0.6 }), T(2, 1, { score: 0.9 }), T(3, 1, { text: 'Линк?', score: 0.99 })];
    const hook = buildDefaultVariants(t, ['Едно.', 'Две.', 'Три.', 'Линк в профила?'], [3]).find((v) => v.kind === 'hook')!;
    expect(lineOf(hook)).toEqual([2, 0, 1, 3]);
  });

  it('hook moves a CTA line that sits in the middle to the end', () => {
    const t = [T(0, 1), T(1, 1, { score: 0.4 }), T(2, 1, { score: 0.9 }), T(3, 1, { score: 0.6 })];
    const hook = buildDefaultVariants(t, undefined, [1]).find((v) => v.kind === 'hook')!;
    expect(lineOf(hook)).toEqual([2, 0, 3, 1]);
  });

  it('works unchanged without CTA lines', () => {
    const t = [T(0, 1, { score: 1 }), T(1, 1, { score: 0.4 }), T(2, 1, { score: 0.9 }), T(3, 1, { score: 0.6 })];
    expect(buildDefaultVariants(t, undefined, [])).toEqual(buildDefaultVariants(t));
  });
});
