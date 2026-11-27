import type { DragEvent, KeyboardEvent } from 'react';
import { sofiaHm } from '../../lib/dates';
import { fmtShortDate } from '../../lib/format';
import { FORMAT_COLORS, PLAN_FORMAT_LABELS, STATUS_COLORS, STATUS_LABELS } from '../../lib/planner';
import { topicLabel } from '../../lib/labels';
import type { PlanFormat, PlannedPost, PlanStatus, PostOverview } from '../../types/db';
import Icon from '../Icon';
import Thumb from '../Thumb';

const FORMAT_ICON: Record<PlanFormat, string> = { REELS: 'reels', CAROUSEL: 'carousel', IMAGE: 'image', STORY: 'story' };

export function FormatGlyph({ format, className = 'h-3.5 w-3.5' }: { format: PlanFormat; className?: string }) {
  return (
    <span style={{ color: FORMAT_COLORS[format] }} className="inline-flex shrink-0" title={PLAN_FORMAT_LABELS[format]}>
      <Icon name={FORMAT_ICON[format]} className={className} />
      <span className="sr-only">{PLAN_FORMAT_LABELS[format]}</span>
    </span>
  );
}

export function StatusDot({ status, label = false }: { status: PlanStatus; label?: boolean }) {
  const c = STATUS_COLORS[status];
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5" title={STATUS_LABELS[status]}>
      <span
        aria-hidden="true"
        className="inline-block h-2.5 w-2.5 rounded-full"
        style={status === 'idea' ? { border: `2px solid ${c}` } : { background: c }}
      />
      {label ? <span className="text-xs text-cream-dim">{STATUS_LABELS[status]}</span> : <span className="sr-only">{STATUS_LABELS[status]}</span>}
    </span>
  );
}

export interface PlanCardProps {
  plan: PlannedPost;
  post?: PostOverview;
  variant?: 'compact' | 'full';
  showDate?: boolean;
  dragging?: boolean;
  onOpen: (p: PlannedPost) => void;
  onDragStart?: (e: DragEvent, p: PlannedPost) => void;
  onDragEnd?: () => void;
}

export default function PlanCard({ plan, post, variant = 'full', showDate = false, dragging, onOpen, onDragStart, onDragEnd }: PlanCardProps) {
  const color = FORMAT_COLORS[plan.format];
  const time = plan.planned_for ? sofiaHm(plan.planned_for) : null;
  const cancelled = plan.status === 'cancelled';
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(plan); }
  };
  const common = {
    role: 'button' as const,
    tabIndex: 0,
    draggable: !!onDragStart,
    'aria-label': `${plan.title}, ${PLAN_FORMAT_LABELS[plan.format]}, ${STATUS_LABELS[plan.status]}${time ? `, ${time}` : ''}`,
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); onOpen(plan); },
    onKeyDown: key,
    onDragStart: (e: DragEvent) => { e.stopPropagation(); onDragStart?.(e, plan); },
    onDragEnd,
    'data-plan-id': plan.id,
    style: { borderLeftColor: color },
  };

  if (variant === 'compact') {
    return (
      <div
        {...common}
        className={`group cursor-pointer select-none rounded-md border-l-[3px] bg-ink-600 px-1.5 py-1 text-[11px] leading-tight transition hover:bg-ink-500 ${
          dragging ? 'opacity-40' : ''} ${cancelled ? 'opacity-60' : ''}`}
      >
        <div className="flex items-center gap-1">
          <FormatGlyph format={plan.format} className="h-3 w-3" />
          {time && <span className="tabular text-cream-dim">{time}</span>}
          <span className="ml-auto"><StatusDot status={plan.status} /></span>
        </div>
        <div className="mt-0.5 flex items-start gap-1">
          <p className={`line-clamp-2 min-w-0 flex-1 font-medium ${cancelled ? 'line-through' : ''}`}>{plan.title}</p>
          {post && <Thumb post={post} badge={false} className="h-6 w-6 shrink-0 rounded" />}
        </div>
      </div>
    );
  }

  return (
    <div
      {...common}
      className={`cursor-pointer select-none rounded-xl border border-cream/10 border-l-4 bg-ink-600 p-2.5 text-sm transition hover:border-cream/25 hover:bg-ink-500 ${
        dragging ? 'opacity-40' : ''} ${cancelled ? 'opacity-60' : ''}`}
    >
      <div className="flex items-center gap-2 text-xs text-cream-dim">
        <FormatGlyph format={plan.format} />
        <span>{PLAN_FORMAT_LABELS[plan.format]}</span>
        {time && <span className="tabular font-semibold text-cream">{time}</span>}
        {showDate && plan.planned_for && <span className="tabular">{fmtShortDate(plan.planned_for)}</span>}
        <span className="ml-auto"><StatusDot status={plan.status} label /></span>
      </div>
      <div className="mt-1.5 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className={`line-clamp-2 font-medium leading-snug ${cancelled ? 'line-through' : ''}`}>{plan.title}</p>
          {(plan.topic || plan.owner) && (
            <p className="mt-0.5 truncate text-xs text-cream-mute">
              {plan.topic ? topicLabel(plan.topic) : ''}{plan.topic && plan.owner ? ' · ' : ''}{plan.owner ? plan.owner.split('@')[0] : ''}
            </p>
          )}
        </div>
        {post && <Thumb post={post} badge={false} className="h-11 w-11 shrink-0 rounded-lg" />}
      </div>
    </div>
  );
}
