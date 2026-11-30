import type { CaptionStyleId, EditClip, EditJob, EditSegment, EditTake } from '../../web/src/types/db';
import type { ScriptDoc } from '../../web/src/lib/montage/scriptdoc';
import type { Timeline } from '../../web/src/lib/montage/timeline';
import type { VariantDraft, VariantItem, VariantKind } from '../../web/src/lib/montage/variants';

export type { CaptionStyleId, EditClip, EditJob, EditSegment, EditTake, ScriptDoc, Timeline, VariantDraft, VariantItem, VariantKind };

/** edit_jobs row with the column added by migration 0006. */
export type RenderJob = EditJob & { script_doc?: ScriptDoc | null };
export type FinalStatus = 'queued' | 'rendering' | 'ready' | 'error';

export type VariantStatus = 'queued' | 'rendering' | 'ready' | 'error';

/** Row of public.edit_variants. */
export interface VariantRow {
  id: string;
  job_id: string;
  kind: VariantKind;
  name: string;
  caption_style: CaptionStyleId;
  items: VariantItem[];
  duration_s: number | null;
  status: VariantStatus;
  progress: number;
  message: string | null;
  preview_path: string | null;
  preview_expires_at: string | null;
  selected: boolean;
  created_at: string;
  updated_at: string;
  // migration 0006 (absent before it is applied)
  timeline?: Timeline | null;
  final_status?: FinalStatus | null;
  final_progress?: number;
  final_message?: string | null;
  final_drive_file_id?: string | null;
  final_drive_url?: string | null;
  final_size_bytes?: number | null;
  final_requested_at?: string | null;
  final_finished_at?: string | null;
}

export type JobHead = Pick<EditJob, 'id' | 'script' | 'script_lines' | 'caption_style' | 'timeline_fps' | 'title'> & { script_doc?: ScriptDoc | null };

export interface BrandAssetRow {
  id: string;
  kind: 'lut' | 'sfx' | 'music';
  name: string;
  storage_path: string;
  is_default: boolean;
}

export interface FinalResult { drive_file_id: string; drive_url: string | null; size_bytes: number }

export interface JobData {
  job: RenderJob;
  clips: EditClip[];
  segments: EditSegment[];
  takes: EditTake[];
}

/** Everything the renderer needs from the database. SupabaseStore implements it; tests use a fake. */
export interface Store {
  /** Jobs that are done and have a script. */
  doneJobsWithScript(): Promise<JobHead[]>;
  /** Which of these jobs already have at least one variant. */
  jobIdsWithVariants(jobIds: string[]): Promise<Set<string>>;
  takesOf(jobId: string): Promise<EditTake[]>;
  /** Inserts the variants (status queued) unless the job already has one; `timelines[i]` belongs to `drafts[i]`. Returns whether it inserted. */
  insertVariantsIfNone(jobId: string, style: CaptionStyleId, drafts: VariantDraft[], timelines?: Timeline[]): Promise<boolean>;
  /** Stores the freshly built timeline of a variant (best effort). */
  saveTimeline(id: string, timeline: Timeline): Promise<void>;
  /** Atomically claims the oldest variant with final_status queued (rendering from then on). Null when none or 0006 is missing. */
  claimNextFinal(): Promise<VariantRow | null>;
  finalProgress(id: string, progress: number, message: string): Promise<void>;
  markFinalReady(id: string, r: FinalResult): Promise<void>;
  markFinalError(id: string, message: string): Promise<void>;
  /** Finals stuck in rendering for more than `hours` go back to queued. */
  requeueStaleFinal(hours: number): Promise<number>;
  /** Brand assets (LUTs, sfx). Empty when the table is missing. */
  brandAssets(): Promise<BrandAssetRow[]>;
  /** Queued variants rendering -> queued again when stuck for more than `hours`. Returns how many. */
  requeueStale(hours: number): Promise<number>;
  /** Atomically claims the oldest queued variant. */
  claimNext(): Promise<VariantRow | null>;
  progress(id: string, progress: number, message: string): Promise<void>;
  markReady(id: string, v: { preview_path: string; preview_expires_at: string; duration_s: number }): Promise<void>;
  markError(id: string, message: string): Promise<void>;
  loadJobData(jobId: string, clipIds: number[]): Promise<JobData>;
  /** Variants whose preview is past its expiry and still has an object. */
  expiredPreviews(nowIso: string): Promise<Array<{ id: string; preview_path: string }>>;
  clearPreview(id: string): Promise<void>;
  /** Ids of existing variants out of the given ones. */
  existingVariantIds(ids: string[]): Promise<Set<string>>;
}

/** Bucket `previews`. */
export interface PreviewStorage {
  upload(path: string, localFile: string): Promise<void>;
  remove(paths: string[]): Promise<void>;
  /** Object paths (`{job_id}/{variant_id}.mp4`), at most `limit`. */
  listAll(limit: number): Promise<string[]>;
}

/** Fetches a Drive file by id into a local file. */
export interface Drive {
  download(fileId: string, dest: string): Promise<void>;
}

/** Uploads a finished video to the output folder. */
export interface DriveUploader {
  upload(localFile: string, name: string, folderId: string, onProgress?: (sent: number, total: number) => void): Promise<{ id: string; webViewLink: string | null; size: number }>;
}

/** Brand asset files (bucket brand-assets). */
export interface AssetStorage {
  download(storagePath: string, dest: string): Promise<void>;
}

/** Makes the caption fonts of a style usable by the canvas, or throws a RenderError. */
export interface FontProvider {
  ensure(style: CaptionStyleId): Promise<void>;
}

export class RenderError extends Error {
  /** Bulgarian text for the team. */
  constructor(readonly userMessage: string, readonly code = 'render') {
    super(code);
  }
}
