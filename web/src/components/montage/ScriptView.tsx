import { useMemo, useState } from 'react';
import { buildCut, clipTimecode, clock, diffSpoken, type FpsInfo, searchHint } from '../../lib/montage';
import { fmtDec, fmtInt } from '../../lib/format';
import type { EditClip, EditTake } from '../../types/db';
import Icon from '../Icon';
import { plural, ScoreBar, SimilarityBadge } from './parts';

interface Props {
  lines: string[];
  clips: EditClip[];
  takes: EditTake[];
  fps: FpsInfo;
  /** Disabled while a switch is being saved. */
  busyLine: number | null;
  active: boolean;
  onChoose: (lineIdx: number, takeId: number) => void;
  onSearch: (query: string) => void;
}

export default function ScriptView({ lines, clips, takes, fps, busyLine, active, onChoose, onSearch }: Props) {
  const clipById = useMemo(() => new Map(clips.map((c) => [c.id, c])), [clips]);
  const byLine = useMemo(() => {
    const m = new Map<number, EditTake[]>();
    for (const t of takes) m.set(t.line_idx, [...(m.get(t.line_idx) ?? []), t]);
    for (const list of m.values()) list.sort((a, b) => a.rank - b.rank);
    return m;
  }, [takes]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const toggle = (i: number) => setOpen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });

  const matched = lines.filter((_, i) => takes.some((t) => t.line_idx === i && t.chosen)).length;
  const cutSec = useMemo(() => buildCut(clips, takes, fps).totalFrames / fps.fps, [clips, takes, fps]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
        <p className="text-cream-dim">
          <span className="font-semibold text-cream">{fmtInt(matched)} от {fmtInt(lines.length)}</span> реда имат избран дубъл
          {matched > 0 && <> · нарязано видео около <span className="tabular font-semibold text-cream">{clock(cutSec)}</span></>}
        </p>
        <Legend />
      </div>

      {active && takes.length === 0 && (
        <p className="panel mb-4 text-sm text-cream-dim">Дублите се подбират в края на обработката. Тук ще се появят, когато е готова.</p>
      )}

      <ol className="space-y-3">
        {lines.map((line, i) => {
          const list = byLine.get(i) ?? [];
          const chosen = list.find((t) => t.chosen) ?? null;
          const alts = list.filter((t) => t !== chosen);
          const isOpen = open.has(i);
          return (
            <li key={i} className="panel !p-0 overflow-hidden" aria-labelledby={`line-${i}`}>
              <div className="flex gap-3 p-4 sm:p-5">
                <span className="tabular grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-yellow font-display text-base font-bold text-ink" aria-hidden="true">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p id={`line-${i}`} className="text-[15px] font-medium leading-snug sm:text-base">
                    <span className="sr-only">Ред {i + 1}: </span>{line}
                  </p>

                  {list.length === 0 && !active && (
                    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-brand-orange/50 bg-brand-orange/10 p-3" role="alert">
                      <Icon name="warn" className="h-5 w-5 shrink-0 text-brand-orange" />
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-brand-orange">Няма намерен дубъл</p>
                        <p className="text-xs text-cream-dim">Нито един откъс не е достатъчно близък до реда. Може да е казан различно или да липсва в клиповете.</p>
                      </div>
                      <button type="button" className="btn btn-ghost !min-h-[36px] !px-3" onClick={() => onSearch(searchHint(line))}>
                        <Icon name="search" className="h-4 w-4" /> Търси в транскриптите
                      </button>
                    </div>
                  )}

                  {chosen && <TakeBody take={chosen} clip={clipById.get(chosen.clip_id)} line={line} fps={fps} chosen />}
                  {list.length > 0 && !chosen && (
                    <p className="mt-3 rounded-xl border border-cream/15 p-3 text-sm text-cream-dim">Няма избран дубъл за този ред. Избери от алтернативите.</p>
                  )}

                  {alts.length > 0 && (
                    <>
                      <button
                        type="button" className="mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-full text-sm font-medium text-cream-dim hover:text-brand-yellow"
                        aria-expanded={isOpen} aria-controls={`alts-${i}`} onClick={() => toggle(i)}
                      >
                        <Icon name="chevD" className={`h-4 w-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                        {isOpen ? 'Скрий алтернативите' : `Алтернативи (${alts.length})`}
                      </button>
                      {isOpen && (
                        <ul id={`alts-${i}`} className="mt-2 space-y-2" aria-label={`Алтернативни дублове за ред ${i + 1}`}>
                          {alts.map((t) => (
                            <li key={t.id} className="rounded-xl border border-cream/10 bg-ink-800/60 p-3">
                              <TakeBody take={t} clip={clipById.get(t.clip_id)} line={line} fps={fps} compact />
                              <button
                                type="button" className="btn btn-ghost mt-2 !min-h-[36px] !px-3"
                                disabled={busyLine === i} onClick={() => onChoose(i, t.id)}
                                aria-label={`Избери дубъл ${t.rank} за ред ${i + 1}`}
                              >
                                Избери
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Legend() {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-cream-mute" aria-label="Легенда">
      <span><span className="border-b border-dashed border-brand-orange text-cream-dim">дума</span> различна от сценария</span>
      <span><span className="rounded bg-brand-pink/20 px-1 text-brand-pink line-through">ъъ</span> запълваща дума</span>
    </p>
  );
}

function TakeBody({ take, clip, line, fps, chosen = false, compact = false }: {
  take: EditTake; clip?: EditClip; line: string; fps: FpsInfo; chosen?: boolean; compact?: boolean;
}) {
  const diff = useMemo(() => diffSpoken(line, take.text), [line, take.text]);
  const dur = take.end_s - take.start_s;
  const tcIn = clip ? clipTimecode(clip, take.start_s, fps) : null;
  const tcOut = clip ? clipTimecode(clip, take.end_s, fps) : null;
  return (
    <div className={compact ? '' : 'mt-3 rounded-xl border border-brand-yellow/40 bg-brand-yellow/[0.05] p-3'}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {chosen && <span className="inline-flex items-center gap-1 font-semibold text-brand-yellow"><Icon name="check" className="h-4 w-4" />Избран</span>}
        {!chosen && <span className="eyebrow !text-[10px]">Дубъл {take.rank}</span>}
        <span className="min-w-0 break-all font-mono text-cream" title="Файл">{clip?.name ?? 'Липсващ клип'}</span>
        {tcIn && (
          <span className="tabular font-mono text-cream-dim" title="Таймкод в клипа">
            {tcIn} <span aria-label="до">→</span> {tcOut}
          </span>
        )}
        <span className="tabular text-cream-dim">{fmtDec(dur)} сек</span>
      </div>

      <p className="mt-2 text-sm leading-relaxed text-cream-dim" aria-label="Казано">
        <span className="sr-only">Казано: </span>
        {diff.tokens.map((t, i) => (
          <span key={i}>
            {i > 0 && ' '}
            {t.kind === 'same' ? t.text
              : t.kind === 'filler'
                ? <span className="rounded bg-brand-pink/20 px-1 text-brand-pink line-through decoration-brand-pink/60" title="Запълваща дума">{t.text}<span className="sr-only"> (запълваща дума)</span></span>
                : <span className="border-b border-dashed border-brand-orange text-cream" title="Различно от сценария">{t.text}<span className="sr-only"> (различно от сценария)</span></span>}
          </span>
        ))}
      </p>
      {diff.missing.length > 0 && (
        <p className="mt-1 text-xs text-cream-mute">Не е казано: <span className="text-cream-dim">{diff.missing.join(', ')}</span></p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <ScoreBar score={take.score} />
        <SimilarityBadge similarity={take.similarity} />
        {take.fillers > 0 && <span className="chip !border-brand-pink/50 !text-brand-pink">{plural(take.fillers, 'запълваща дума', 'запълващи думи')}</span>}
        {take.restarts > 0 && <span className="chip !border-brand-orange/50 !text-brand-orange">{take.restarts === 1 ? 'рестарт' : `${fmtInt(take.restarts)} рестарта`}</span>}
        {take.words_per_sec != null && <span className="tabular text-xs text-cream-mute">{fmtDec(take.words_per_sec)} думи/сек</span>}
      </div>
    </div>
  );
}
