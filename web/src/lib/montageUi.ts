import type { EditJob, EditJobStatus } from '../types/db';
import { splitScript } from './montage/script';

export const JOB_STATUS_LABELS: Record<EditJobStatus, string> = {
  queued: 'В опашка', processing: 'Обработва се', done: 'Готово', error: 'Грешка',
};
export const JOB_STATUS_COLORS: Record<EditJobStatus, string> = {
  queued: '#6FA8DC', processing: '#F2C314', done: '#5FBF9F', error: '#E5736F',
};
export const isActiveJob = (j: Pick<EditJob, 'status'>) => j.status === 'queued' || j.status === 'processing';

/** Lines the worker matches takes to: stored by the worker, or the same split computed here until then. */
export const jobLines = (j: Pick<EditJob, 'script' | 'script_lines'>): string[] =>
  j.script_lines?.length ? j.script_lines : splitScript(j.script);

export const hasScript = (j: Pick<EditJob, 'script' | 'script_lines'>) => jobLines(j).length > 0;

export const FPS_LABEL = (n: number) => String(n).replace('.', ',');

/** Service account the Drive folder must be shared with. */
export const SA_EMAIL: string = (import.meta.env.VITE_MONTAGE_SA_EMAIL as string | undefined)?.trim() || '';
export const SA_PLACEHOLDER = 'имейлът на service account-а';
