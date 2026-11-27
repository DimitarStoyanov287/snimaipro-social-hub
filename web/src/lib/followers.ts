import type { AccountDaily, PostOverview } from '../types/db';
import { addDays, sofiaYmd } from './dates';

export interface Attribution {
  /** Sofia day the post went out. */
  day: string;
  /** Followers credited to the post, null when there is no daily data for its window. */
  attributed: number | null;
  /** The window (day + next day) is not fully covered by account data yet. */
  partial: boolean;
}

/**
 * Attributed followers (see docs/ARCHITECTURE.md "Followers vs posts"): follower gain on the post's Sofia day
 * and on the next day. Each day's gain is split evenly between the posts whose window covers that day, i.e.
 * posts published that day or the day before, so a day's gain is never counted twice.
 */
export function attributeFollowers(posts: PostOverview[], daily: AccountDaily[]): Map<string, Attribution> {
  const gain = new Map<string, number>();
  let first = '9999-99-99', last = '0000-00-00';
  for (const d of daily) {
    if (d.day < first) first = d.day;
    if (d.day > last) last = d.day;
    if (d.follower_gain != null) gain.set(d.day, d.follower_gain);
  }
  const perDay = new Map<string, number>();
  const days = new Map<string, string>();
  for (const p of posts) {
    const d = sofiaYmd(p.posted_at);
    days.set(p.id, d);
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
  }
  const share = (d: string) => (perDay.get(d) ?? 0) + (perDay.get(addDays(d, -1)) ?? 0);

  const out = new Map<string, Attribution>();
  for (const p of posts) {
    const day = days.get(p.id)!;
    let sum = 0, known = 0;
    for (const d of [day, addDays(day, 1)]) {
      const g = gain.get(d);
      if (g == null) continue;
      sum += g / Math.max(1, share(d));
      known++;
    }
    out.set(p.id, {
      day,
      attributed: known > 0 && day >= first ? sum : null,
      partial: addDays(day, 1) > last,
    });
  }
  return out;
}
