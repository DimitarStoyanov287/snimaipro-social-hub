// Local helpers for variants made from the web UI (kinds custom and alt). The rules follow
// docs/ARCHITECTURE.md "Variant rules"; the default variants (main, short, hook) are made by the renderer.
import type { EditTake, VariantItem } from '../../types/db';

/** Same handle the cut and the renderer add before and after each take. */
const HANDLE_S = 0.12;

const round3 = (n: number) => Math.round(n * 1000) / 1000;

const toItem = (t: EditTake): VariantItem => ({
  line_idx: t.line_idx, take_id: t.id, clip_id: t.clip_id, in_s: round3(t.start_s), out_s: round3(t.end_s),
});

function groupByLine(takes: EditTake[]): Map<number, EditTake[]> {
  const by = new Map<number, EditTake[]>();
  for (const t of takes) by.set(t.line_idx, [...(by.get(t.line_idx) ?? []), t]);
  for (const list of by.values()) list.sort((a, b) => a.rank - b.rank);
  return by;
}

/** The chosen take of a line, falling back to rank 1. */
function chosenOf(list: EditTake[]): EditTake {
  return list.find((t) => t.chosen) ?? list[0];
}

/** Custom variant: the current choice per line, in script order; lines without a take are skipped. */
export function customItems(takes: EditTake[]): VariantItem[] {
  const by = groupByLine(takes);
  return [...by.keys()].sort((a, b) => a - b).map((l) => toItem(chosenOf(by.get(l)!)));
}

/**
 * Alt variant: the rank 2 take per line where one exists. A line with a single take keeps its chosen take,
 * so the video still tells the whole script.
 */
export function altItems(takes: EditTake[]): VariantItem[] {
  const by = groupByLine(takes);
  return [...by.keys()].sort((a, b) => a - b).map((l) => {
    const list = by.get(l)!;
    return toItem(list.find((t) => t.rank === 2) ?? chosenOf(list));
  });
}

/** Does the alt differ from the custom pick at all (is there any rank 2 take that is not already chosen)? */
export function altDiffers(takes: EditTake[]): boolean {
  const a = altItems(takes).map((i) => i.take_id).join(',');
  const c = customItems(takes).map((i) => i.take_id).join(',');
  return a !== c;
}

/** Duration = sum of (out - in + 2 handles), as in the architecture. */
export function itemsDuration(items: VariantItem[]): number {
  return round3(items.reduce((s, i) => s + (i.out_s - i.in_s + 2 * HANDLE_S), 0));
}
