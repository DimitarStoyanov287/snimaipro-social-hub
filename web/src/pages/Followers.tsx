import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { axisProps, CHART } from '../components/chartKit';
import Icon from '../components/Icon';
import Thumb from '../components/Thumb';
import { Empty, ErrorBox, Kpi, Loading, PageHeader, Segmented } from '../components/ui';
import { api } from '../data';
import { addDays, sofiaYmd, todayYmd } from '../lib/dates';
import { attributeFollowers } from '../lib/followers';
import { DASH, fmtDec, fmtInt, fmtPct, fmtShortDate, fmtSigned } from '../lib/format';
import { formatLabel } from '../lib/labels';
import { useAsync } from '../lib/useAsync';
import type { PostOverview } from '../types/db';

type Range = '30' | '90';
type SortKey = 'attributed' | 'follows' | 'reach' | 'follow_rate' | 'posted_at';

interface Row { day: string; gain: number | null; followers: number | null; posts: PostOverview[] }

export default function Followers() {
  const q = useAsync(async () => {
    const [posts, daily, snaps] = await Promise.all([api.getPosts(), api.getAccountDaily(), api.getSnapshots()]);
    return { posts, daily, snaps };
  }, []);
  const [range, setRange] = useState<Range>('30');
  const [sort, setSort] = useState<SortKey>('attributed');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');

  const d = q.data;
  const calc = useMemo(() => {
    if (!d) return null;
    const n = Number(range);
    const attr = attributeFollowers(d.posts, d.daily);
    const lastDay = d.daily.length ? d.daily[d.daily.length - 1].day : todayYmd();
    const from = addDays(lastDay, -(n - 1));
    const byDay = new Map<string, PostOverview[]>();
    for (const p of d.posts) {
      const k = sofiaYmd(p.posted_at);
      byDay.set(k, [...(byDay.get(k) ?? []), p]);
    }
    const snapBy = new Map(d.snaps.map((s) => [s.captured_on, s.followers_count]));
    const rows: Row[] = d.daily.filter((r) => r.day >= from).map((r) => ({
      day: r.day, gain: r.follower_gain, followers: snapBy.get(r.day) ?? null, posts: byDay.get(r.day) ?? [],
    }));
    const inRange = d.posts.filter((p) => sofiaYmd(p.posted_at) >= from);
    const latest = d.snaps[d.snaps.length - 1];
    const sumGain = (days: number) => {
      const slice = d.daily.slice(-days);
      return slice.some((r) => r.follower_gain != null) ? slice.reduce((s, r) => s + (r.follower_gain ?? 0), 0) : null;
    };
    const best = [...inRange].map((p) => ({ p, a: attr.get(p.id)?.attributed ?? null }))
      .filter((x) => x.a != null).sort((a, b) => (b.a ?? 0) - (a.a ?? 0))[0];
    return { attr, rows, inRange, followers: latest?.followers_count ?? null, gain7: sumGain(7), gain30: sumGain(30), best, hasTotal: rows.some((r) => r.followers != null) };
  }, [d, range]);

  const tableRows = useMemo(() => {
    if (!calc) return [];
    const m = dir === 'asc' ? 1 : -1;
    const val = (p: PostOverview): number | string | null =>
      sort === 'attributed' ? calc.attr.get(p.id)?.attributed ?? null : sort === 'posted_at' ? p.posted_at : p[sort];
    return [...calc.inRange].sort((a, b) => {
      const av = val(a), bv = val(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return typeof av === 'string' ? m * av.localeCompare(bv as string) : m * (av - (bv as number));
    });
  }, [calc, sort, dir]);

  if (q.loading) return <Loading />;
  if (q.error || !d || !calc) return <ErrorBox message={q.error ?? 'Няма данни'} onRetry={q.reload} />;

  const gains = calc.rows.map((r) => r.gain ?? 0);
  const maxGain = Math.max(3, ...gains);
  const minGain = Math.min(0, ...gains);
  const top = Math.ceil(maxGain * 1.25);
  const dotY = Math.ceil(maxGain * 1.12);
  const clickSort = (k: SortKey) => { if (k === sort) setDir(dir === 'asc' ? 'desc' : 'asc'); else { setSort(k); setDir('desc'); } };

  return (
    <div>
      <PageHeader title="Последователи" sub="Кои публикации водят нови последователи. Данните за ръста идват от Instagram с до два дни закъснение." />

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Ключови показатели">
        <Kpi label="Последователи сега" value={fmtInt(calc.followers)} sub="по последна снимка" delay={0} />
        <Kpi label="Ръст, 7 дни" value={fmtSigned(calc.gain7)} sub="нови последователи" delay={60} />
        <Kpi label="Ръст, 30 дни" value={fmtSigned(calc.gain30)} sub="нови последователи" delay={120} />
        <div className="animate-rise rounded-2xl bg-cream p-4 text-ink sm:p-5" style={{ animationDelay: '180ms' }}>
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink/70">Най-добра публикация</p>
          {calc.best ? (
            <Link to={`/posts/${calc.best.p.id}`} className="mt-2 block hover:opacity-80">
              <span className="tabular block font-display text-3xl font-bold leading-none sm:text-4xl">{fmtSigned(calc.best.a)}</span>
              <span className="mt-2 flex items-center gap-2">
                <Thumb post={calc.best.p} badge={false} className="h-8 w-8 shrink-0 rounded-md" />
                <span className="line-clamp-2 text-xs text-ink/75">{calc.best.p.caption.split('\n')[0]}</span>
              </span>
            </Link>
          ) : <p className="mt-2 font-display text-3xl font-bold">{DASH}</p>}
        </div>
      </section>

      <div className="mt-8 flex items-center justify-between gap-3">
        <h2 className="panel-title">Дневен ръст и публикации</h2>
        <Segmented<Range> label="Период" value={range} onChange={setRange}
          options={[{ value: '30', label: '30 дни' }, { value: '90', label: '90 дни' }]} />
      </div>
      <div className="panel mt-3">
        {calc.rows.length === 0 ? <p className="py-10 text-center text-cream-dim">Още няма дневни данни за профила.</p> : (
          <>
            <div className="h-72 sm:h-80" role="img" aria-label="Графика на дневния ръст на последователите с публикациите по дни" data-testid="followers-chart">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={calc.rows} margin={{ left: 0, right: calc.hasTotal ? 0 : 8, top: 8 }}>
                  <CartesianGrid stroke={CHART.grid} vertical={false} />
                  <XAxis dataKey="day" {...axisProps} tickFormatter={fmtShortDate} minTickGap={36} />
                  <YAxis yAxisId="gain" {...axisProps} domain={[minGain, top]} allowDecimals={false} width={36} />
                  {calc.hasTotal && (
                    <YAxis yAxisId="total" orientation="right" {...axisProps} domain={['dataMin - 10', 'dataMax + 10']} tickFormatter={fmtInt} width={52} />
                  )}
                  <Tooltip content={<ChartTip />} cursor={{ fill: 'rgba(234,228,218,0.06)' }} wrapperStyle={{ zIndex: 20 }} />
                  <Bar yAxisId="gain" dataKey="gain" radius={[3, 3, 0, 0]} maxBarSize={22}>
                    {calc.rows.map((r) => <Cell key={r.day} fill={(r.gain ?? 0) < 0 ? '#E5736F' : CHART.green} />)}
                  </Bar>
                  {calc.hasTotal && <Line yAxisId="total" type="monotone" dataKey="followers" stroke={CHART.cream} strokeWidth={2} dot={false} connectNulls />}
                  {calc.rows.filter((r) => r.posts.length > 0).map((r) => (
                    <ReferenceDot key={r.day} yAxisId="gain" x={r.day} y={dotY} r={5} ifOverflow="extendDomain"
                      fill={CHART.yellow} stroke="#1A1A14" strokeWidth={1.5} />
                  ))}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-cream-dim" aria-label="Легенда">
              <li className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm" style={{ background: CHART.green }} /> Нови последователи за деня</li>
              <li className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full" style={{ background: CHART.yellow }} /> Ден с публикация</li>
              {calc.hasTotal && <li className="flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: CHART.cream }} /> Общо последователи (дясна ос)</li>}
            </ul>
          </>
        )}
      </div>

      <h2 className="panel-title mt-10">Публикации по приписани последователи</h2>
      <p className="mt-1 max-w-3xl text-sm text-cream-dim">
        Приписани: ръстът в деня на публикуването и в следващия ден, разделен поравно между публикациите в този прозорец. Приблизителна оценка.
        „От Instagram“ е мярката follows на самата платформа и я има само за публикации във фийда.
      </p>
      {tableRows.length === 0 ? <div className="mt-3"><Empty>Няма публикации в този период.</Empty></div> : (
        <div className="panel mt-3 overflow-x-auto !p-0">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead>
              <tr className="border-b border-cream/10 text-xs uppercase tracking-wider text-cream-dim">
                <th className="w-10 p-3 font-semibold">#</th>
                <th className="p-3 font-semibold">Публикация</th>
                <Th k="posted_at" label="Дата" {...{ sort, dir, clickSort }} />
                <Th k="attributed" label="Приписани" {...{ sort, dir, clickSort }} right />
                <Th k="follows" label="От Instagram" {...{ sort, dir, clickSort }} right />
                <Th k="reach" label="Обхват" {...{ sort, dir, clickSort }} right />
                <Th k="follow_rate" label="Следвания / обхват" {...{ sort, dir, clickSort }} right />
              </tr>
            </thead>
            <tbody>
              {tableRows.map((p, i) => {
                const a = calc.attr.get(p.id);
                return (
                  <tr key={p.id} className="border-b border-cream/5 hover:bg-cream/5">
                    <td className="tabular p-3 text-cream-dim">{i + 1}</td>
                    <td className="p-3">
                      <Link to={`/posts/${p.id}`} className="flex items-center gap-3">
                        <Thumb post={p} badge={false} className="h-11 w-11 shrink-0 rounded-lg" />
                        <span className="max-w-[260px]">
                          <span className="block truncate font-medium hover:text-brand-yellow">{p.caption.split('\n')[0] || 'Без текст'}</span>
                          <span className="text-xs text-cream-dim">{formatLabel(p)}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="tabular whitespace-nowrap p-3 text-cream-dim">{fmtShortDate(p.posted_at)}</td>
                    <td className="tabular p-3 text-right font-semibold">
                      {a?.attributed == null ? DASH : fmtDec(a.attributed)}
                      {a?.partial && a.attributed != null && <span className="ml-1 text-[10px] font-normal text-brand-orange" title="Данните за следващия ден още не са пристигнали">непълно</span>}
                    </td>
                    <td className="tabular p-3 text-right">{fmtInt(p.follows)}</td>
                    <td className="tabular p-3 text-right">{fmtInt(p.reach)}</td>
                    <td className="tabular p-3 text-right">{fmtPct(p.follow_rate)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Th({ k, label, sort, dir, clickSort, right }: {
  k: SortKey; label: string; sort: SortKey; dir: 'asc' | 'desc'; clickSort: (k: SortKey) => void; right?: boolean;
}) {
  const active = sort === k;
  return (
    <th className={`p-3 font-semibold ${right ? 'text-right' : ''}`} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button onClick={() => clickSort(k)} className={`inline-flex items-center gap-1 uppercase tracking-wider ${active ? 'text-brand-yellow' : 'hover:text-cream'}`}>
        {label}
        {active && <Icon name={dir === 'asc' ? 'up' : 'down'} className="h-3 w-3" />}
      </button>
    </th>
  );
}

function ChartTip({ active, payload }: { active?: boolean; payload?: Array<{ payload: Row }> }) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  return (
    <div className="max-w-[260px] rounded-xl border border-cream/20 bg-ink-900 p-3 text-[13px] shadow-xl">
      <p className="font-semibold">{fmtShortDate(r.day)}</p>
      <p className="tabular mt-0.5">Ръст: <strong>{fmtSigned(r.gain)}</strong></p>
      {r.followers != null && <p className="tabular text-cream-dim">Общо: {fmtInt(r.followers)}</p>}
      {r.posts.length > 0 && (
        <ul className="mt-2 space-y-1.5 border-t border-cream/10 pt-2">
          {r.posts.slice(0, 3).map((p) => (
            <li key={p.id} className="flex items-center gap-2">
              <Thumb post={p} badge={false} className="h-9 w-9 shrink-0 rounded-md" />
              <span className="line-clamp-2 text-xs">{p.caption.split('\n')[0] || 'Без текст'}</span>
            </li>
          ))}
          {r.posts.length > 3 && <li className="text-xs text-cream-dim">и още {r.posts.length - 3}</li>}
        </ul>
      )}
    </div>
  );
}
