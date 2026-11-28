import { useMemo, useState } from 'react';
import { clipTimecode, type FpsInfo, highlightPieces, matchesQuery, clock } from '../../lib/montage';
import { fmtDec, fmtInt } from '../../lib/format';
import type { EditClip, EditSegment } from '../../types/db';
import Icon from '../Icon';
import { plural } from './parts';

interface Props {
  clips: EditClip[];
  segments: EditSegment[];
  fps: FpsInfo;
  query: string;
  onQuery: (q: string) => void;
}

export default function TranscriptView({ clips, segments, fps, query, onQuery }: Props) {
  const q = query.trim();
  const segsByClip = useMemo(() => {
    const m = new Map<number, EditSegment[]>();
    for (const s of segments) m.set(s.clip_id, [...(m.get(s.clip_id) ?? []), s]);
    for (const l of m.values()) l.sort((a, b) => a.idx - b.idx);
    return m;
  }, [segments]);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const toggle = (id: number) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const visible = clips.map((clip) => {
    const all = segsByClip.get(clip.id) ?? [];
    return { clip, segs: q ? all.filter((s) => matchesQuery(s.text, q)) : all };
  }).filter((v) => !q || v.segs.length > 0);
  const hits = q ? visible.reduce((n, v) => n + v.segs.length, 0) : 0;

  return (
    <div>
      <div className="mb-4">
        <label className="relative block">
          <span className="sr-only">Търси във всички транскрипти</span>
          <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-cream-dim" />
          <input
            className="field pl-9 pr-10" type="search" value={query} onChange={(e) => onQuery(e.target.value)}
            placeholder="Търси във всички транскрипти" autoComplete="off" spellCheck={false}
          />
          {query && (
            <button type="button" onClick={() => onQuery('')} aria-label="Изчисти търсенето" className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-cream-dim hover:bg-cream/10 hover:text-cream">
              <Icon name="close" className="h-4 w-4" />
            </button>
          )}
        </label>
        <p className="mt-1.5 text-xs text-cream-mute" role="status" aria-live="polite">
          {q ? (hits ? `${plural(hits, 'съвпадение', 'съвпадения')} в ${plural(visible.length, 'клип', 'клипа')}` : 'Няма съвпадения. Опитай с част от думата.') : `${plural(clips.length, 'клип', 'клипа')}, ${plural(segments.length, 'откъс', 'откъса')}`}
        </p>
      </div>

      {clips.length === 0 && <p className="panel text-sm text-cream-dim">Още няма клипове. Те се появяват, докато тече транскрипцията.</p>}

      <div className="space-y-3">
        {visible.map(({ clip, segs }) => {
          const isOpen = q ? true : !collapsed.has(clip.id);
          return (
            <section key={clip.id} className="panel !p-0 overflow-hidden" aria-label={clip.name}>
              <button
                type="button" onClick={() => toggle(clip.id)} aria-expanded={isOpen} disabled={!!q}
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-cream/5 disabled:cursor-default disabled:hover:bg-transparent sm:px-5"
              >
                <Icon name="chevD" className={`h-4 w-4 shrink-0 text-cream-dim transition-transform ${isOpen ? '' : '-rotate-90'}`} />
                <span className="min-w-0 flex-1">
                  <span className="block break-all font-mono text-sm font-semibold">{clip.name}</span>
                  <span className="tabular mt-0.5 block text-xs text-cream-dim">
                    {clock(clip.duration_s)} · {clip.fps ? `${fmtDec(clip.fps).replace(/,0$/, '')} к/с` : 'к/с неизвестни'}
                    {clip.width && clip.height ? ` · ${fmtInt(clip.width)}×${fmtInt(clip.height)}` : ''}
                    {clip.start_tc ? ` · TC ${clip.start_tc}` : ''}
                    {!clip.has_audio ? ' · без звук' : ''}
                  </span>
                </span>
                <span className="tabular shrink-0 text-xs text-cream-mute">{q ? `${segs.length} съвп.` : plural(segs.length, 'откъс', 'откъса')}</span>
              </button>
              {isOpen && (
                <ol className="divide-y divide-cream/5 border-t border-cream/10">
                  {segs.length === 0 && <li className="px-4 py-3 text-sm text-cream-mute sm:px-5">Няма разпознат говор.</li>}
                  {segs.map((s) => (
                    <li key={s.id} className="grid grid-cols-[auto_1fr] gap-x-3 px-4 py-2 text-sm sm:px-5">
                      <span className="tabular pt-0.5 font-mono text-xs text-cream-mute">{clipTimecode(clip, s.start_s, fps)}</span>
                      <span className="min-w-0 break-words leading-relaxed">
                        {highlightPieces(s.text, q).map((p, i) => p.hit
                          ? <mark key={i} className="rounded bg-brand-yellow px-0.5 text-ink">{p.text}</mark>
                          : <span key={i}>{p.text}</span>)}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
