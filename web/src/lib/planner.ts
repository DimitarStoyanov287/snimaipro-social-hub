import type { PlanFormat, PlannedPost, PlanStatus, PostLatest } from '../types/db';
import { addDays, sofiaYmd, startOfWeek } from './dates';

export const PLAN_FORMATS: PlanFormat[] = ['REELS', 'CAROUSEL', 'IMAGE', 'STORY'];
export const PLAN_FORMAT_LABELS: Record<PlanFormat, string> = {
  REELS: 'Reels', CAROUSEL: 'Карусел', IMAGE: 'Снимка', STORY: 'Story',
};
export const FORMAT_COLORS: Record<PlanFormat, string> = {
  REELS: '#F2C314', CAROUSEL: '#EAA7C7', IMAGE: '#EAE4DA', STORY: '#ED773C',
};

export const PLAN_STATUSES: PlanStatus[] = ['idea', 'draft', 'ready', 'scheduled', 'published', 'cancelled'];
export const STATUS_LABELS: Record<PlanStatus, string> = {
  idea: 'Идея', draft: 'Чернова', ready: 'Готов', scheduled: 'Насрочен', published: 'Публикуван', cancelled: 'Отказан',
};
export const STATUS_COLORS: Record<PlanStatus, string> = {
  idea: '#8C877C', draft: '#B9B3A7', ready: '#6FA8DC', scheduled: '#B39DDB', published: '#5FBF9F', cancelled: '#E5736F',
};

export const IG_CAPTION_LIMIT = 2200;
export const TARGET_PER_WEEK = 3;
export const DEFAULT_TIME = '18:00';

/** Instagram product to planner format, same mapping as the ingest auto-link. */
export function planFormatOfPost(p: Pick<PostLatest, 'media_type' | 'product_type'>): PlanFormat {
  if (p.product_type === 'REELS') return 'REELS';
  if (p.product_type === 'STORY') return 'STORY';
  if (p.media_type === 'CAROUSEL_ALBUM') return 'CAROUSEL';
  return 'IMAGE';
}

export const planDay = (p: PlannedPost): string | null => (p.planned_for ? sofiaYmd(p.planned_for) : null);

export const isActive = (p: PlannedPost) => p.status !== 'cancelled';
/** Counts toward the weekly posting target: dated and not an idea or cancelled. */
export const countsForTarget = (p: PlannedPost) => !!p.planned_for && p.status !== 'cancelled' && p.status !== 'idea';

export function postsWord(n: number) {
  return `${n} ${n === 1 ? 'пост' : 'поста'}`;
}

export function weekCount(plans: PlannedPost[], anyDayInWeek: string): number {
  const start = startOfWeek(anyDayInWeek);
  const end = addDays(start, 6);
  return plans.filter((p) => {
    if (!countsForTarget(p)) return false;
    const d = planDay(p)!;
    return d >= start && d <= end;
  }).length;
}

export function sortByTime(a: PlannedPost, b: PlannedPost) {
  return (a.planned_for ?? '').localeCompare(b.planned_for ?? '') || a.title.localeCompare(b.title, 'bg');
}
