import type {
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
}
