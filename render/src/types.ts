import type { CaptionStyleId, EditClip, EditJob, EditSegment, EditTake } from '../../web/src/types/db';
import type { VariantDraft, VariantItem, VariantKind } from '../../web/src/lib/montage/variants';

export type { CaptionStyleId, EditClip, EditJob, EditSegment, EditTake, VariantDraft, VariantItem, VariantKind };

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
}

export type JobHead = Pick<EditJob, 'id' | 'script' | 'script_lines' | 'caption_style' | 'timeline_fps' | 'title'>;

export interface JobData {
  job: EditJob;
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
  /** Inserts the variants (status queued) unless the job already has one. Returns whether it inserted. */
  insertVariantsIfNone(jobId: string, style: CaptionStyleId, drafts: VariantDraft[]): Promise<boolean>;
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
