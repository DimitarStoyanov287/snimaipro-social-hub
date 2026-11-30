import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { StatusChip } from '../montage/parts';
import { JOB_STATUS_LABELS } from '../../lib/montageUi';
import { addDays, sofiaHm, sofiaToIso, sofiaYmd } from '../../lib/dates';
import { fmtDateTime, fmtInt } from '../../lib/format';
import { HOOKS, hookLabel, TOPICS, topicLabel } from '../../lib/labels';
import {
  DEFAULT_TIME, IG_CAPTION_LIMIT, PLAN_FORMAT_LABELS, PLAN_FORMATS, PLAN_STATUSES, planFormatOfPost, STATUS_LABELS,
} from '../../lib/planner';
import type { EditJob, PlanFormat, PlannedPost, PlannedPostInput, PlanStatus, PostOverview } from '../../types/db';
import Icon from '../Icon';
import ScriptEditor from '../montage/ScriptEditor';
import Thumb from '../Thumb';
import { FormatGlyph } from './PlanCard';

export interface EditorProps {
  plan: PlannedPost | null;
  defaults?: Partial<PlannedPostInput>;
  posts: PostOverview[];
  plans: PlannedPost[];
  /** Latest montage job of this plan, if any (v3). */
  montageJob?: EditJob | null;
  owners: string[];
  defaultOwner: string | null;
  onSave: (input: PlannedPostInput, id: string | null) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export default function PlanEditor({ plan, defaults, posts, plans, montageJob, owners, defaultOwner, onSave, onDelete, onClose }: EditorProps) {
  const init = plan ?? { title: '', format: 'REELS' as PlanFormat, status: 'idea' as PlanStatus, ...defaults };
  const [title, setTitle] = useState(init.title ?? '');
  const [format, setFormat] = useState<PlanFormat>((init.format as PlanFormat) ?? 'REELS');
  const [status, setStatus] = useState<PlanStatus>((init.status as PlanStatus) ?? 'idea');
  const [date, setDate] = useState(init.planned_for ? sofiaYmd(init.planned_for) : '');
  const [time, setTime] = useState(init.planned_for ? sofiaHm(init.planned_for) : DEFAULT_TIME);
  const [topic, setTopic] = useState(init.topic ?? '');
  const [hookType, setHookType] = useState(init.hook_type ?? '');
  const [hook, setHook] = useState(init.hook ?? '');
  const [caption, setCaption] = useState(init.caption ?? '');
  const [script, setScript] = useState(init.script ?? '');
  const [notes, setNotes] = useState(init.notes ?? '');
  const [owner, setOwner] = useState(plan ? plan.owner ?? '' : init.owner ?? defaultOwner ?? '');
  const [linkedId, setLinkedId] = useState<string | null>(init.linked_post_id ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const navigate = useNavigate();
  const root = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  // Focus management: focus title on open, restore on close, Escape closes, Tab stays inside.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    titleRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prevOverflow; prev?.focus?.(); };
  }, []);
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab' || !root.current) return;
    const els = [...root.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
    if (!els.length) return;
    const first = els[0], last = els[els.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  const linkedPost = useMemo(() => posts.find((p) => p.id === linkedId) ?? null, [posts, linkedId]);

  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!title.trim()) { setError('Добави заглавие.'); titleRef.current?.focus(); return; }
    setBusy(true); setError(null);
    try {
      await onSave({
        title: title.trim(), format, status,
        planned_for: date ? sofiaToIso(date, time || DEFAULT_TIME) : null,
        topic: topic || null, hook_type: hookType || null, hook: hook.trim() || null,
        caption: caption.trim() ? caption : null, script: script.trim() ? script : null, notes: notes.trim() || null,
        owner: owner.trim() || null, linked_post_id: linkedId,
      }, plan?.id ?? null);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  async function del() {
    if (!plan) return;
    setBusy(true); setError(null);
    try { await onDelete(plan.id); } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  function link(p: PostOverview) {
    setLinkedId(p.id);
    setFormat(planFormatOfPost(p));
    setStatus('published');
    if (!date) { setDate(sofiaYmd(p.posted_at)); setTime(sofiaHm(p.posted_at)); }
  }

  const capLen = [...caption].length;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onKeyDown={onKeyDown}>
      <button type="button" className="absolute inset-0 bg-black/60" aria-label="Затвори" tabIndex={-1} onClick={onClose} />
      <div
        ref={root} role="dialog" aria-modal="true" aria-labelledby="plan-editor-title"
        className="relative flex h-full w-full flex-col bg-ink-800 shadow-2xl sm:max-w-[600px] sm:border-l sm:border-cream/10 animate-rise"
      >
        <header className="flex items-center justify-between gap-3 border-b border-cream/10 px-4 py-3 sm:px-6">
          <h2 id="plan-editor-title" className="font-display text-xl font-bold sm:text-2xl">{plan ? 'Редакция на план' : 'Нов план'}</h2>
          <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full text-cream-dim hover:bg-cream/10 hover:text-cream" aria-label="Затвори">
            <Icon name="close" />
          </button>
        </header>

        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6">
            <label className="block">
              <span className="eyebrow mb-1 block">Заглавие</span>
              <input ref={titleRef} className="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Например: 5 неща при получаване на наета камера" maxLength={200} />
            </label>

            <fieldset>
              <legend className="eyebrow mb-1">Формат</legend>
              <div className="grid grid-cols-4 gap-2">
                {PLAN_FORMATS.map((f) => (
                  <button
                    key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)}
                    className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl border px-1 text-xs font-medium transition ${
                      format === f ? 'border-brand-yellow bg-brand-yellow/10 text-cream' : 'border-cream/15 text-cream-dim hover:text-cream'}`}
                  >
                    <FormatGlyph format={f} className="h-4 w-4" />
                    {PLAN_FORMAT_LABELS[f]}
                  </button>
                ))}
              </div>
            </fieldset>

            <div className="grid grid-cols-2 gap-3">
              <label className="col-span-2 block sm:col-span-1">
                <span className="eyebrow mb-1 block">Статус</span>
                <select className="field" value={status} onChange={(e) => setStatus(e.target.value as PlanStatus)}>
                  {PLAN_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="eyebrow mb-1 block">Дата (София)</span>
                <input type="date" className="field" value={date} onChange={(e) => setDate(e.target.value)} />
              </label>
              <label className="block">
                <span className="eyebrow mb-1 block">Час</span>
                <input type="time" className="field" value={time} onChange={(e) => setTime(e.target.value)} disabled={!date} />
              </label>
              <div className="col-span-2 flex flex-wrap items-center gap-2 text-xs text-cream-dim">
                {!date ? <span>Без дата: планът е в банката с идеи.</span> : (
                  <button type="button" className="underline hover:text-brand-yellow" onClick={() => setDate('')}>Премахни датата (към идеите)</button>
                )}
                <span aria-hidden="true">·</span>
                <button type="button" className="underline hover:text-brand-yellow" onClick={() => setDate(sofiaYmd(Date.now()))}>Днес</button>
                <button type="button" className="underline hover:text-brand-yellow" onClick={() => setDate(addDays(sofiaYmd(Date.now()), 1))}>Утре</button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="eyebrow mb-1 block">Тема</span>
                <select className="field" value={topic} onChange={(e) => setTopic(e.target.value)}>
                  <option value="">Без тема</option>
                  {TOPICS.map((t) => <option key={t} value={t}>{topicLabel(t)}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="eyebrow mb-1 block">Вид hook</span>
                <select className="field" value={hookType} onChange={(e) => setHookType(e.target.value)}>
                  <option value="">Без hook</option>
                  {HOOKS.map((h) => <option key={h} value={h}>{hookLabel(h)}</option>)}
                </select>
              </label>
            </div>

            <label className="block">
              <span className="eyebrow mb-1 block">Hook (първото изречение)</span>
              <input className="field" value={hook} onChange={(e) => setHook(e.target.value)} placeholder="Какво виждат и чуват в първите 3 секунди" />
            </label>

            <label className="block">
              <span className="eyebrow mb-1 flex items-center justify-between">
                <span>Текст на публикацията</span>
                <span className={`tabular normal-case tracking-normal ${capLen > IG_CAPTION_LIMIT ? 'font-semibold text-down' : capLen > IG_CAPTION_LIMIT * 0.9 ? 'text-brand-orange' : ''}`}>
                  {fmtInt(capLen)} / {fmtInt(IG_CAPTION_LIMIT)}
                </span>
              </span>
              <textarea className="field min-h-[120px] resize-y" value={caption} onChange={(e) => setCaption(e.target.value)} aria-describedby="cap-hint" />
              <span id="cap-hint" className="mt-1 block text-xs text-cream-mute">
                {capLen > IG_CAPTION_LIMIT ? `Над лимита на Instagram с ${fmtInt(capLen - IG_CAPTION_LIMIT)} знака.` : 'Лимитът на Instagram е 2 200 знака.'}
              </span>
            </label>

            <ScriptEditor
              label="Сценарий (Reels, слайдове на карусел или кадри на Story)" value={script} onChange={setScript} layout="stack" minHeight={220}
              placeholder={'# Сцена 1: Hook\nМИТКО: Колко струва камера за един ден?\n[преход: whip]'}
              hint="Пиши свободно или със сценарен синтаксис: тагове за звук, преходи и паузи се виждат тук и се използват в Монтаж."
            />

            <label className="block">
              <span className="eyebrow mb-1 block">Бележки</span>
              <textarea className="field min-h-[72px] resize-y" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Референции, договорки, какво да не забравим" />
            </label>

            <label className="block">
              <span className="eyebrow mb-1 block">Отговорник (имейл)</span>
              <input className="field" type="email" list="plan-owners" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="име@snimai.pro" />
              <datalist id="plan-owners">{owners.map((o) => <option key={o} value={o} />)}</datalist>
            </label>

            {plan && (
              <section aria-labelledby="montage-title" className="rounded-xl border border-cream/15 bg-ink-700 p-3">
                <h3 id="montage-title" className="eyebrow mb-2">Монтаж</h3>
                {montageJob ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusChip status={montageJob.status} />
                    <span className="min-w-0 flex-1 truncate text-sm" title={montageJob.title}>{montageJob.title}</span>
                    <Link to={`/montage/${montageJob.id}`} className="btn btn-ghost !min-h-[36px] !px-3" aria-label={`Отвори монтаж: ${JOB_STATUS_LABELS[montageJob.status]}`}>Отвори</Link>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 text-sm text-cream-dim">Още няма обработка на клипове за този план. Сценарият се взема от запазения план.</p>
                    <button type="button" className="btn btn-ghost !min-h-[36px] !px-3" onClick={() => navigate(`/montage?new=1&plan=${plan.id}`)}>Създай монтаж</button>
                  </div>
                )}
              </section>
            )}

            <section aria-labelledby="link-title">
              <h3 id="link-title" className="eyebrow mb-2">Свързана публикация</h3>
              {linkedPost ? (
                <div className="flex items-center gap-3 rounded-xl border border-cream/15 bg-ink-700 p-2.5">
                  <Thumb post={linkedPost} badge={false} className="h-14 w-14 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm font-medium">{linkedPost.caption.split('\n')[0] || 'Без текст'}</p>
                    <p className="text-xs text-cream-dim">{fmtDateTime(linkedPost.posted_at)}</p>
                  </div>
                  <button type="button" className="btn btn-ghost !min-h-[36px] !px-3" onClick={() => setLinkedId(null)}>Отвържи</button>
                </div>
              ) : linkedId ? (
                <div className="flex items-center justify-between rounded-xl border border-cream/15 bg-ink-700 p-3 text-sm">
                  <span>Свързана с публикация {linkedId}</span>
                  <button type="button" className="btn btn-ghost !min-h-[36px] !px-3" onClick={() => setLinkedId(null)}>Отвържи</button>
                </div>
              ) : (
                <PostPicker posts={posts} plans={plans} selfId={plan?.id ?? null} date={date} format={format} onPick={link} />
              )}
              {linkedPost && <p className="mt-1.5 text-xs text-cream-mute">При свързване статусът става „Публикуван“. Може да го смените.</p>}
            </section>
          </div>

          <footer className="border-t border-cream/10 bg-ink-800 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
            {error && <p className="mb-2 text-sm text-down" role="alert">{error}</p>}
            {confirmDel ? (
              <div className="flex flex-wrap items-center gap-2" role="alertdialog" aria-label="Потвърждение за изтриване">
                <span className="mr-auto text-sm">Да изтрия ли този план?</span>
                <button type="button" className="btn btn-ghost" onClick={() => setConfirmDel(false)} disabled={busy}>Отказ</button>
                <button type="button" className="btn !bg-brand-red text-white hover:brightness-110" onClick={del} disabled={busy}>Да, изтрий</button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {plan && (
                  <button type="button" className="btn btn-ghost mr-auto hover:!border-down hover:!text-down" onClick={() => setConfirmDel(true)} disabled={busy}>
                    <Icon name="trash" className="h-4 w-4" /> Изтрий
                  </button>
                )}
                <button type="button" className={`btn btn-ghost ${plan ? '' : 'ml-auto'}`} onClick={onClose} disabled={busy}>Отказ</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Запазване...' : plan ? 'Запази' : 'Създай'}</button>
              </div>
            )}
          </footer>
        </form>
      </div>
    </div>
  );
}

function PostPicker({ posts, plans, selfId, date, format, onPick }: {
  posts: PostOverview[]; plans: PlannedPost[]; selfId: string | null; date: string; format: PlanFormat; onPick: (p: PostOverview) => void;
}) {
  const [q, setQ] = useState('');
  const results = useMemo(() => {
    const taken = new Set(plans.filter((p) => p.linked_post_id && p.id !== selfId).map((p) => p.linked_post_id));
    const s = q.trim().toLowerCase();
    let list = posts.filter((p) => !taken.has(p.id));
    if (s) list = list.filter((p) => p.caption.toLowerCase().includes(s) || p.posted_at.startsWith(s));
    else {
      const ref = date ? new Date(sofiaToIso(date, '12:00')).getTime() : Date.now();
      list = [...list].sort((a, b) => {
        const da = Math.abs(new Date(a.posted_at).getTime() - ref) + (planFormatOfPost(a) === format ? 0 : 5 * 86400000);
        const db = Math.abs(new Date(b.posted_at).getTime() - ref) + (planFormatOfPost(b) === format ? 0 : 5 * 86400000);
        return da - db;
      });
    }
    return list.slice(0, 6);
  }, [posts, plans, selfId, q, date, format]);

  return (
    <div className="rounded-xl border border-cream/15 bg-ink-700 p-2.5">
      <label className="relative block">
        <span className="sr-only">Търси публикация</span>
        <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-cream-dim" />
        <input className="field pl-9" type="search" placeholder="Търси публикация по текст" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <p className="mb-1 mt-2 text-xs text-cream-mute">{q ? 'Резултати' : 'Най-близки по дата и формат'}</p>
      {results.length === 0 ? <p className="py-3 text-center text-sm text-cream-dim">Няма свободни публикации.</p> : (
        <ul className="space-y-1">
          {results.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onPick(p)} className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-cream/10">
                <Thumb post={p} badge={false} className="h-10 w-10 shrink-0 rounded-md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{p.caption.split('\n')[0] || 'Без текст'}</span>
                  <span className="tabular text-xs text-cream-dim">{fmtDateTime(p.posted_at)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
