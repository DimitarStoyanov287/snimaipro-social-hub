import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import Icon from '../components/Icon';
import BrandAssetsPanel from '../components/montage/BrandAssetsPanel';
import FontsPanel from '../components/montage/FontsPanel';
import NewJobForm from '../components/montage/NewJobForm';
import { plural, ProgressBar, StatusChip } from '../components/montage/parts';
import { Empty, ErrorBox, Loading, PageHeader } from '../components/ui';
import { api } from '../data';
import { fmtDateTime, relativeTime } from '../lib/format';
import { hasScript, isActiveJob, jobLines } from '../lib/montageUi';
import { useAsync } from '../lib/useAsync';
import { usePolled } from '../lib/usePolled';
import type { EditJob, EditVariant } from '../types/db';

export default function Montage() {
  const [draft, setDraft] = useState('');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const jobsQ = usePolled(() => api.getEditJobs(), [], (jobs) => jobs.some(isActiveJob), 10000);
  const variantsQ = usePolled(() => api.getAllVariants().catch(() => [] as EditVariant[]), [], (v) => v.some((x) => x.status === 'queued' || x.status === 'rendering'), 10000);
  const variantsByJob = useMemo(() => {
    const m = new Map<string, EditVariant[]>();
    for (const v of variantsQ.data ?? []) m.set(v.job_id, [...(m.get(v.job_id) ?? []), v]);
    return m;
  }, [variantsQ.data]);
  const plansQ = useAsync(() => api.getPlannedPosts().catch(() => []), []);
  const plans = plansQ.data ?? [];
  const planById = useMemo(() => new Map(plans.map((p) => [p.id, p])), [plans]);

  const formOpen = params.get('new') === '1';
  const planParam = params.get('plan');
  const setForm = (open: boolean, plan?: string | null) => {
    const next = new URLSearchParams(params);
    if (open) { next.set('new', '1'); if (plan) next.set('plan', plan); else next.delete('plan'); } else { next.delete('new'); next.delete('plan'); }
    setParams(next, { replace: true });
  };

  const jobs = jobsQ.data;
  return (
    <div>
      <PageHeader
        title="Монтаж"
        sub="Транскрипти, избор на най-добрия дубъл и субтитри от суровите клипове, готови за DaVinci Resolve."
        right={!formOpen && (
          <button className="btn btn-primary" onClick={() => setForm(true)}>
            <Icon name="plus" className="h-4 w-4" /> Нова обработка
          </button>
        )}
      />

      {formOpen && !plansQ.loading && (
        <NewJobForm
          key={planParam ?? 'free'}
          plans={plans} initialPlanId={planParam}
          onScriptChange={setDraft} onCreated={(job) => navigate(`/montage/${job.id}`)} onCancel={() => setForm(false)}
        />
      )}

      <div className="mb-6 grid items-start gap-6 lg:grid-cols-2">
        <FontsPanel />
        <BrandAssetsPanel script={draft} />
      </div>

      {jobsQ.loading && !jobs && <Loading />}
      {jobsQ.error && <ErrorBox message={jobsQ.error} onRetry={jobsQ.reload} />}
      {jobs && jobs.length === 0 && (
        <Empty>
          <p className="font-display text-xl text-cream">Още няма обработки</p>
          <p className="mx-auto mt-1 max-w-md text-sm">Сложи клиповете в папка в Google Drive и създай обработка. Ще получиш транскрипт, готов избор на дубли и субтитри.</p>
          {!formOpen && <button className="btn btn-primary mt-4" onClick={() => setForm(true)}>Нова обработка</button>}
        </Empty>
      )}
      {jobs && jobs.length > 0 && (
        <>
          <p className="sr-only" role="status" aria-live="polite">{jobsQ.polling ? 'Списъкът се обновява на всеки 10 секунди.' : ''}</p>
          <ul className="space-y-3" aria-label="Обработки">
            {jobs.map((j, i) => <JobRow key={j.id} job={j} planTitle={j.plan_id ? planById.get(j.plan_id)?.title ?? null : null} variants={variantsByJob.get(j.id) ?? []} delay={i * 40} />)}
          </ul>
          {jobsQ.polling && <p className="mt-3 text-xs text-cream-mute">Списъкът се обновява сам на всеки 10 секунди.</p>}
        </>
      )}
    </div>
  );
}

function JobRow({ job, planTitle, variants, delay }: { job: EditJob; planTitle: string | null; variants: EditVariant[]; delay: number }) {
  const lines = jobLines(job).length;
  const active = isActiveJob(job);
  return (
    <li className="panel animate-rise" style={{ animationDelay: `${delay}ms` }}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl font-bold leading-snug sm:text-2xl">
            <Link to={`/montage/${job.id}`} className="break-words hover:text-brand-yellow">{job.title}</Link>
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-cream-dim">
            <span className="tabular">{fmtDateTime(job.created_at)}</span>
            <span aria-hidden="true">·</span>
            {variants.length > 0 && (
              <>
                <span className="inline-flex items-center gap-1" data-testid="variant-hint">
                  <Icon name="film" className="h-3.5 w-3.5 shrink-0" />
                  {plural(variants.length, 'вариант', 'варианта')}
                  {variants.find((x) => x.selected) && <span className="font-semibold text-brand-yellow">{`, избран: ${variants.find((x) => x.selected)!.name}`}</span>}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{hasScript(job) ? `Със сценарий${lines ? `: ${plural(lines, 'ред', 'реда')}` : ''}` : 'Без сценарий'}</span>
            {planTitle && (
              <>
                <span aria-hidden="true">·</span>
                <Link to={`/planner?plan=${job.plan_id}`} className="inline-flex max-w-full items-center gap-1 hover:text-brand-yellow">
                  <Icon name="planner" className="h-3.5 w-3.5 shrink-0" /><span className="truncate">План: {planTitle}</span>
                </Link>
              </>
            )}
            {!planTitle && job.plan_id && (
              <Link to={`/planner?plan=${job.plan_id}`} className="inline-flex items-center gap-1 hover:text-brand-yellow">
                <Icon name="planner" className="h-3.5 w-3.5" />План
              </Link>
            )}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <StatusChip status={job.status} />
          <Link to={`/montage/${job.id}`} className="btn btn-ghost !min-h-[36px] !px-3" aria-label={`Отвори: ${job.title}`}>Отвори</Link>
        </div>
      </div>

      {active && (
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between gap-3 text-xs text-cream-dim">
            <span className="min-w-0 truncate">{job.status === 'queued' ? 'Чака реда си. Обработката стартира в рамките на 15 минути.' : job.message || 'Обработва се'}</span>
            <span className="tabular shrink-0 font-semibold text-cream">{job.progress}%</span>
          </div>
          <ProgressBar value={job.progress} label={`Напредък: ${job.title}`} />
        </div>
      )}
      {job.status === 'error' && <p className="mt-3 text-sm text-down" role="alert">{job.message || 'Обработката се провали.'}</p>}
      {job.status === 'done' && job.finished_at && (
        <p className="mt-2 text-xs text-cream-mute">Приключила {relativeTime(job.finished_at)}{job.message ? `. ${job.message}` : ''}</p>
      )}
    </li>
  );
}
