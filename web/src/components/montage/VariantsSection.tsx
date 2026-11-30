import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../data';
import { startNow } from '../../data/dispatch';
import { fmtDec, fmtInt, fmtShortDate } from '../../lib/format';
import { usePolled } from '../../lib/usePolled';
import type { CaptionStyleId, EditTake, EditVariant, TimelineV1, VariantKind, VariantStatus } from '../../types/db';
import Icon from '../Icon';
import { plural, ProgressBar } from './parts';
import { altDiffers, altItems, customItems, itemsDuration } from './variantItems';

const KIND_LABEL: Record<VariantKind, string> = {
  main: 'Основен', short: 'Кратък', hook: 'Друг hook', alt: 'Други дублове', custom: 'По избор',
};
const STATUS_LABEL: Record<VariantStatus, string> = {
  queued: 'В опашка', rendering: 'Рендерира се', ready: 'Готов', error: 'Грешка',
};
const STATUS_COLOR: Record<VariantStatus, string> = {
  queued: '#6FA8DC', rendering: '#F2C314', ready: '#5FBF9F', error: '#E5736F',
};

const isBusy = (v: EditVariant) => v.status === 'queued' || v.status === 'rendering';
const isFinalBusy = (v: EditVariant) => v.final_status === 'queued' || v.final_status === 'rendering';
const isDriveUrl = (u: string | null) => { try { return !!u && new URL(u).protocol === 'https:'; } catch { return false; } };

/** Counts for the card: joins between items, fades and whips, punch-ins, sound effects. */
export function timelineSummary(t: TimelineV1 | null): { cuts: number; transitions: number; punches: number; sfx: number } | null {
  if (!t || !Array.isArray(t.video)) return null;
  const types = t.video.slice(1).map((v) => v.transitionIn?.type);
  return {
    cuts: Math.max(0, t.video.length - 1),
    transitions: types.filter((x) => x === 'fade' || x === 'whip').length,
    punches: types.filter((x) => x === 'punch').length + t.video.reduce((n, v) => n + (v.punch?.length ?? 0), 0),
    sfx: t.audio?.sfx?.length ?? 0,
  };
}
const isExpired = (v: EditVariant) =>
  v.status === 'ready' && (!v.preview_path || (!!v.preview_expires_at && Date.parse(v.preview_expires_at) < Date.now()));
const durationLabel = (s: number | null) => (s == null ? 'Още без времетраене' : s < 60 ? `${fmtInt(s)} с` : `${fmtInt(Math.floor(s / 60))}:${String(Math.round(s % 60)).padStart(2, '0')} мин`);

interface Props {
  jobId: string;
  /** Takes of the job: custom and alt variants are built from them. */
  takes: EditTake[];
  scripted: boolean;
  captionStyle: CaptionStyleId;
  onToast: (m: string) => void;
}

export default function VariantsSection({ jobId, takes, scripted, captionStyle, onToast }: Props) {
  const q = usePolled(() => api.getVariants(jobId), [jobId], (v) => v.some((x) => isBusy(x) || isFinalBusy(x)), 10000);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const list = q.data;
  const sorted = useMemo(
    () => [...(list ?? [])].sort((a, b) => Number(b.selected) - Number(a.selected) || a.created_at.localeCompare(b.created_at)),
    [list],
  );
  const hasTakes = takes.length > 0;

  async function run<T>(key: string, fn: () => Promise<T>, ok?: string): Promise<T | undefined> {
    setBusy(key);
    try {
      const r = await fn();
      if (ok) onToast(ok);
      return r;
    } catch (e) {
      onToast(`Не се получи: ${(e as Error).message}`);
      void q.refresh();
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function create(kind: 'custom' | 'alt') {
    if (!list) return;
    const items = kind === 'custom' ? customItems(takes) : altItems(takes);
    if (items.length === 0) { onToast('Няма дублове, от които да се направи вариант.'); return; }
    if (kind === 'alt' && !altDiffers(takes)) { onToast('Няма втори дубли, които се различават от избраните.'); return; }
    const n = list.filter((v) => v.kind === kind).length;
    const base = kind === 'custom' ? 'От избора' : 'Други дублове';
    const row = await run(kind, () => api.createVariant({
      job_id: jobId, kind, name: n ? `${base} ${n + 1}` : base, caption_style: captionStyle, items, duration_s: itemsDuration(items),
    }), 'Вариантът е добавен и чака рендериране.');
    if (row) { q.setData([...list, row]); void startNow(); }
  }

  async function select(v: EditVariant) {
    if (!list) return;
    const before = list;
    q.setData(list.map((x) => ({ ...x, selected: x.id === v.id })));
    const done = await run(`sel:${v.id}`, async () => { await api.selectVariant(jobId, v.id); return true; }, `Избран: ${v.name}.`);
    if (!done) q.setData(before);
  }

  async function remove(v: EditVariant) {
    if (!list) return;
    const ok = await run(`del:${v.id}`, async () => { await api.deleteVariant(v.id); return true; }, 'Вариантът е изтрит.');
    setConfirmId(null);
    if (ok) q.setData(list.filter((x) => x.id !== v.id));
  }

  async function requeue(v: EditVariant) {
    if (!list) return;
    const row = await run(`re:${v.id}`, () => api.requeueVariant(v.id), 'Вариантът чака ново рендериране.');
    if (row) { q.setData(list.map((x) => (x.id === v.id ? row : x))); void startNow(); }
  }

  async function requestFinal(v: EditVariant) {
    if (!list) return;
    const row = await run(`final:${v.id}`, () => api.requestFinal(v.id), `Финалът на „${v.name}“ чака рендериране.`);
    if (row) { q.setData(list.map((x) => (x.id === v.id ? row : x))); void startNow(); }
  }

  const actionsOff = !!busy || !hasTakes || !list;

  return (
    <section className="panel mb-6" aria-labelledby="variants-title">
      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0 md:max-w-xl">
          <h2 id="variants-title" className="panel-title">Варианти</h2>
          <p className="mt-1 text-sm text-cream-dim">Готови монтажи с вградени надписи, за гледане без DaVinci. Прегледите са в ниско качество и се пазят 7 дни.</p>
        </div>
        {scripted && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" disabled={actionsOff} onClick={() => create('custom')}>
              <Icon name="plus" className="h-4 w-4" /> Направи вариант от избора
            </button>
            <button type="button" className="btn btn-ghost" disabled={actionsOff} onClick={() => create('alt')}>
              <Icon name="film" className="h-4 w-4" /> Варианти с други дублове
            </button>
          </div>
        )}
      </div>

      {!scripted && <EmptyNote>Вариантите се правят само когато има сценарий.</EmptyNote>}
      {scripted && q.loading && !list && <p className="text-sm text-cream-dim" role="status">Зареждане на вариантите…</p>}
      {scripted && q.error && (
        <p className="rounded-xl border border-brand-red/40 p-3 text-sm text-down" role="alert">
          {q.error} <button type="button" className="underline hover:text-brand-yellow" onClick={q.reload}>Опитай пак</button>
        </p>
      )}
      {scripted && list && list.length === 0 && (
        <EmptyNote>Вариантите се появяват до няколко минути след обработката.</EmptyNote>
      )}

      {scripted && sorted.length > 0 && (
        <>
          <ul
            aria-label="Варианти"
            className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-3 sm:gap-4 sm:overflow-visible sm:px-0 sm:pb-0"
          >
            {sorted.map((v) => (
              <VariantCard
                key={v.id} v={v} busy={busy} confirming={confirmId === v.id}
                onSelect={() => select(v)} onRequeue={() => requeue(v)} onFinal={() => requestFinal(v)}
                onAskDelete={() => setConfirmId(v.id)} onCancelDelete={() => setConfirmId(null)} onDelete={() => remove(v)}
              />
            ))}
          </ul>
          {q.polling && <p className="mt-3 text-xs text-cream-mute">Страницата се обновява сама на всеки 10 секунди, докато има варианти в изработка.</p>}
        </>
      )}
    </section>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed border-cream/15 px-4 py-6 text-center text-sm text-cream-dim">{children}</p>;
}

function VariantCard({
  v, busy, confirming, onSelect, onRequeue, onFinal, onAskDelete, onCancelDelete, onDelete,
}: {
  v: EditVariant; busy: string | null; confirming: boolean;
  onSelect: () => void; onRequeue: () => void; onFinal: () => void; onAskDelete: () => void; onCancelDelete: () => void; onDelete: () => void;
}) {
  const expired = isExpired(v);
  const color = STATUS_COLOR[v.status];
  const canPlay = v.status === 'ready' && !expired;
  const working = busy?.endsWith(v.id) ?? false;
  return (
    <li
      className={`flex w-[78%] max-w-[300px] shrink-0 flex-col snap-center rounded-2xl border bg-ink-800/60 p-3 sm:w-auto sm:max-w-none ${
        v.selected ? 'border-brand-yellow shadow-[0_0_0_2px_rgba(242,195,20,.35)]' : 'border-cream/10'
      }`}
      aria-label={`${v.name}${v.selected ? ', избран' : ''}`}
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words font-display text-lg font-bold leading-tight">{v.name}</h3>
          <p className="mt-0.5 text-xs text-cream-dim tabular">{durationLabel(v.duration_s)}</p>
        </div>
        {v.selected && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-yellow px-2.5 py-0.5 text-xs font-bold text-ink">
            <Icon name="check" className="h-3.5 w-3.5" /> Избран
          </span>
        )}
      </div>
      <div className="mb-2 flex flex-wrap gap-1.5">
        <span className="chip">{KIND_LABEL[v.kind]}</span>
        <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold" style={{ borderColor: `${color}66`, color, background: `${color}14` }}>
          <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${v.status === 'rendering' ? 'animate-pulse' : ''}`} style={{ background: color }} />
          {expired ? 'Изтекъл' : STATUS_LABEL[v.status]}
        </span>
      </div>

      <div className="relative mx-auto aspect-[9/16] w-full overflow-hidden rounded-xl bg-black">
        {canPlay ? (
          <Player v={v} />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-cream-dim">
            {isBusy(v) && (
              <>
                <Icon name="film" className="h-8 w-8 text-cream-mute" />
                <p>{v.status === 'queued' ? 'Чака реда си за рендериране' : 'Рендерира се'}</p>
                <div className="w-full">
                  <ProgressBar value={v.progress} label={`Напредък: ${v.name}`} />
                  <p className="tabular mt-1 text-xs font-semibold text-cream">{fmtInt(v.progress)}%</p>
                </div>
              </>
            )}
            {expired && (
              <>
                <Icon name="clock" className="h-8 w-8 text-cream-mute" />
                <p>Прегледът е изтекъл</p>
              </>
            )}
            {v.status === 'error' && (
              <>
                <Icon name="warn" className="h-8 w-8 text-down" />
                <p className="text-down">Рендерирането не успя</p>
              </>
            )}
          </div>
        )}
      </div>

      {v.message && v.status !== 'ready' && <p className="mt-2 break-words text-xs text-cream-dim" role={v.status === 'error' ? 'alert' : undefined}>{v.message}</p>}
      {canPlay && v.preview_expires_at && <p className="mt-2 text-xs text-cream-mute">Прегледът е наличен до {fmtShortDate(v.preview_expires_at)}.</p>}

      <TimelineLine t={v.timeline} />
      <FinalBox v={v} busy={busy} onFinal={onFinal} />

      {confirming ? (
        <div className="mt-3 rounded-xl border border-cream/15 bg-ink-700 p-2.5" role="alertdialog" aria-label={`Потвърждение: изтриване на ${v.name}`}>
          <p className="mb-2 text-sm">Да изтрия ли „{v.name}“?</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-ghost !min-h-[40px] flex-1" onClick={onCancelDelete} disabled={working}>Отказ</button>
            <button type="button" className="btn !min-h-[40px] flex-1 !bg-brand-red text-white hover:brightness-110" onClick={onDelete} disabled={working}>Да, изтрий</button>
          </div>
        </div>
      ) : (
        <div className="mt-auto flex flex-wrap gap-2 pt-3">
          {!v.selected && (
            <button
              type="button" className="btn btn-primary !min-h-[40px] flex-1" onClick={onSelect}
              disabled={!!busy || v.status !== 'ready'} aria-label={`Избери: ${v.name}`}
              title={v.status !== 'ready' ? 'Може да се избере, когато е готов' : undefined}
            >
              Избери
            </button>
          )}
          {(expired || v.status === 'error') && (
            <button type="button" className="btn btn-ghost !min-h-[40px] flex-1" onClick={onRequeue} disabled={!!busy} aria-label={`Рендерирай пак: ${v.name}`}>
              <Icon name="sync" className="h-4 w-4" /> Рендерирай пак
            </button>
          )}
          <button
            type="button" className="btn btn-ghost !min-h-[40px] hover:!border-down hover:!text-down" onClick={onAskDelete}
            disabled={!!busy} aria-label={`Изтрий: ${v.name}`}
          >
            <Icon name="trash" className="h-4 w-4" /> Изтрий
          </button>
        </div>
      )}
    </li>
  );
}

/** Signed URLs last one hour: fetched on mount and renewed before they run out. */
function Player({ v }: { v: EditVariant }) {
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);
  const path = v.preview_path!;

  useEffect(() => {
    let dead = false;
    const load = () => {
      api.getPreviewUrl(path)
        .then((u) => { if (!dead) { setUrl(u); setProblem(null); } })
        .catch((e: Error) => { if (!dead) setProblem(e.message); });
    };
    load();
    const t = setInterval(() => {
      // Renew quietly, but not in the middle of watching.
      if (!ref.current || ref.current.paused) load();
    }, 50 * 60 * 1000);
    return () => { dead = true; clearInterval(t); };
  }, [path]);

  if (problem) {
    return <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-down" role="alert">{problem}</div>;
  }
  if (!url) return <div className="absolute inset-0 flex items-center justify-center text-sm text-cream-mute" role="status">Зареждане…</div>;
  return (
    <video
      ref={ref} src={`${url}#t=0.1`} controls playsInline preload="metadata"
      className="absolute inset-0 h-full w-full object-contain"
      aria-label={`Преглед: ${v.name}`}
      data-playing={playing ? 'true' : 'false'}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
    />
  );
}

function TimelineLine({ t }: { t: TimelineV1 | null }) {
  const sum = timelineSummary(t);
  if (!sum) return null;
  return (
    <p className="mt-2 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-cream-dim" data-testid="timeline-summary" aria-label="Монтажен план">
      <span>{plural(sum.cuts, 'срез', 'среза')}</span><span aria-hidden="true">·</span>
      <span>{plural(sum.transitions, 'преход', 'прехода')}</span><span aria-hidden="true">·</span>
      <span>{plural(sum.punches, 'приближаване', 'приближавания')}</span><span aria-hidden="true">·</span>
      <span>{plural(sum.sfx, 'ефект', 'ефекта')}</span>
    </p>
  );
}

/** 1080p final: request, progress, and the Drive link when it is ready. */
function FinalBox({ v, busy, onFinal }: { v: EditVariant; busy: string | null; onFinal: () => void }) {
  const fs = v.final_status;
  const working = busy === `final:${v.id}`;
  const canAsk = v.status === 'ready' && !isFinalBusy(v);
  const size = v.final_size_bytes != null ? `${fmtDec(v.final_size_bytes / 1048576)} МБ` : null;
  return (
    <div className="mt-3 rounded-xl border border-cream/10 bg-ink-700/60 p-2.5" data-testid="final-box">
      <p className="eyebrow mb-1.5">Финал 1080p</p>
      {isFinalBusy(v) && (
        <div role="status" aria-live="polite">
          <div className="mb-1 flex items-center justify-between gap-2 text-xs text-cream-dim">
            <span className="min-w-0 truncate">{fs === 'queued' ? 'Финалът чака реда си' : v.final_message || 'Финалът се рендерира'}</span>
            <span className="tabular shrink-0 font-semibold text-cream">{fmtInt(v.final_progress)}%</span>
          </div>
          <ProgressBar value={v.final_progress} label={`Напредък на финала: ${v.name}`} />
        </div>
      )}
      {fs === 'ready' && (
        <div className="flex flex-wrap items-center gap-2">
          {isDriveUrl(v.final_drive_url) ? (
            <a href={v.final_drive_url!} target="_blank" rel="noreferrer noopener" className="btn btn-primary !min-h-[40px] flex-1" data-testid="final-drive-link">
              <Icon name="external" className="h-4 w-4" /> Отвори в Drive
            </a>
          ) : <span className="text-sm text-cream-dim">Готов, но без линк към Drive.</span>}
          {size && <span className="tabular text-xs text-cream-dim" data-testid="final-size">{size}</span>}
        </div>
      )}
      {fs === 'error' && <p className="break-words text-xs text-down" role="alert">{v.final_message || 'Финалният рендер не успя.'}</p>}
      {v.final_message && fs === 'ready' && <p className="mt-1 break-words text-xs text-cream-dim">{v.final_message}</p>}
      {canAsk && (
        <button
          type="button" className={`btn !min-h-[40px] w-full ${!fs ? 'btn-primary' : 'btn-ghost mt-2'}`} disabled={!!busy || working} onClick={onFinal}
          aria-label={`${fs === 'ready' ? 'Нов финал' : fs === 'error' ? 'Опитай пак финала' : 'Финал (1080p)'}: ${v.name}`} data-testid="final-request"
        >
          <Icon name={fs ? 'sync' : 'film'} className="h-4 w-4" /> {fs === 'ready' ? 'Нов финал' : fs === 'error' ? 'Опитай пак' : 'Финал (1080p)'}
        </button>
      )}
      {v.status !== 'ready' && !fs && <p className="text-xs text-cream-mute">Финалът може да се поиска, когато прегледът е готов.</p>}
    </div>
  );
}
