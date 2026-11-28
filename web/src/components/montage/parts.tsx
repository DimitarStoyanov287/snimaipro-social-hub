import { fmtInt } from '../../lib/format';
import { JOB_STATUS_COLORS, JOB_STATUS_LABELS } from '../../lib/montageUi';
import type { EditJobStatus } from '../../types/db';

export function StatusChip({ status }: { status: EditJobStatus }) {
  const c = JOB_STATUS_COLORS[status];
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold"
      style={{ borderColor: `${c}66`, color: c, background: `${c}14` }}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${status === 'processing' ? 'animate-pulse' : ''}`}
        style={{ background: c }}
      />
      {JOB_STATUS_LABELS[status]}
    </span>
  );
}

export function ProgressBar({ value, label, color = '#F2C314' }: { value: number; label: string; color?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v}
      className="h-2 w-full overflow-hidden rounded-full bg-cream/10"
    >
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${v}%`, background: color }} />
    </div>
  );
}

/** Overall take score 0..1 as a small bar plus the number (0 to 100). */
export function ScoreBar({ score }: { score: number }) {
  const pct = Math.round(Math.max(0, Math.min(1, score)) * 100);
  const color = pct >= 80 ? '#5FBF9F' : pct >= 65 ? '#F2C314' : '#ED773C';
  return (
    <span className="inline-flex items-center gap-1.5" title="Обща оценка на дубъла">
      <span className="eyebrow !text-[10px]">Оценка</span>
      <span aria-hidden="true" className="h-1.5 w-14 overflow-hidden rounded-full bg-cream/10">
        <span className="block h-full rounded-full" style={{ width: `${pct}%`, background: color }} />
      </span>
      <span className="tabular text-xs font-semibold text-cream">{fmtInt(pct)}</span>
      <span className="sr-only"> от 100</span>
    </span>
  );
}

export function SimilarityBadge({ similarity }: { similarity: number }) {
  const pct = Math.round(similarity * 100);
  const color = pct >= 90 ? '#5FBF9F' : pct >= 75 ? '#F2C314' : '#ED773C';
  return (
    <span className="chip tabular gap-1" style={{ borderColor: `${color}66`, color }} title="Колко близо е казаното до реда от сценария">
      {fmtInt(pct)}% съвпадение
    </span>
  );
}

export const plural = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`;
