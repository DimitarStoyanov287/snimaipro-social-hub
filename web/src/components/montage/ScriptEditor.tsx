import { useDeferredValue, useId, useMemo, useRef } from 'react';
import { api } from '../../data';
import { useAssetsVersion } from '../../data/assetsBus';
import { fmtInt } from '../../lib/format';
import { parseScriptDoc } from '../../lib/montage/scriptdoc';
import { useAsync } from '../../lib/useAsync';
import type { BrandAsset, ScriptBoundary, ScriptDoc, ScriptLine } from '../../types/db';
import Icon from '../Icon';
import { CHEAT_SHEET, SCRIPT_EXAMPLE } from './scriptExample';

interface Props {
  value: string;
  onChange: (v: string) => void;
  label: string;
  hint?: string;
  placeholder?: string;
  /** Textarea height in px. */
  minHeight?: number;
  /** side = editor and preview next to each other from md up; stack = always below. */
  layout?: 'side' | 'stack';
}

const TRANSITION_LABEL: Record<string, string> = { cut: 'рязко', fade: 'избледняване', whip: 'бърз ефект', punch: 'приближаване' };

export function safeParse(text: string): { doc: ScriptDoc | null; failed: boolean } {
  if (!text.trim()) return { doc: null, failed: false };
  try { return { doc: parseScriptDoc(text), failed: false }; } catch { return { doc: null, failed: true }; }
}

/** Names of sound effects the script mentions at its boundaries. */
export const sfxNamesOf = (doc: ScriptDoc | null): string[] => [...new Set((doc?.boundaries ?? []).flatMap((b) => b.sfx))];

export default function ScriptEditor({ value, onChange, label, hint, placeholder, minHeight = 240, layout = 'side' }: Props) {
  const uid = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const deferred = useDeferredValue(value);
  const { doc, failed } = useMemo(() => safeParse(deferred), [deferred]);
  const ver = useAssetsVersion();
  const assetsQ = useAsync(() => api.getBrandAssets().catch(() => [] as BrandAsset[]), [ver]);
  const sfxHave = useMemo(() => new Set((assetsQ.data ?? []).filter((a) => a.kind === 'sfx').map((a) => a.name.toLowerCase())), [assetsQ.data]);

  function insertExample() {
    const next = value.trim() ? `${value.replace(/\s+$/, '')}\n\n${SCRIPT_EXAMPLE}` : SCRIPT_EXAMPLE;
    onChange(next);
    requestAnimationFrame(() => area.current?.focus());
  }

  const scenes = useMemo(() => {
    const m = new Map<number, ScriptLine[]>();
    for (const l of doc?.lines ?? []) m.set(l.scene, [...(m.get(l.scene) ?? []), l]);
    return [...m.entries()];
  }, [doc]);
  const boundaryAfter = useMemo(() => new Map((doc?.boundaries ?? []).map((b) => [b.afterLine, b])), [doc]);
  const sfxNames = sfxNamesOf(doc);
  const warnings = doc?.warnings ?? [];
  const hasAny = !!doc && doc.lines.length > 0;
  const side = layout === 'side';

  return (
    <div data-testid="script-editor">
      <div className="mb-1 flex flex-wrap items-end justify-between gap-2">
        <label htmlFor={`${uid}-ta`} className="eyebrow">{label}</label>
        <button type="button" className="btn btn-ghost !min-h-[36px] !px-3 text-xs" onClick={insertExample} data-testid="insert-example">
          <Icon name="plus" className="h-3.5 w-3.5" /> Вмъкни пример
        </button>
      </div>

      <details className="mb-2 rounded-xl border border-cream/10 bg-ink-800/60 text-sm" data-testid="cheat-sheet">
        <summary className="cursor-pointer select-none rounded-xl px-3 py-2 text-cream-dim hover:text-cream focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-yellow">
          Синтаксис: тагове и какво правят
        </summary>
        <ul className="grid gap-x-4 gap-y-1.5 px-3 pb-3 pt-1 md:grid-cols-2">
          {CHEAT_SHEET.map((r) => (
            <li key={r.tag} className="flex min-w-0 flex-col gap-0.5">
              <code className="w-fit max-w-full break-all rounded bg-ink-700 px-1.5 py-0.5 font-mono text-xs text-brand-yellow">{r.tag}</code>
              <span className="text-xs text-cream-dim">{r.text}</span>
            </li>
          ))}
        </ul>
      </details>

      <div className={`grid gap-4 ${side ? 'md:grid-cols-2' : ''}`}>
        <textarea
          id={`${uid}-ta`} ref={area} className="field resize-y font-mono text-[13px] leading-relaxed" style={{ minHeight }}
          value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} spellCheck={false}
          aria-describedby={`${uid}-hint`} data-testid="script-textarea"
        />
        <section aria-label="Преглед на сценария" className="min-w-0 rounded-xl border border-cream/10 bg-ink-800/60 p-3" data-testid="script-preview">
          <h3 className="eyebrow mb-2">Така ще се разбере сценарият</h3>
          {failed && <p className="text-sm text-down" role="alert">Сценарият не може да се прочете. Провери тагове и скоби.</p>}
          {!hasAny && !failed && <p id={`${uid}-hint`} className="text-sm text-cream-mute">{hint ?? 'Всеки ред е един дубъл за търсене. Тагове като [звук: whoosh] описват монтажа.'}</p>}
          {hasAny && doc && (
            <div className="max-h-[420px] space-y-3 overflow-y-auto pr-1" aria-live="polite">
              <p id={`${uid}-hint`} className="text-xs text-cream-mute" data-testid="script-summary">
                {fmtInt(doc.lines.length)} {doc.lines.length === 1 ? 'казан ред' : 'казани реда'} в {fmtInt(scenes.length)} {scenes.length === 1 ? 'сцена' : 'сцени'}
                {doc.meta.style ? `, стил ${doc.meta.style}` : ''}{doc.meta.zoom === 'не' ? ', без автоматичен зуум' : ''}
              </p>
              {boundaryAfter.get(-1) && <BoundaryRow b={boundaryAfter.get(-1)!} have={sfxHave} />}
              {scenes.map(([scene, ls]) => (
                <div key={scene}>
                  <h4 className="mb-1 font-display text-sm font-bold text-brand-yellow">Сцена {fmtInt(scene)}</h4>
                  <ol className="space-y-1.5">
                    {ls.map((l) => (
                      <li key={l.idx}>
                        <LineRow l={l} />
                        {boundaryAfter.get(l.idx) && <BoundaryRow b={boundaryAfter.get(l.idx)!} have={sfxHave} />}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          )}
          {sfxNames.length > 0 && (
            <div className="mt-3 border-t border-cream/10 pt-2" data-testid="sfx-refs">
              <p className="eyebrow mb-1">Звукови ефекти в сценария</p>
              <ul className="flex flex-wrap gap-1.5">
                {sfxNames.map((n) => {
                  const ok = sfxHave.has(n.toLowerCase());
                  return (
                    <li key={n} className={`chip gap-1 ${ok ? '!border-up/40 !text-up' : '!border-down/50 !text-down'}`}>
                      {ok ? <Icon name="check" className="h-3 w-3" /> : <Icon name="warn" className="h-3 w-3" />}
                      {n}: {ok ? 'има го' : 'липсва в Монтаж > Брандови файлове'}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {warnings.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-lg border border-brand-orange/40 bg-brand-orange/10 p-2 text-xs" role="status" data-testid="script-warnings">
              {warnings.map((w, i) => (
                <li key={i} className="flex gap-1.5 text-cream"><Icon name="warn" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-orange" /><span className="min-w-0 break-words">{w}</span></li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function Tag({ children, tone = 'plain', title }: { children: React.ReactNode; tone?: 'plain' | 'yellow' | 'blue' | 'green' | 'orange'; title?: string }) {
  const c = { plain: '', yellow: '!border-brand-yellow/50 !text-brand-yellow', blue: '!border-[#6FA8DC]/60 !text-[#6FA8DC]', green: '!border-up/40 !text-up', orange: '!border-brand-orange/60 !text-brand-orange' }[tone];
  return <span className={`chip !py-0 text-[11px] ${c}`} title={title}>{children}</span>;
}

function LineRow({ l }: { l: ScriptLine }) {
  const words = l.text.split(/\s+/).filter(Boolean);
  const emph = new Set(l.emphasis);
  return (
    <div className="flex gap-2.5 text-sm" data-testid="script-line">
      <span className="tabular mt-0.5 w-5 shrink-0 text-right font-display font-bold text-brand-yellow">{l.idx + 1}</span>
      <div className="min-w-0 flex-1">
        <p className="break-words">
          {l.speaker && <span className="chip mr-1.5 !border-cream/30 !py-0 text-[11px] font-semibold uppercase text-cream" data-testid="speaker-chip">{l.speaker}</span>}
          {words.map((w, i) => (
            <span key={i}>{i > 0 && ' '}{emph.has(i) ? <mark className="rounded bg-brand-yellow/25 px-0.5 font-semibold text-brand-yellow" data-testid="emphasis">{w}</mark> : w}</span>
          ))}
        </p>
        {(l.zoom || l.cta || l.overlayText || l.broll || l.music) && (
          <p className="mt-1 flex flex-wrap gap-1">
            {l.zoom && <Tag tone="blue">зуум</Tag>}
            {l.cta && <Tag tone="green">CTA</Tag>}
            {l.overlayText && <Tag tone="yellow" title="Текст на екрана">текст: {l.overlayText}</Tag>}
            {l.broll && <Tag title="Прилага се по-късно">Б-рол: {l.broll.id}</Tag>}
            {l.music && <Tag title="Прилага се по-късно">музика: {l.music}</Tag>}
          </p>
        )}
      </div>
    </div>
  );
}

function BoundaryRow({ b, have }: { b: ScriptBoundary; have: Set<string> }) {
  const show = b.transition !== 'cut' || b.sfx.length > 0 || b.pauseS > 0;
  if (!show) return null;
  return (
    <p className="my-1 ml-7 flex flex-wrap items-center gap-1 border-l-2 border-cream/15 pl-2" data-testid="script-boundary">
      {b.transition !== 'cut' && <Tag tone="blue" title="Преход към следващия ред">преход: {b.transition} ({TRANSITION_LABEL[b.transition] ?? b.transition})</Tag>}
      {b.sfx.map((s) => <Tag key={s} tone={have.has(s.toLowerCase()) ? 'green' : 'orange'}>звук: {s}</Tag>)}
      {b.pauseS > 0 && <Tag>пауза {String(b.pauseS).replace('.', ',')} с</Tag>}
    </p>
  );
}
