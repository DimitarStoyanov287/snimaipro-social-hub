import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import Icon from '../components/Icon';
import CaptionsPanel from '../components/montage/CaptionsPanel';
import ExportPanel from '../components/montage/ExportPanel';
import { plural, ProgressBar, StatusChip } from '../components/montage/parts';
import ScriptView from '../components/montage/ScriptView';
import VariantsSection from '../components/montage/VariantsSection';
import TranscriptView from '../components/montage/TranscriptView';
import { ErrorBox, Kpi, Loading } from '../components/ui';
import { api } from '../data';
import { startNow } from '../data/dispatch';
import { fmtDateTime, fmtInt } from '../lib/format';
import { buildExports, clock, pickTimelineFps } from '../lib/montage';
import { FPS_LABEL, hasScript, isActiveJob, jobLines } from '../lib/montageUi';
import { usePolled } from '../lib/usePolled';
import type { EditJobDetail } from '../types/db';

type Tab = 'script' | 'transcript';

export default function MontageJob() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const q = usePolled(() => api.getEditJob(id), [id], (d) => !!d && isActiveJob(d.job), 10000);
  const [tab, setTab] = useState<Tab | null>(null);
  const [query, setQuery] = useState('');
  const [confirm, setConfirm] = useState<'requeue' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLine, setBusyLine] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);

  const detail = q.data;
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4500); return () => clearTimeout(t); }, [toast]);

  const job = detail?.job;
  const lines = useMemo(() => (job ? jobLines(job) : []), [job]);
  const scripted = !!job && hasScript(job);
  const activeTab: Tab = tab ?? (scripted ? 'script' : 'transcript');
  const fps = useMemo(() => pickTimelineFps(job?.timeline_fps, detail?.clips ?? []), [job?.timeline_fps, detail?.clips]);
  const cueSamples = useMemo(() => (detail && scripted ? buildExports(detail).cues : []), [detail, scripted]);
  const footage = useMemo(() => (detail?.clips ?? []).reduce((s, c) => s + c.duration_s, 0), [detail?.clips]);

  async function choose(lineIdx: number, takeId: number) {
    if (!detail) return;
    const before = detail;
    const apply = (d: EditJobDetail): EditJobDetail => ({
      ...d, takes: d.takes.map((t) => (t.line_idx === lineIdx ? { ...t, chosen: t.id === takeId } : t)),
    });
    q.setData(apply(detail)); // optimistic
    setBusyLine(lineIdx);
    try {
      await api.setChosenTake(detail.job.id, lineIdx, takeId);
      setToast(`Ред ${lineIdx + 1}: дублът е сменен.`);
    } catch (e) {
      q.setData(before);
      setToast(`Не се получи: ${(e as Error).message}`);
      void q.refresh();
    } finally {
      setBusyLine(null);
    }
  }

  async function requeue() {
    if (!job) return;
    setBusy(true);
    try { await api.requeueEditJob(job.id); setConfirm(null); setTab(null); await q.reload(); setToast('Обработката е пусната отново.'); void startNow(); }
    catch (e) { setToast(`Не се получи: ${(e as Error).message}`); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!job) return;
    setBusy(true);
    try { await api.deleteEditJob(job.id); navigate('/montage', { replace: true }); }
    catch (e) { setToast(`Не се получи: ${(e as Error).message}`); setBusy(false); }
  }

  function searchTranscripts(text: string) {
    setQuery(text);
    setTab('transcript');
    setTimeout(() => searchRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }

  if (q.loading && !detail) return <Loading />;
  if (q.error) return <ErrorBox message={q.error} onRetry={q.reload} />;
  if (!detail || !job) {
    return (
      <div className="panel py-10 text-center">
        <p className="font-display text-xl">Обработката не е намерена</p>
        <Link to="/montage" className="btn btn-primary mt-4">Към Монтаж</Link>
      </div>
    );
  }

  const active = isActiveJob(job);
  const matched = lines.filter((_, i) => detail.takes.some((t) => t.line_idx === i && t.chosen)).length;
  const hasData = detail.clips.length > 0;

  return (
    <div>
      <Link to="/montage" className="mb-3 inline-flex items-center gap-1 text-sm text-cream-dim hover:text-brand-yellow">
        <Icon name="back" className="h-4 w-4" /> Монтаж
      </Link>

      <header className="mb-5 animate-rise">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0 flex-1">
            <h1 className="break-words font-display text-3xl font-bold leading-tight sm:text-4xl">{job.title}</h1>
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-cream-dim">
              <StatusChip status={job.status} />
              <span className="tabular">{fmtDateTime(job.created_at)}</span>
              {job.plan_id && (
                <>
                  <span aria-hidden="true">·</span>
                  <Link to={`/planner?plan=${job.plan_id}`} className="inline-flex items-center gap-1 hover:text-brand-yellow">
                    <Icon name="planner" className="h-4 w-4" /> Към плана
                  </Link>
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-ghost lg:hidden" onClick={() => exportRef.current?.scrollIntoView({ behavior: 'smooth' })}>
              <Icon name="download" className="h-4 w-4" /> Експорт
            </button>
            {job.status !== 'queued' && (
              <button type="button" className="btn btn-ghost" onClick={() => setConfirm(confirm === 'requeue' ? null : 'requeue')} aria-expanded={confirm === 'requeue'}>
                <Icon name="sync" className="h-4 w-4" /> Пусни отново
              </button>
            )}
            <button type="button" className="btn btn-ghost hover:!border-down hover:!text-down" onClick={() => setConfirm(confirm === 'delete' ? null : 'delete')} aria-expanded={confirm === 'delete'}>
              <Icon name="trash" className="h-4 w-4" /> Изтрий
            </button>
          </div>
        </div>

        {confirm && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-cream/15 bg-ink-700 p-3" role="alertdialog" aria-label="Потвърждение">
            <span className="mr-auto text-sm">
              {confirm === 'requeue'
                ? 'Да пусна ли обработката отново? Текущите транскрипти и избрани дублове ще се изтрият и ще се създадат наново.'
                : 'Да изтрия ли тази обработка с всички транскрипти и дублове? Файловете в Drive не се пипат.'}
            </span>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirm(null)} disabled={busy}>Отказ</button>
            <button
              type="button" disabled={busy} onClick={confirm === 'requeue' ? requeue : remove}
              className={confirm === 'delete' ? 'btn !bg-brand-red text-white hover:brightness-110' : 'btn btn-primary'}
            >
              {confirm === 'requeue' ? 'Да, пусни отново' : 'Да, изтрий'}
            </button>
          </div>
        )}

        {active && (
          <div className="mt-4 panel" role="status" aria-live="polite">
            <div className="mb-1.5 flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0">{job.status === 'queued' ? 'Чака реда си. Обработката стартира в рамките на 15 минути.' : job.message || 'Обработва се'}</span>
              <span className="tabular shrink-0 font-semibold">{job.progress}%</span>
            </div>
            <ProgressBar value={job.progress} label="Напредък на обработката" />
            <p className="mt-2 text-xs text-cream-mute">Страницата се обновява сама на всеки 10 секунди.</p>
          </div>
        )}
        {job.status === 'error' && (
          <div className="panel mt-4 border-brand-red/50" role="alert">
            <p className="font-semibold text-down">Обработката не успя</p>
            <p className="mt-1 text-sm text-cream-dim">{job.message || 'Няма повече подробности.'}</p>
            <p className="mt-2 text-xs text-cream-mute">Провери дали папката е споделена със service account-а и че съдържа видео файлове, после натисни „Пусни отново“.</p>
          </div>
        )}
      </header>

      {hasData && (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label="Клипове" value={fmtInt(detail.clips.length)} sub={plural(detail.segments.length, 'откъс', 'откъса')} />
          <Kpi label="Суров материал" value={clock(footage)} sub="минути:секунди" delay={50} />
          <Kpi label="Редове с дубъл" value={scripted ? `${fmtInt(matched)}/${fmtInt(lines.length)}` : '–'} sub={scripted ? 'със сценарий' : 'без сценарий'} delay={100} />
          <Kpi label="Таймлайн" value={FPS_LABEL(fps.label)} sub={job.timeline_fps ? 'к/с, зададено' : 'к/с, автоматично'} delay={150} />
        </div>
      )}

      {job.status === 'done' && (
        <VariantsSection
          jobId={job.id} takes={detail.takes} scripted={scripted} captionStyle={job.caption_style} onToast={setToast}
        />
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
          {hasData && scripted && (
            <CaptionsPanel
              jobId={job.id} styleId={job.caption_style} cues={cueSamples} onError={(m) => setToast(m)}
              onChanged={(st) => q.setData({ ...detail, job: { ...detail.job, caption_style: st } })}
            />
          )}
          {hasData || scripted ? (
            <>
              <div role="tablist" aria-label="Изглед" className="mb-4 inline-flex rounded-full border border-cream/15 p-0.5">
                {scripted && <TabBtn id="script" cur={activeTab} onPick={setTab}>Сценарий</TabBtn>}
                <TabBtn id="transcript" cur={activeTab} onPick={setTab}>Транскрипти</TabBtn>
              </div>
              <div ref={searchRef} role="tabpanel" aria-label={activeTab === 'script' ? 'Сценарий' : 'Транскрипти'} className="scroll-mt-4">
                {activeTab === 'script' && scripted ? (
                  <ScriptView
                    lines={lines} clips={detail.clips} takes={detail.takes} fps={fps} busyLine={busyLine} active={active}
                    onChoose={choose} onSearch={searchTranscripts}
                  />
                ) : (
                  <TranscriptView clips={detail.clips} segments={detail.segments} fps={fps} query={query} onQuery={setQuery} />
                )}
              </div>
            </>
          ) : (
            !active && job.status !== 'error' && <p className="panel text-sm text-cream-dim">В папката не са открити клипове.</p>
          )}
        </div>

        {hasData && (
          <aside ref={exportRef} className="min-w-0 scroll-mt-4 lg:sticky lg:top-6">
            <ExportPanel detail={detail} hasScript={scripted} />
          </aside>
        )}
      </div>

      {toast && (
        <div className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md rounded-xl border border-cream/20 bg-ink-800 px-4 py-3 text-center text-sm shadow-2xl lg:bottom-6" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

function TabBtn({ id, cur, onPick, children }: { id: Tab; cur: Tab; onPick: (t: Tab) => void; children: React.ReactNode }) {
  const on = cur === id;
  return (
    <button
      type="button" role="tab" aria-selected={on} onClick={() => onPick(id)}
      className={`min-h-[38px] rounded-full px-4 text-sm font-medium transition ${on ? 'bg-brand-yellow text-ink' : 'text-cream-dim hover:text-cream'}`}
    >
      {children}
    </button>
  );
}
