import { useCallback, useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import Icon from '../components/Icon';
import PlanCard, { FormatGlyph } from '../components/planner/PlanCard';
import PlanEditor from '../components/planner/PlanEditor';
import { ErrorBox, Loading, PageHeader, Segmented } from '../components/ui';
import { api } from '../data';
import { useAuth } from '../lib/auth';
import {
  addDays, addMonths, dayNum, fmtDayLong, fmtDayShort, fmtMonth, monthWeeks, sofiaHm, sofiaToIso, startOfMonth, startOfWeek, todayYmd,
} from '../lib/dates';
import { WEEKDAYS, WEEKDAYS_LONG } from '../lib/labels';
import {
  DEFAULT_TIME, isActive, PLAN_FORMAT_LABELS, PLAN_FORMATS, PLAN_STATUSES, planDay, planFormatOfPost, postsWord, sortByTime, STATUS_COLORS,
  STATUS_LABELS, TARGET_PER_WEEK, weekCount,
} from '../lib/planner';
import { useAsync } from '../lib/useAsync';
import { useMedia } from '../lib/useMedia';
import type { EditJob, PlannedPost, PlannedPostInput, PlannedPostPatch, PlanStatus } from '../types/db';

type View = 'month' | 'week' | 'board';
const IG_PREFIX = 'ig:';
const isPostCard = (p: PlannedPost) => p.id.startsWith(IG_PREFIX);
type EditorState = { plan: PlannedPost | null; defaults?: Partial<PlannedPostInput> } | null;
const HINT_DAYS = 14;

export default function Planner() {
  const { email } = useAuth();
  const q = useAsync(async () => {
    const [plans, posts, jobs] = await Promise.all([
      api.getPlannedPosts(), api.getPosts(),
      api.getEditJobs().catch(() => [] as EditJob[]), // montage tables may not exist yet
    ]);
    return { plans, posts, jobs };
  }, []);
  const [params, setParams] = useSearchParams();
  const [plans, setPlans] = useState<PlannedPost[]>([]);
  const [view, setView] = useState<View>('month');
  const [cursor, setCursor] = useState(todayYmd());
  const [fFormat, setFFormat] = useState('all');
  const [fStatus, setFStatus] = useState('all');
  const [fOwner, setFOwner] = useState('all');
  const [editor, setEditor] = useState<EditorState>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [quick, setQuick] = useState('');
  const desktop = useMedia('(min-width: 768px)');

  useEffect(() => { if (q.data) setPlans(q.data.plans); }, [q.data]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4500); return () => clearTimeout(t); }, [toast]);

  const posts = q.data?.posts;
  const jobByPlan = useMemo(() => {
    const m = new Map<string, EditJob>();
    for (const j of q.data?.jobs ?? []) if (j.plan_id && !m.has(j.plan_id)) m.set(j.plan_id, j); // jobs come newest first
    return m;
  }, [q.data]);
  const postMap = useMemo(() => new Map((posts ?? []).map((p) => [p.id, p])), [posts]);
  const today = todayYmd();

  // Open the editor from ?plan=<id> (links from Overview and Post detail).
  const planParam = params.get('plan');
  useEffect(() => {
    if (!planParam || !q.data) return;
    const p = plans.find((x) => x.id === planParam) ?? q.data.plans.find((x) => x.id === planParam);
    if (p) {
      setEditor({ plan: p });
      const d = planDay(p);
      if (d) setCursor(d);
    }
    const next = new URLSearchParams(params); next.delete('plan'); setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planParam, q.data]);

  // Every real Instagram post shows in the calendar. Posts without a plan get a read-only
  // "published" card (id ig:<postId>); opening it creates a real plan linked to the post.
  const postCards = useMemo<PlannedPost[]>(() => {
    const linked = new Set(plans.map((p) => p.linked_post_id).filter(Boolean) as string[]);
    return (posts ?? [])
      .filter((p) => !linked.has(p.id) && p.product_type !== 'STORY')
      .map((p) => ({
        id: `${IG_PREFIX}${p.id}`,
        title: (p.caption || '').split('\n').find((l) => l.trim())?.trim().slice(0, 90) || 'Публикация без текст',
        format: planFormatOfPost(p),
        status: 'published' as PlanStatus,
        planned_for: p.posted_at,
        topic: p.topic, hook_type: p.hook_type, hook: null,
        caption: p.caption || null, script: null, notes: null, owner: null,
        linked_post_id: p.id, created_by: null,
        created_at: p.posted_at, updated_at: p.posted_at,
      }));
  }, [posts, plans]);
  const allPlans = useMemo(() => [...plans, ...postCards], [plans, postCards]);

  const owners = useMemo(() => {
    const s = new Set<string>();
    plans.forEach((p) => p.owner && s.add(p.owner));
    if (email) s.add(email);
    return [...s].sort();
  }, [plans, email]);

  const visible = useMemo(() => allPlans.filter((p) =>
    (fFormat === 'all' || p.format === fFormat) &&
    (fStatus === 'all' || p.status === fStatus) &&
    (fOwner === 'all' || (fOwner === 'none' ? !p.owner : p.owner === fOwner))), [allPlans, fFormat, fStatus, fOwner]);

  const byDay = useMemo(() => {
    const m = new Map<string, PlannedPost[]>();
    for (const p of visible) {
      const d = planDay(p);
      if (!d) continue;
      m.set(d, [...(m.get(d) ?? []), p]);
    }
    m.forEach((v) => v.sort(sortByTime));
    return m;
  }, [visible]);
  const backlog = useMemo(() => visible.filter((p) => !p.planned_for).sort((a, b) => b.created_at.localeCompare(a.created_at)), [visible]);

  // Days that really have nothing planned (ignores filters and cancelled plans).
  const busyDays = useMemo(() => {
    const s = new Set<string>();
    allPlans.forEach((p) => { const d = planDay(p); if (d && isActive(p)) s.add(d); });
    return s;
  }, [allPlans]);
  const isEmptyHint = useCallback(
    (d: string) => d >= today && d < addDays(today, HINT_DAYS) && !busyDays.has(d), [today, busyDays],
  );

  // ---------- mutations (optimistic, reverted on failure) ----------
  const patchPlan = useCallback(async (id: string, patch: PlannedPostPatch) => {
    const before = plans.find((p) => p.id === id);
    if (!before) return;
    setPlans((cur) => cur.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    try {
      const row = await api.updatePlannedPost(id, patch);
      setPlans((cur) => cur.map((p) => (p.id === id ? row : p)));
    } catch (e) {
      setPlans((cur) => cur.map((p) => (p.id === id ? before : p)));
      setToast((e as Error).message);
    }
  }, [plans]);

  const saveFromEditor = useCallback(async (input: PlannedPostInput, id: string | null) => {
    if (id) {
      const row = await api.updatePlannedPost(id, input);
      setPlans((cur) => cur.map((p) => (p.id === id ? row : p)));
    } else {
      const row = await api.createPlannedPost(input);
      setPlans((cur) => [...cur, row]);
      const d = planDay(row);
      if (d) setCursor(d);
    }
    setEditor(null);
  }, []);

  const deleteFromEditor = useCallback(async (id: string) => {
    await api.deletePlannedPost(id);
    setPlans((cur) => cur.filter((p) => p.id !== id));
    setEditor(null);
  }, []);

  const quickAdd = async () => {
    const title = quick.trim();
    if (!title) return;
    setQuick('');
    try {
      const row = await api.createPlannedPost({ title, status: 'idea', format: 'REELS', planned_for: null, owner: email });
      setPlans((cur) => [...cur, row]);
    } catch (e) { setToast((e as Error).message); }
  };

  const openFromPost = (pc: PlannedPost) => {
    const { id: _id, created_at: _c, updated_at: _u, created_by: _b, ...rest } = pc;
    setEditor({ plan: null, defaults: { ...rest, owner: email } });
  };

  const openNew = (day?: string) => setEditor({
    plan: null,
    defaults: day ? { planned_for: sofiaToIso(day, DEFAULT_TIME), status: 'draft' } : { status: 'idea', planned_for: null },
  });

  // ---------- drag and drop ----------
  const onDragStart = (e: DragEvent, p: PlannedPost) => {
    e.dataTransfer.setData('text/plain', p.id);
    e.dataTransfer.effectAllowed = 'move';
    setDragId(p.id);
  };
  const onDragEnd = () => { setDragId(null); setOver(null); };
  const zone = (key: string, onDrop: (id: string) => void) => ({
    onDragOver: (e: DragEvent) => { if (!dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== key) setOver(key); },
    onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver((o) => (o === key ? null : o)); },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('text/plain') || dragId;
      setDragId(null); setOver(null);
      if (id) onDrop(id);
    },
  });
  const dropDay = (day: string) => (id: string) => {
    const p = plans.find((x) => x.id === id);
    if (!p) return;
    const t = p.planned_for ? sofiaHm(p.planned_for) : DEFAULT_TIME;
    if (p.planned_for && planDay(p) === day) return;
    void patchPlan(id, { planned_for: sofiaToIso(day, t) });
  };
  const dropBacklog = (id: string) => { const p = plans.find((x) => x.id === id); if (p?.planned_for) void patchPlan(id, { planned_for: null }); };
  const dropStatus = (s: PlanStatus) => (id: string) => { const p = plans.find((x) => x.id === id); if (p && p.status !== s) void patchPlan(id, { status: s }); };

  if (q.loading) return <Loading />;
  if (q.error) return <ErrorBox message={q.error} onRetry={q.reload} />;

  // ---------- derived UI ----------
  const weekStart = startOfWeek(cursor);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const weeks = monthWeeks(cursor);
  const thisWeek = weekCount(allPlans, today);
  const nextWeek = weekCount(allPlans, addDays(today, 7));
  const label = view === 'week' ? `${fmtDayShort(weekDays[0])} до ${fmtDayShort(weekDays[6])}` : fmtMonth(cursor);
  const step = (dir: -1 | 1) => setCursor(view === 'week' ? addDays(cursor, dir * 7) : addMonths(startOfMonth(cursor), dir));
  const filtersOn = fFormat !== 'all' || fStatus !== 'all' || fOwner !== 'all';

  const cardProps = (p: PlannedPost) => ({
    plan: p, post: p.linked_post_id ? postMap.get(p.linked_post_id) : undefined,
    dragging: dragId === p.id,
    onOpen: (pl: PlannedPost) => (isPostCard(pl) ? openFromPost(pl) : setEditor({ plan: pl })),
    // A published Instagram post cannot be moved in time.
    onDragStart: isPostCard(p) ? undefined : onDragStart,
    onDragEnd,
  });
  const dayRowProps = {
    today, byDay, isEmptyHint, over, zone, dropDay, openNew, cardProps,
  };

  return (
    <div>
      <PageHeader
        title="Планер"
        sub="Планирай публикациите, дръпни карта към друг ден и свържи плана с реалния пост."
        right={<button className="btn btn-primary" onClick={() => openNew()}><Icon name="plus" className="h-4 w-4" /> Нова идея</button>}
      />

      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
        {view !== 'board' && (
          <div className="flex items-center gap-1" role="group" aria-label="Период">
            <button className="grid h-10 w-10 place-items-center rounded-full border border-cream/20 hover:border-brand-yellow hover:text-brand-yellow" onClick={() => step(-1)} aria-label="Назад"><Icon name="chevL" /></button>
            <button className="btn btn-ghost !min-h-[40px] !px-4" onClick={() => setCursor(today)}>Днес</button>
            <button className="grid h-10 w-10 place-items-center rounded-full border border-cream/20 hover:border-brand-yellow hover:text-brand-yellow" onClick={() => step(1)} aria-label="Напред"><Icon name="chevR" /></button>
            <h2 className="ml-2 min-w-[8.5rem] font-display text-xl font-bold sm:text-2xl" aria-live="polite">{label}</h2>
          </div>
        )}
        <div className="ml-auto">
          <Segmented<View> label="Изглед" value={view} onChange={setView}
            options={[{ value: 'month', label: 'Месец' }, { value: 'week', label: 'Седмица' }, { value: 'board', label: 'Табло' }]} />
        </div>
      </div>

      <div className="panel mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(3,minmax(0,1fr))_auto] lg:items-end">
        <Filter label="Формат" value={fFormat} onChange={setFFormat}
          options={[['all', 'Всички формати'], ...PLAN_FORMATS.map((f) => [f, PLAN_FORMAT_LABELS[f]] as [string, string])]} />
        <Filter label="Статус" value={fStatus} onChange={setFStatus}
          options={[['all', 'Всички статуси'], ...PLAN_STATUSES.map((s) => [s, STATUS_LABELS[s]] as [string, string])]} />
        <Filter label="Отговорник" value={fOwner} onChange={setFOwner}
          options={[['all', 'Всички'], ...owners.map((o) => [o, o] as [string, string]), ['none', 'Без отговорник']]} />
        {filtersOn && <button className="btn btn-ghost" onClick={() => { setFFormat('all'); setFStatus('all'); setFOwner('all'); }}>Изчисти</button>}
      </div>

      <div className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Честота на публикуване">
        <FrequencyChip label="Тази седмица" n={thisWeek} />
        <FrequencyChip label="Следващата седмица" n={nextWeek} />
      </div>

      {view === 'board' ? (
        <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-3 [contain:paint] sm:mx-0 sm:px-0" data-testid="board">
          {PLAN_STATUSES.map((s) => {
            const items = visible.filter((p) => p.status === s).sort((a, b) => (a.planned_for ?? '9').localeCompare(b.planned_for ?? '9'));
            const key = `status:${s}`;
            return (
              <section key={s} aria-label={STATUS_LABELS[s]} {...zone(key, dropStatus(s))}
                className={`w-[260px] shrink-0 snap-start rounded-2xl border p-2.5 transition ${over === key ? 'border-brand-yellow bg-brand-yellow/5' : 'border-cream/10 bg-ink-700/50'}`}>
                <h3 className="mb-2 flex items-center gap-2 px-1 text-sm font-semibold">
                  <span className="inline-block h-2.5 w-2.5 rounded-full" style={s === 'idea' ? { border: `2px solid ${STATUS_COLORS[s]}` } : { background: STATUS_COLORS[s] }} aria-hidden="true" />
                  {STATUS_LABELS[s]} <span className="tabular text-cream-dim">{items.length}</span>
                </h3>
                <div className="min-h-[80px] space-y-2">
                  {items.map((p) => <PlanCard key={p.id} {...cardProps(p)} showDate />)}
                  {items.length === 0 && <p className="px-1 py-4 text-center text-xs text-cream-mute">Дръпни карта тук</p>}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_232px]">
          <div className="min-w-0">
            {view === 'month' && desktop ? (
              <MonthGrid weeks={weeks} cursor={cursor} {...dayRowProps}
                onMore={(d) => { setCursor(d); setView('week'); }} />
            ) : (
              <Agenda days={view === 'week' ? weekDays : weeks.flat().filter((d) => d.slice(0, 7) === cursor.slice(0, 7))}
                onlyActive={view === 'month'} {...dayRowProps} />
            )}
          </div>
          <Backlog items={backlog} over={over} zone={zone} dropBacklog={dropBacklog} cardProps={cardProps}
            quick={quick} setQuick={setQuick} quickAdd={quickAdd} />
        </div>
      )}

      {toast && (
        <div role="alert" className="fixed inset-x-4 bottom-24 z-[60] mx-auto max-w-md rounded-xl border border-down/50 bg-ink-900 px-4 py-3 text-sm shadow-xl lg:bottom-8">
          {toast}
        </div>
      )}

      {editor && posts && (
        <PlanEditor
          key={editor.plan?.id ?? 'new'} plan={editor.plan} defaults={editor.defaults} posts={posts} plans={plans}
          montageJob={editor.plan ? jobByPlan.get(editor.plan.id) ?? null : null}
          owners={owners} defaultOwner={email} onSave={saveFromEditor} onDelete={deleteFromEditor} onClose={() => setEditor(null)}
        />
      )}
    </div>
  );
}

function Filter({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]> }) {
  return (
    <label className="block min-w-0">
      <span className="eyebrow mb-1 block">{label}</span>
      <select className="field" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

function FrequencyChip({ label, n }: { label: string; n: number }) {
  const ok = n >= TARGET_PER_WEEK;
  return (
    <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 ${ok ? 'border-up/50 text-up' : 'border-cream/20 text-cream-dim'}`}>
      <Icon name={ok ? 'check' : 'planner'} className="h-4 w-4" />
      <span>{label}: <strong className="tabular text-cream">{postsWord(n)}</strong>{' '}
        <span className="text-cream-mute">(цел {TARGET_PER_WEEK})</span></span>
    </span>
  );
}

type RowProps = {
  today: string;
  byDay: Map<string, PlannedPost[]>;
  isEmptyHint: (d: string) => boolean;
  over: string | null;
  zone: (key: string, onDrop: (id: string) => void) => Record<string, unknown>;
  dropDay: (day: string) => (id: string) => void;
  openNew: (day?: string) => void;
  cardProps: (p: PlannedPost) => React.ComponentProps<typeof PlanCard>;
};

const EmptyMark = () => <span className="text-[10px] italic text-cream-mute">празен ден</span>;

function MonthGrid({ weeks, cursor, today, byDay, isEmptyHint, over, zone, dropDay, openNew, cardProps, onMore }: RowProps & {
  weeks: string[][]; cursor: string; onMore: (d: string) => void;
}) {
  return (
    <div className="panel !p-2" role="grid" aria-label="Календар за месеца">
      <div className="mb-1 grid grid-cols-7 gap-1" role="row">
        {WEEKDAYS.map((w, i) => <div key={w} role="columnheader" aria-label={WEEKDAYS_LONG[i]} className="px-1 text-center text-[11px] font-semibold uppercase tracking-wider text-cream-dim">{w}</div>)}
      </div>
      <div className="space-y-1">
        {weeks.map((w) => (
          <div key={w[0]} className="grid grid-cols-7 gap-1" role="row">
            {w.map((d) => {
              const items = byDay.get(d) ?? [];
              const inMonth = d.slice(0, 7) === cursor.slice(0, 7);
              const isToday = d === today;
              const key = `day:${d}`;
              return (
                <div
                  key={d} role="gridcell" data-day={d} aria-label={fmtDayLong(d)}
                  {...zone(key, dropDay(d))}
                  onClick={() => openNew(d)}
                  className={`group relative min-h-[112px] cursor-pointer rounded-lg border p-1 transition ${
                    over === key ? 'border-brand-yellow bg-brand-yellow/10' : isToday ? 'border-brand-yellow/70 bg-brand-yellow/[0.06]' : 'border-cream/10 hover:border-cream/25'
                  } ${inMonth ? '' : 'opacity-45'} ${d < today ? 'bg-ink-900/30' : ''}`}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span className={`tabular grid h-6 min-w-[24px] place-items-center rounded-full px-1 text-xs font-semibold ${isToday ? 'bg-brand-yellow text-ink' : 'text-cream-dim'}`}>
                      {dayNum(d)}{isToday && <span className="sr-only"> днес</span>}
                    </span>
                    <button type="button" onClick={(e) => { e.stopPropagation(); openNew(d); }} aria-label={`Нов план за ${fmtDayLong(d)}`}
                      className="grid h-6 w-6 place-items-center rounded-full text-cream-dim opacity-0 transition hover:bg-cream/10 hover:text-brand-yellow focus-visible:opacity-100 group-hover:opacity-100">
                      <Icon name="plus" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="space-y-1">
                    {items.slice(0, 3).map((p) => <PlanCard key={p.id} {...cardProps(p)} variant="compact" />)}
                    {items.length > 3 && (
                      <button type="button" onClick={(e) => { e.stopPropagation(); onMore(d); }} className="w-full rounded px-1 py-0.5 text-left text-[11px] font-semibold text-brand-yellow hover:underline">
                        още {items.length - 3}
                      </button>
                    )}
                    {items.length === 0 && isEmptyHint(d) && <div className="px-1"><EmptyMark /></div>}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** One row per day: used for the week view on every screen and as the month agenda on phones. */
function Agenda({ days, onlyActive, today, byDay, isEmptyHint, over, zone, dropDay, openNew, cardProps }: RowProps & { days: string[]; onlyActive: boolean }) {
  const rows = onlyActive ? days.filter((d) => (byDay.get(d)?.length ?? 0) > 0 || isEmptyHint(d)) : days;
  if (rows.length === 0) {
    return <div className="panel py-10 text-center text-cream-dim">Няма планирани публикации този месец. <button className="text-brand-yellow underline" onClick={() => openNew(days[0] >= today ? days[0] : today)}>Добави план</button></div>;
  }
  return (
    <ol className="space-y-2" aria-label="Дни">
      {rows.map((d) => {
        const items = byDay.get(d) ?? [];
        const key = `day:${d}`;
        const isToday = d === today;
        return (
          <li
            key={d} data-day={d} {...zone(key, dropDay(d))} onClick={() => openNew(d)}
            className={`flex cursor-pointer flex-col gap-2 rounded-2xl border p-3 transition sm:flex-row ${
              over === key ? 'border-brand-yellow bg-brand-yellow/10' : isToday ? 'border-brand-yellow/60 bg-brand-yellow/[0.05]' : 'border-cream/10 bg-ink-700/50'} ${d < today ? 'opacity-80' : ''}`}
          >
            <div className="flex items-center justify-between sm:block sm:w-28 sm:shrink-0">
              <div>
                <p className={`text-sm font-semibold ${isToday ? 'text-brand-yellow' : ''}`}>{fmtDayLong(d)}</p>
                {isToday && <p className="text-xs text-brand-yellow">Днес</p>}
                {items.length === 0 && isEmptyHint(d) && <p className="mt-0.5"><EmptyMark /></p>}
              </div>
              <button type="button" onClick={(e) => { e.stopPropagation(); openNew(d); }} aria-label={`Нов план за ${fmtDayLong(d)}`}
                className="grid h-9 w-9 place-items-center rounded-full border border-cream/20 text-cream-dim hover:border-brand-yellow hover:text-brand-yellow sm:mt-2 sm:h-8 sm:w-8">
                <Icon name="plus" className="h-4 w-4" />
              </button>
            </div>
            <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {items.map((p) => <PlanCard key={p.id} {...cardProps(p)} />)}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Backlog({ items, over, zone, dropBacklog, cardProps, quick, setQuick, quickAdd }: {
  items: PlannedPost[]; over: string | null; zone: RowProps['zone']; dropBacklog: (id: string) => void;
  cardProps: RowProps['cardProps']; quick: string; setQuick: (s: string) => void; quickAdd: () => void;
}): ReactNode {
  return (
    <aside
      aria-label="Банка с идеи" {...zone('backlog', dropBacklog)} data-testid="backlog"
      className={`rounded-2xl border p-3 transition md:sticky md:top-4 ${over === 'backlog' ? 'border-brand-yellow bg-brand-yellow/10' : 'border-cream/10 bg-ink-700/70'}`}
    >
      <h2 className="font-display text-lg font-bold">Банка с идеи <span className="tabular text-sm text-cream-dim">{items.length}</span></h2>
      <p className="mb-2 text-xs text-cream-mute">Без дата. Дръпни карта към ден или обратно.</p>
      <form onSubmit={(e) => { e.preventDefault(); quickAdd(); }} className="mb-2 flex gap-1.5">
        <label className="min-w-0 flex-1">
          <span className="sr-only">Бърза идея</span>
          <input className="field !min-h-[36px] !py-1" placeholder="Бърза идея, Enter" value={quick} onChange={(e) => setQuick(e.target.value)} maxLength={200} />
        </label>
        <button type="submit" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-yellow text-ink disabled:opacity-40" disabled={!quick.trim()} aria-label="Добави идея">
          <Icon name="plus" className="h-4 w-4" />
        </button>
      </form>
      <div className="max-h-[60vh] space-y-2 overflow-y-auto pr-0.5 md:max-h-[calc(100vh-14rem)]">
        {items.map((p) => <PlanCard key={p.id} {...cardProps(p)} />)}
        {items.length === 0 && <p className="py-6 text-center text-sm text-cream-mute">Няма идеи. Добави първата.</p>}
      </div>
      <p className="mt-2 hidden text-[11px] text-cream-mute md:block"><FormatGlyph format="REELS" className="inline h-3 w-3" /> Reels · <FormatGlyph format="CAROUSEL" className="inline h-3 w-3" /> Карусел · <FormatGlyph format="IMAGE" className="inline h-3 w-3" /> Снимка · <FormatGlyph format="STORY" className="inline h-3 w-3" /> Story</p>
    </aside>
  );
}
