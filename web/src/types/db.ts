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

import type { ScriptDoc } from '../lib/montage/scriptdoc';
import type { Timeline } from '../lib/montage/timeline';

// ---------- v3: mirrors supabase/migrations/0003_montage.sql ----------

export type EditJobStatus = 'queued' | 'processing' | 'done' | 'error';

/** Table public.edit_jobs. */
/** Caption look chosen per job: A = dialogue, B = vlog (docs/ARCHITECTURE.md v3.1). */
export type CaptionStyleId = 'A' | 'B';

export interface EditJob {
  id: string;
  plan_id: string | null;
  title: string;
  drive_folder_id: string;
  script: string | null;
  script_lines: string[];
  language: string;
  timeline_fps: number | null; // null = worker picks the most common clip fps
  caption_style: CaptionStyleId;
  /** Parsed script (migration 0006): tags, speakers, emphasis. Null for plain scripts. */
  script_doc?: ScriptDoc | null;
  status: EditJobStatus;
  progress: number; // 0..100
  message: string | null;
  created_by: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export type EditJobInput = Pick<EditJob, 'title' | 'drive_folder_id'> &
  Partial<Pick<EditJob, 'plan_id' | 'script' | 'script_lines' | 'script_doc' | 'timeline_fps' | 'language' | 'caption_style'>>;

/** Table public.edit_clips. */
export interface EditClip {
  id: number;
  job_id: string;
  drive_file_id: string;
  name: string;
  duration_s: number;
  fps: number | null;
  width: number | null;
  height: number | null;
  start_tc: string | null; // e.g. 01:00:00:00
  has_audio: boolean;
  sort_order: number;
}

/** One entry of edit_segments.words. */
export interface EditWord {
  w: string;
  s: number;
  e: number;
  p?: number;
}

/** Table public.edit_segments. */
export interface EditSegment {
  id: number;
  job_id: string;
  clip_id: number;
  idx: number;
  start_s: number;
  end_s: number;
  text: string;
  words: EditWord[];
}

/** Table public.edit_takes. */
export interface EditTake {
  id: number;
  job_id: string;
  line_idx: number;
  clip_id: number;
  start_s: number;
  end_s: number;
  text: string;
  similarity: number; // 0..1
  fillers: number;
  restarts: number;
  words_per_sec: number | null;
  score: number; // 0..1
  rank: number;
  chosen: boolean;
}

export interface EditJobDetail {
  job: EditJob;
  clips: EditClip[];
  segments: EditSegment[];
  takes: EditTake[];
}

// ---------- v4 stage 1: mirrors supabase/migrations/0005_variants.sql ----------

export type VariantKind = 'main' | 'short' | 'hook' | 'alt' | 'custom';
export type VariantStatus = 'queued' | 'rendering' | 'ready' | 'error';

/** One entry of edit_variants.items: clip times of the take, before handles. */
export interface VariantItem {
  line_idx: number;
  take_id: number;
  clip_id: number;
  in_s: number;
  out_s: number;
}

/** Table public.edit_variants. */
export interface EditVariant {
  id: string;
  job_id: string;
  kind: VariantKind;
  name: string;
  caption_style: CaptionStyleId;
  items: VariantItem[];
  duration_s: number | null;
  status: VariantStatus;
  progress: number; // 0..100
  message: string | null;
  preview_path: string | null; // object path in the 'previews' bucket
  preview_expires_at: string | null;
  /** Edit decision list (migration 0006), written by the renderer. */
  timeline: TimelineV1 | null;
  final_status: FinalStatus | null;
  final_progress: number; // 0..100
  final_message: string | null;
  final_drive_file_id: string | null;
  final_drive_url: string | null;
  final_size_bytes: number | null;
  final_requested_at: string | null;
  final_finished_at: string | null;
  selected: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type EditVariantInput = Pick<EditVariant, 'job_id' | 'kind' | 'name' | 'caption_style' | 'items' | 'duration_s'>;

// ---------- v5 phase 0+1: mirrors supabase/migrations/0006_final_render.sql ----------

export type FinalStatus = 'queued' | 'rendering' | 'ready' | 'error';
export type TransitionType = 'cut' | 'fade' | 'whip' | 'punch';

export type { ScriptBoundary, ScriptDoc, ScriptLine } from '../lib/montage/scriptdoc';

/** Stored in edit_variants.timeline (docs/ARCHITECTURE.md, "Timeline v1"); built by lib/montage/timeline.ts. */
export type TimelineV1 = Timeline;

export type BrandAssetKind = 'lut' | 'sfx' | 'music';

/** Table public.brand_assets. */
export interface BrandAsset {
  id: string;
  kind: BrandAssetKind;
  name: string;
  storage_path: string;
  is_default: boolean;
  duration_s: number | null;
  bpm: number | null;
  license: string | null;
  source_url: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
}

export interface BrandAssetInput {
  kind: BrandAssetKind;
  name: string;
  file: File;
  license?: string | null;
  source_url?: string | null;
  notes?: string | null;
  is_default?: boolean;
}
