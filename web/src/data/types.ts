import type {
  BrandAsset, BrandAssetInput, CaptionStyleId, EditJob, EditJobDetail, EditJobInput, EditVariant, EditVariantInput,
  AccountDaily, AccountSnapshot, IngestRun, PlannedPost, PlannedPostInput, PlannedPostPatch, PostMetric,
  PostOverview, PostResult, PostResultInput, PostResultPatch, PostTagPatch,
} from '../types/db';

export interface PostDetail {
  post: PostOverview;
  history: PostMetric[];
}

/** Data layer contract. Two implementations: supabase.ts and mock.ts. */
export interface DataApi {
  readonly demo: boolean;
  /** Is this email in allowed_users? */
  isAllowed(email: string): Promise<boolean>;
  /** Reads view post_overview (post_latest + manual results). */
  getPosts(): Promise<PostOverview[]>;
  getPost(id: string): Promise<PostDetail | null>;
  updatePostTags(id: string, patch: PostTagPatch): Promise<void>;
  getAccountDaily(): Promise<AccountDaily[]>;
  getSnapshots(): Promise<AccountSnapshot[]>;
  getIngestRuns(): Promise<IngestRun[]>;

  // ----- manual results -----
  /** Entries of one post, newest entry_date first. */
  getPostResults(postId: string): Promise<PostResult[]>;
  /** All entries (used for date-bounded totals on the overview). */
  getAllResults(): Promise<PostResult[]>;
  addPostResult(input: PostResultInput): Promise<PostResult>;
  updatePostResult(id: number, patch: PostResultPatch): Promise<PostResult>;
  deletePostResult(id: number): Promise<void>;

  // ----- planner -----
  getPlannedPosts(): Promise<PlannedPost[]>;
  createPlannedPost(input: PlannedPostInput): Promise<PlannedPost>;
  updatePlannedPost(id: string, patch: PlannedPostPatch): Promise<PlannedPost>;
  deletePlannedPost(id: string): Promise<void>;

  // ----- montage (v3) -----
  /** All jobs, newest first. */
  getEditJobs(): Promise<EditJob[]>;
  createEditJob(input: EditJobInput): Promise<EditJob>;
  /** Job with its clips (sort_order), segments (clip, idx) and takes (line, rank). Null if not found. */
  getEditJob(id: string): Promise<EditJobDetail | null>;
  /** Make one take the chosen one for its line (null clears the line). Other takes of the line are unset first. */
  setChosenTake(jobId: string, lineIdx: number, takeId: number | null): Promise<void>;
  /** Caption look for the job (edit_jobs.caption_style, migration 0004). */
  setCaptionStyle(id: string, style: CaptionStyleId): Promise<void>;
  deleteEditJob(id: string): Promise<void>;
  /** Run the job again: removes clips, transcripts and takes, status back to queued. */
  requeueEditJob(id: string): Promise<EditJob>;

  // ----- variants (v4 stage 1) -----
  /** Variants of one job, oldest first. */
  getVariants(jobId: string): Promise<EditVariant[]>;
  /** Variants of all jobs (used for the hint on the job list). */
  getAllVariants(): Promise<EditVariant[]>;
  /** New variant (custom or alt), status queued. */
  createVariant(input: EditVariantInput): Promise<EditVariant>;
  /** One variant per job is selected: others are unset first (partial unique index), then this one is set. */
  selectVariant(jobId: string, variantId: string): Promise<void>;
  deleteVariant(id: string): Promise<void>;
  /** Back to queued with progress 0 and no message (the renderer makes a new preview). */
  requeueVariant(id: string): Promise<EditVariant>;
  /** Signed URL for a preview object in the private 'previews' bucket, valid for one hour. */
  getPreviewUrl(path: string): Promise<string>;
  /** Ask for a 1080p final of a ready variant: final_status queued, final_requested_at now, message cleared. */
  requestFinal(variantId: string): Promise<EditVariant>;

  // ----- brand assets (v5, bucket brand-assets + table brand_assets) -----
  getBrandAssets(): Promise<BrandAsset[]>;
  /** Uploads the file to the bucket, then inserts the row. Rolls the object back if the insert fails. */
  uploadBrandAsset(input: BrandAssetInput): Promise<BrandAsset>;
  /** One default per kind: others are unset first (partial unique index), then this one is set. */
  setDefaultBrandAsset(id: string): Promise<void>;
  deleteBrandAsset(id: string): Promise<void>;
}
