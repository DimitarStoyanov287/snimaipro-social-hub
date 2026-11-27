import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../data';
import { todayYmd } from '../lib/dates';
import { DASH, fmtDateTime, fmtDec, fmtInt, fmtShortDate } from '../lib/format';
import { PLAN_FORMAT_LABELS } from '../lib/planner';
import type { Attribution } from '../lib/followers';
import type { PlannedPost, PostResult } from '../types/db';
import Icon from './Icon';
import { FormatGlyph, StatusDot } from './planner/PlanCard';
import Stepper from './Stepper';

interface FormValues { entry_date: string; rentals: number; inquiries: number; signups: number; note: string }
const blank = (): FormValues => ({ entry_date: todayYmd(), rentals: 0, inquiries: 0, signups: 0, note: '' });

function EntryForm({ initial, submitLabel, onSubmit, onCancel }: {
  initial: FormValues; submitLabel: string; onSubmit: (v: FormValues) => Promise<void>; onCancel?: () => void;
}) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const empty = v.rentals + v.inquiries + v.signups === 0 && !v.note.trim();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (empty) { setErr('Въведи поне една стойност или бележка.'); return; }
    setBusy(true); setErr(null);
    try { await onSubmit(v); setV(blank()); } catch (x) { setErr((x as Error).message); }
    setBusy(false);
  }
  return (
    <form onSubmit={submit} className="space-y-3" aria-label={submitLabel}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <label className="col-span-2 block sm:col-span-1">
          <span className="eyebrow mb-1 block">Дата</span>
          <input type="date" className="field" value={v.entry_date} max={todayYmd()} onChange={(e) => setV({ ...v, entry_date: e.target.value || todayYmd() })} />
        </label>
        <Stepper label="Наеми" value={v.rentals} onChange={(n) => setV({ ...v, rentals: n })} />
        <Stepper label="Запитвания" value={v.inquiries} onChange={(n) => setV({ ...v, inquiries: n })} />
        <Stepper label="Регистрации" value={v.signups} onChange={(n) => setV({ ...v, signups: n })} />
      </div>
      <label className="block">
        <span className="eyebrow mb-1 block">Бележка</span>
        <input className="field" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} placeholder="Откъде дойдоха, кой ги доведе" maxLength={300} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Запазване...' : submitLabel}</button>
        {onCancel && <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>Отказ</button>}
        {err && <span className="text-sm text-down" role="alert">{err}</span>}
      </div>
    </form>
  );
}

export default function ResultsPanel({ postId, attribution, follows, plan }: {
  postId: string; attribution?: Attribution; follows: number | null; plan: PlannedPost | null;
}) {
  const [rows, setRows] = useState<PostResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);

  const load = useCallback(() => {
    api.getPostResults(postId).then((r) => { setRows(r); setError(null); }, (e: Error) => setError(e.message));
  }, [postId]);
  useEffect(() => { setRows(null); load(); }, [load]);

  const totals = useMemo(() => {
    const t = { rentals: 0, inquiries: 0, signups: 0 };
    for (const r of rows ?? []) { t.rentals += r.rentals; t.inquiries += r.inquiries; t.signups += r.signups; }
    return t;
  }, [rows]);

  const sortRows = (xs: PostResult[]) => [...xs].sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.id - a.id);

  return (
    <section aria-labelledby="results-title">
      <h2 id="results-title" className="panel-title mt-10">Резултати</h2>
      <p className="text-sm text-cream-dim">Ръчно отчетени наеми, запитвания и регистрации, дошли от тази публикация.</p>

      <dl className="mt-3 grid grid-cols-3 gap-3" aria-label="Общо резултати">
        {([['Наеми', totals.rentals], ['Запитвания', totals.inquiries], ['Регистрации', totals.signups]] as const).map(([l, n]) => (
          <div key={l} className="rounded-2xl bg-cream p-3 text-ink sm:p-4">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ink/70">{l}</dt>
            <dd className="tabular mt-1 font-display text-3xl font-bold leading-none sm:text-4xl" data-testid={`total-${l}`}>{rows ? fmtInt(n) : DASH}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <div className="panel !p-3 sm:!p-4">
          <p className="eyebrow">Последователи от публикацията</p>
          <p className="tabular mt-1 font-display text-2xl font-bold">
            {attribution?.attributed == null ? DASH : `+${fmtDec(attribution.attributed)}`}
            <span className="ml-2 font-sans text-xs font-normal text-cream-dim">приписани</span>
          </p>
          <p className="mt-1 text-xs text-cream-dim">
            Ръстът в деня на публикуване и следващия, разделен между публикациите в прозореца.
            {follows != null && <> От Instagram: <strong className="tabular text-cream">{fmtInt(follows)}</strong>.</>}
            {attribution?.partial && attribution.attributed != null && ' Данните за следващия ден още не са пристигнали.'}
          </p>
        </div>
        <div className="panel !p-3 sm:!p-4">
          <p className="eyebrow">План</p>
          {plan ? (
            <div className="mt-1.5">
              <p className="flex items-center gap-2 font-medium"><FormatGlyph format={plan.format} /> {plan.title}</p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-cream-dim">
                <span>{PLAN_FORMAT_LABELS[plan.format]}</span>
                <StatusDot status={plan.status} label />
                {plan.planned_for && <span className="tabular">Планирано за {fmtDateTime(plan.planned_for)}</span>}
              </p>
              <Link to={`/planner?plan=${plan.id}`} className="mt-2 inline-flex items-center gap-1 text-sm text-brand-yellow hover:underline">
                Отвори в планера <Icon name="chevR" className="h-4 w-4" />
              </Link>
            </div>
          ) : (
            <p className="mt-1.5 text-sm text-cream-dim">Няма свързан план. В <Link to="/planner" className="text-brand-yellow hover:underline">планера</Link> може да свържеш план с тази публикация.</p>
          )}
        </div>
      </div>

      <h3 className="mt-6 font-display text-lg font-bold">Записи</h3>
      {error && <p className="mt-2 text-sm text-down" role="alert">{error}</p>}
      {rows && rows.length === 0 && <p className="mt-2 rounded-xl border border-dashed border-cream/20 p-4 text-sm text-cream-dim">Още няма отчетени резултати. Добави първия запис отдолу.</p>}
      {rows && rows.length > 0 && (
        <ul className="mt-2 divide-y divide-cream/10 rounded-2xl border border-cream/10 bg-ink-700/60" data-testid="result-entries">
          {rows.map((r) => (
            <li key={r.id} className="p-3 sm:p-4">
              {editing === r.id ? (
                <EntryForm
                  initial={{ entry_date: r.entry_date, rentals: r.rentals, inquiries: r.inquiries, signups: r.signups, note: r.note ?? '' }}
                  submitLabel="Запази промените"
                  onCancel={() => setEditing(null)}
                  onSubmit={async (v) => {
                    const row = await api.updatePostResult(r.id, { ...v, note: v.note.trim() || null });
                    setRows((cur) => sortRows((cur ?? []).map((x) => (x.id === r.id ? row : x))));
                    setEditing(null);
                  }}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <span className="tabular w-24 shrink-0 text-sm text-cream-dim">{fmtShortDate(r.entry_date)}</span>
                  <dl className="tabular flex gap-4 text-sm">
                    <div><dt className="sr-only">Наеми</dt><dd><strong>{r.rentals}</strong> <span className="text-cream-dim">наема</span></dd></div>
                    <div><dt className="sr-only">Запитвания</dt><dd><strong>{r.inquiries}</strong> <span className="text-cream-dim">запитв.</span></dd></div>
                    <div><dt className="sr-only">Регистрации</dt><dd><strong>{r.signups}</strong> <span className="text-cream-dim">регистр.</span></dd></div>
                  </dl>
                  <div className="ml-auto flex items-center gap-1">
                    {deleting === r.id ? (
                      <span className="flex items-center gap-2 text-sm" role="alertdialog" aria-label="Потвърждение за изтриване">
                        Изтриване?
                        <button className="btn !min-h-[34px] !bg-brand-red !px-3 text-white" onClick={async () => {
                          try { await api.deletePostResult(r.id); setRows((cur) => (cur ?? []).filter((x) => x.id !== r.id)); setDeleting(null); }
                          catch (e) { setError((e as Error).message); setDeleting(null); }
                        }}>Да</button>
                        <button className="btn btn-ghost !min-h-[34px] !px-3" onClick={() => setDeleting(null)}>Не</button>
                      </span>
                    ) : (
                      <>
                        <button className="grid h-9 w-9 place-items-center rounded-full text-cream-dim hover:bg-cream/10 hover:text-brand-yellow" onClick={() => { setEditing(r.id); setDeleting(null); }} aria-label={`Редактирай записа от ${fmtShortDate(r.entry_date)}`}><Icon name="edit" className="h-4 w-4" /></button>
                        <button className="grid h-9 w-9 place-items-center rounded-full text-cream-dim hover:bg-cream/10 hover:text-down" onClick={() => setDeleting(r.id)} aria-label={`Изтрий записа от ${fmtShortDate(r.entry_date)}`}><Icon name="trash" className="h-4 w-4" /></button>
                      </>
                    )}
                  </div>
                  {r.note && <p className="basis-full text-sm text-cream-dim">{r.note}</p>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="panel mt-3">
        <h3 className="mb-3 font-display text-lg font-bold">Нов запис</h3>
        <EntryForm
          initial={blank()} submitLabel="Добави запис"
          onSubmit={async (v) => {
            const row = await api.addPostResult({ post_id: postId, ...v, note: v.note.trim() || null });
            setRows((cur) => sortRows([row, ...(cur ?? [])]));
          }}
        />
      </div>
    </section>
  );
}
