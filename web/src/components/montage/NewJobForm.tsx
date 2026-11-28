import { useMemo, useRef, useState } from 'react';
import { api } from '../../data';
import { parseDriveFolder, splitScript, stripTimePrefixes, TIMELINE_FPS_OPTIONS, wordCount } from '../../lib/montage';
import { fmtDate, fmtInt } from '../../lib/format';
import { FPS_LABEL, SA_EMAIL, SA_PLACEHOLDER } from '../../lib/montageUi';
import { PLAN_FORMAT_LABELS } from '../../lib/planner';
import type { CaptionStyleId, EditJob, PlannedPost } from '../../types/db';
import Icon from '../Icon';
import CaptionStylePicker from './CaptionStylePicker';

interface Props {
  plans: PlannedPost[];
  initialPlanId?: string | null;
  onCreated: (job: EditJob) => void;
  onCancel: () => void;
}

export default function NewJobForm({ plans, initialPlanId, onCreated, onCancel }: Props) {
  const initPlan = plans.find((p) => p.id === initialPlanId) ?? null;
  const initScript = initPlan?.script ? stripTimePrefixes(initPlan.script) : '';
  const [planId, setPlanId] = useState(initPlan?.id ?? '');
  const [title, setTitle] = useState(initPlan?.title ?? '');
  const [folder, setFolder] = useState('');
  const [script, setScript] = useState(initScript);
  const [fps, setFps] = useState('');
  const [captionStyle, setCaptionStyle] = useState<CaptionStyleId>('A');
  const [touchedFolder, setTouchedFolder] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // What the plan filled in, so a later plan change only replaces text the user did not write.
  const auto = useRef({ title: initPlan?.title ?? '', script: initScript });
  const titleRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const parsed = useMemo(() => parseDriveFolder(folder), [folder]);
  const lines = useMemo(() => splitScript(script), [script]);
  const sortedPlans = useMemo(
    () => plans.filter((p) => p.status !== 'cancelled').sort((a, b) => (b.planned_for ?? '').localeCompare(a.planned_for ?? '')),
    [plans],
  );

  function pickPlan(id: string) {
    setPlanId(id);
    const p = plans.find((x) => x.id === id);
    if (!p) return;
    if (!title.trim() || title === auto.current.title) { setTitle(p.title); auto.current.title = p.title; }
    const next = p.script ? stripTimePrefixes(p.script) : '';
    if (!script.trim() || script === auto.current.script) { setScript(next); auto.current.script = next; }
  }

  async function copyEmail() {
    try { await navigator.clipboard.writeText(SA_EMAIL); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouchedFolder(true);
    if (!title.trim()) { setError('Добави заглавие.'); titleRef.current?.focus(); return; }
    if (!parsed.ok) { setError(parsed.error); folderRef.current?.focus(); return; }
    setBusy(true); setError(null);
    try {
      const job = await api.createEditJob({
        title: title.trim(),
        drive_folder_id: parsed.id,
        plan_id: planId || null,
        script: script.trim() ? script : null,
        timeline_fps: fps ? Number(fps) : null,
        caption_style: captionStyle,
      });
      onCreated(job);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const folderError = touchedFolder && folder.trim() && !parsed.ok ? parsed.error : null;

  return (
    <form onSubmit={submit} className="panel mb-6 space-y-5 animate-rise" aria-labelledby="new-job-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="new-job-title" className="panel-title">Нова обработка</h2>
        <button type="button" onClick={onCancel} className="grid h-10 w-10 place-items-center rounded-full text-cream-dim hover:bg-cream/10 hover:text-cream" aria-label="Затвори формата">
          <Icon name="close" />
        </button>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          <label className="block">
            <span className="eyebrow mb-1 block">Заглавие</span>
            <input ref={titleRef} className="field" value={title} onChange={(e) => { setTitle(e.target.value); setError(null); }} maxLength={200} placeholder="Например: Наем на камера, Reel 14" />
          </label>

          <label className="block">
            <span className="eyebrow mb-1 block">Папка в Google Drive</span>
            <input
              ref={folderRef} className="field" value={folder} onChange={(e) => { setFolder(e.target.value); setError(null); }} onBlur={() => setTouchedFolder(true)}
              placeholder="https://drive.google.com/drive/folders/..." inputMode="url" autoComplete="off" spellCheck={false}
              aria-invalid={!!folderError} aria-describedby="folder-hint"
            />
            <span id="folder-hint" className="mt-1 block text-xs" aria-live="polite">
              {folderError ? <span className="text-down">{folderError}</span>
                : parsed.ok ? <span className="text-up"><Icon name="check" className="mr-1 inline h-3.5 w-3.5" />Папка разпозната <span className="tabular text-cream-mute">({parsed.id.slice(0, 6)}...{parsed.id.slice(-4)})</span></span>
                : <span className="text-cream-mute">Линк към папката или само нейното ID.</span>}
            </span>
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block min-w-0">
              <span className="eyebrow mb-1 block">План (по желание)</span>
              <select className="field" value={planId} onChange={(e) => pickPlan(e.target.value)}>
                <option value="">Без план</option>
                {sortedPlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({PLAN_FORMAT_LABELS[p.format]}{p.planned_for ? `, ${fmtDate(p.planned_for)}` : ''})
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0">
              <span className="eyebrow mb-1 block">Кадри в секунда на таймлайна</span>
              <select className="field" value={fps} onChange={(e) => setFps(e.target.value)}>
                <option value="">Авто (най-честата в клиповете)</option>
                {TIMELINE_FPS_OPTIONS.map((o) => <option key={o} value={o}>{FPS_LABEL(o)}</option>)}
              </select>
            </label>
          </div>

          <div>
            <span className="eyebrow mb-1 block">Стил на надписите</span>
            <CaptionStylePicker value={captionStyle} onChange={setCaptionStyle} />
          </div>
        </div>

        <aside className="rounded-xl border border-brand-yellow/30 bg-brand-yellow/[0.06] p-4 text-sm" aria-labelledby="help-title">
          <h3 id="help-title" className="eyebrow !text-brand-yellow">Как става</h3>
          <ol className="mt-2 space-y-2.5 text-cream-dim">
            <li className="flex gap-2.5"><span className="font-display text-lg font-bold leading-none text-brand-yellow">1</span><span>Качи суровите клипове в една папка в Google Drive.</span></li>
            <li className="flex gap-2.5">
              <span className="font-display text-lg font-bold leading-none text-brand-yellow">2</span>
              <span className="min-w-0">
                Сподели папката с права за четене с:
                <span className="mt-1.5 flex items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded-lg bg-ink-800 px-2 py-1.5 text-xs text-cream">{SA_EMAIL || SA_PLACEHOLDER}</code>
                  {SA_EMAIL && (
                    <button type="button" onClick={copyEmail} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-cream-dim hover:bg-cream/10 hover:text-cream" aria-label={copied ? 'Копирано' : 'Копирай имейла'}>
                      <Icon name={copied ? 'check' : 'copy'} className="h-4 w-4" />
                    </button>
                  )}
                </span>
              </span>
            </li>
            <li className="flex gap-2.5"><span className="font-display text-lg font-bold leading-none text-brand-yellow">3</span><span>Постави линка, добави сценария и натисни „Започни обработката“. Резултатът е готов до около 15 минути плюс времето за транскрипция.</span></li>
          </ol>
        </aside>
      </div>

      <div>
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block min-w-0">
            <span className="eyebrow mb-1 block">Сценарий (по желание)</span>
            <textarea
              className="field min-h-[200px] resize-y text-[14px] leading-relaxed" value={script} onChange={(e) => setScript(e.target.value)}
              placeholder={'Всеки ред или изречение е отделен дубъл.\nБез сценарий получаваш транскрипти и маркери.'} aria-describedby="script-hint"
            />
          </label>
          <section aria-labelledby="split-title" className="min-w-0 rounded-xl border border-cream/10 bg-ink-800/60 p-3">
            <h3 id="split-title" className="eyebrow mb-2">Така ще се търсят редовете</h3>
            {lines.length === 0 ? (
              <p className="text-sm text-cream-mute" id="script-hint">Без сценарий ще получиш транскрипти на всички клипове и маркери за DaVinci, но без избор на дубли.</p>
            ) : (
              <>
                <ol className="max-h-[260px] space-y-1.5 overflow-y-auto pr-1" aria-live="polite">
                  {lines.map((l, i) => (
                    <li key={i} className="flex gap-2.5 text-sm">
                      <span className="tabular mt-0.5 w-5 shrink-0 text-right font-display font-bold text-brand-yellow">{i + 1}</span>
                      <span className="min-w-0 flex-1 break-words">{l}</span>
                      <span className="tabular shrink-0 text-xs text-cream-mute">{fmtInt(wordCount(l))} д.</span>
                    </li>
                  ))}
                </ol>
                <p id="script-hint" className="mt-2 text-xs text-cream-mute">
                  {fmtInt(lines.length)} {lines.length === 1 ? 'ред' : 'реда'}. Нов ред, точка, въпросителна или удивителна започват нов дубъл. Над 25 думи се реже по запетая.
                </p>
              </>
            )}
          </section>
        </div>
      </div>

      {error && <p className="text-sm text-down" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>Отказ</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Създаване...' : 'Започни обработката'}</button>
      </div>
    </form>
  );
}
