import type { SupabaseClient } from '@supabase/supabase-js';
import { errorMessage } from './redact.js';

export const LINK_WINDOW_MS = 36 * 3_600_000;

export type PlanFormat = 'REELS' | 'CAROUSEL' | 'IMAGE' | 'STORY';

export interface LinkPlan {
  id: string;
  format: string;
  planned_for: string;
}

export interface LinkPost {
  id: string;
  product_type: string | null;
  media_type: string | null;
  posted_at: string;
}

export interface LinkMatch {
  planId: string;
  postId: string;
}

/** Planner format of an Instagram post, or null when it has no planner equivalent. */
export function postFormat(p: Pick<LinkPost, 'product_type' | 'media_type'>): PlanFormat | null {
  if (p.product_type === 'REELS') return 'REELS';
  if (p.product_type === 'STORY') return 'STORY';
  if (p.product_type === 'FEED') {
    if (p.media_type === 'CAROUSEL_ALBUM') return 'CAROUSEL';
    if (p.media_type === 'IMAGE' || p.media_type === 'VIDEO') return 'IMAGE';
  }
  return null;
}

/**
 * Pure matching. Plans are processed in planned_for order; each takes the closest unused post
 * of the same format within +-36h (inclusive). Posts in alreadyLinked are never candidates.
 */
export function matchPlansToPosts(plans: LinkPlan[], posts: LinkPost[], alreadyLinked: Iterable<string> = []): LinkMatch[] {
  const used = new Set<string>(alreadyLinked);
  const ordered = plans
    .filter((p) => Number.isFinite(Date.parse(p.planned_for)))
    .sort((a, b) => Date.parse(a.planned_for) - Date.parse(b.planned_for) || a.id.localeCompare(b.id));
  const matches: LinkMatch[] = [];
  for (const plan of ordered) {
    const at = Date.parse(plan.planned_for);
    let best: { post: LinkPost; diff: number; t: number } | null = null;
    for (const post of posts) {
      if (used.has(post.id) || postFormat(post) !== plan.format) continue;
      const t = Date.parse(post.posted_at);
      if (!Number.isFinite(t)) continue;
      const diff = Math.abs(t - at);
      if (diff > LINK_WINDOW_MS) continue;
      if (!best || diff < best.diff || (diff === best.diff && (t < best.t || (t === best.t && post.id < best.post.id)))) {
        best = { post, diff, t };
      }
    }
    if (best) {
      used.add(best.post.id);
      matches.push({ planId: plan.id, postId: best.post.id });
    }
  }
  return matches;
}

/** Reads plans and posts, links matches. Returns the number linked; throws on a read error. */
export async function autoLinkPlannedPosts(db: SupabaseClient, warnings: string[]): Promise<number> {
  const { data: plans, error: planErr } = await db
    .from('planned_posts')
    .select('id,format,planned_for')
    .in('status', ['ready', 'scheduled'])
    .is('linked_post_id', null)
    .not('planned_for', 'is', null)
    .order('planned_for', { ascending: true });
  if (planErr) throw new Error(`planned_posts read failed: ${planErr.message}`);
  const open = (plans ?? []) as LinkPlan[];
  if (open.length === 0) return 0;

  const times = open.map((p) => Date.parse(p.planned_for)).filter(Number.isFinite);
  if (times.length === 0) return 0;
  const from = new Date(Math.min(...times) - LINK_WINDOW_MS).toISOString();
  const to = new Date(Math.max(...times) + LINK_WINDOW_MS).toISOString();

  const { data: posts, error: postErr } = await db
    .from('posts')
    .select('id,product_type,media_type,posted_at')
    .gte('posted_at', from)
    .lte('posted_at', to);
  if (postErr) throw new Error(`posts read failed: ${postErr.message}`);

  const { data: linked, error: linkedErr } = await db
    .from('planned_posts')
    .select('linked_post_id')
    .not('linked_post_id', 'is', null);
  if (linkedErr) throw new Error(`linked posts read failed: ${linkedErr.message}`);
  const linkedIds = ((linked ?? []) as { linked_post_id: string }[]).map((r) => r.linked_post_id);

  let count = 0;
  for (const m of matchPlansToPosts(open, (posts ?? []) as LinkPost[], linkedIds)) {
    const { error } = await db
      .from('planned_posts')
      .update({ linked_post_id: m.postId, status: 'published' })
      .eq('id', m.planId);
    if (error) warnings.push(`auto-link failed for plan ${m.planId}: ${errorMessage(error.message)}`);
    else count++;
  }
  return count;
}
