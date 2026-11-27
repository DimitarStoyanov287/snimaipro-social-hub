// Mirrors supabase/migrations/0001_init.sql exactly.

export type Json = unknown;

export interface Post {
  id: string;
  caption: string;
  media_type: 'IMAGE' | 'VIDEO' | 'CAROUSEL_ALBUM' | string;
  product_type: 'FEED' | 'REELS' | 'STORY' | string;
  permalink: string | null;
  thumbnail_url: string | null;
  media_url: string | null;
  posted_at: string;
  caption_length: number;
  hashtags: string[];
  like_count: number | null;
  comments_count: number | null;
  topic: Topic | null;
  hook_type: HookType | null;
  notes: string | null;
  first_seen_at: string;
  updated_at: string;
}

export type Topic = 'gear_spotlight' | 'tips' | 'crew_community' | 'bts' | 'partner' | 'platform_howto' | 'other';
export type HookType = 'question' | 'price_compare' | 'pov' | 'list' | 'relatable' | 'announcement' | 'other';

export interface PostMetric {
  post_id: string;
  captured_on: string; // date
  captured_at: string;
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  saved: number | null;
  shares: number | null;
  total_interactions: number | null;
  follows: number | null;
  profile_visits: number | null;
  replies: number | null;
  avg_watch_time_ms: number | null;
  total_watch_time_ms: number | null;
  raw: Json;
}

export interface AccountSnapshot {
  captured_on: string;
  username: string | null;
  followers_count: number | null;
  follows_count: number | null;
  media_count: number | null;
  captured_at: string;
}

export interface AccountDaily {
  day: string;
  reach: number | null;
  views: number | null;
  accounts_engaged: number | null;
  total_interactions: number | null;
  likes: number | null;
  comments: number | null;
  saves: number | null;
  shares: number | null;
  profile_links_taps: number | null;
  follower_gain: number | null;
  raw: Json;
  updated_at: string;
}

export interface IngestRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'ok' | 'error' | string;
  posts_synced: number;
  message: string | null;
}

/** View public.post_latest: post columns + latest metrics + derived rates. */
export interface PostLatest extends Post {
  captured_on: string;
  captured_at: string;
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  saved: number | null;
  shares: number | null;
  total_interactions: number | null;
  follows: number | null;
  profile_visits: number | null;
  replies: number | null;
  avg_watch_time_ms: number | null;
  total_watch_time_ms: number | null;
  engagement_rate: number | null;
  save_rate: number | null;
  share_rate: number | null;
  comment_rate: number | null;
  follow_rate: number | null;
  too_fresh: boolean;
}

export interface AllowedUser {
  email: string;
}

export type PostTagPatch = Partial<Pick<Post, 'topic' | 'hook_type' | 'notes'>>;

// ---------- v2: mirrors supabase/migrations/0002_planner_results.sql ----------

/** Table public.post_results: one manual log entry per post. */
export interface PostResult {
  id: number;
  post_id: string;
  entry_date: string; // date, YYYY-MM-DD
  rentals: number;
  inquiries: number;
  signups: number;
  note: string | null;
  created_by: string | null;
  created_at: string;
}

export type PostResultInput = Pick<PostResult, 'post_id' | 'entry_date' | 'rentals' | 'inquiries' | 'signups' | 'note'>;
export type PostResultPatch = Partial<Omit<PostResultInput, 'post_id'>>;

/** View public.post_results_totals. */
export interface PostResultsTotals {
  post_id: string;
  rentals: number;
  inquiries: number;
  signups: number;
  entries: number;
  last_entry: string | null;
}

/** View public.post_overview: post_latest + summed manual results. */
export interface PostOverview extends PostLatest {
  rentals: number;
  inquiries: number;
  signups: number;
}

export type PlanFormat = 'REELS' | 'CAROUSEL' | 'IMAGE' | 'STORY';
export type PlanStatus = 'idea' | 'draft' | 'ready' | 'scheduled' | 'published' | 'cancelled';

/** Table public.planned_posts. planned_for null = backlog idea. */
export interface PlannedPost {
  id: string;
  title: string;
  format: PlanFormat;
  status: PlanStatus;
  planned_for: string | null; // timestamptz
  topic: string | null;
  hook_type: string | null;
  hook: string | null;
  caption: string | null;
  script: string | null;
  notes: string | null;
  owner: string | null;
  linked_post_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type PlannedPostInput = Partial<Omit<PlannedPost, 'id' | 'created_at' | 'updated_at' | 'created_by'>> & { title: string };
export type PlannedPostPatch = Partial<Omit<PlannedPost, 'id' | 'created_at' | 'updated_at' | 'created_by'>>;
