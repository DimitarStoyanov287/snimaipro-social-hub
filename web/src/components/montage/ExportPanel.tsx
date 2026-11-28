import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { allFiles, buildExports, downloadFile, downloadZip, type ExportFile, safeName, TIMELINE_FPS_OPTIONS } from '../../lib/montage';
import { buildDavinciPackage, downloadBytes, type PackageProgress } from '../../lib/montage/davinciPackage';
import { FontsMissingError } from '../../lib/montage/fonts';
import { captionStyleOf } from '../../lib/montage/captionStyles';
import { FPS_LABEL } from '../../lib/montageUi';
import type { EditJobDetail } from '../../types/db';
import Icon from '../Icon';
import { ProgressBar } from './parts';

export default function ExportPanel({ detail, hasScript }: { detail: EditJobDetail; hasScript: boolean }) {
  const [fpsChoice, setFpsChoice] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [zipping, setZipping] = useState(false);
  const bundle = useMemo(() => buildExports(detail, fpsChoice ? Number(fpsChoice) : null), [detail, fpsChoice]);
  const noClips = detail.clips.length === 0;
  const style = captionStyleOf(detail.job.caption_style);
  const [pkg, setPkg] = useState<PackageProgress | null>(null);
  const [pkgError, setPkgError] = useState<{ text: string; fonts: boolean } | null>(null);
  const canPkg = bundle.hasCut && bundle.cues.length > 0;

  async function davinci() {
    setPkgError(null); setPkg({ phase: 'fonts', done: 0, total: 1 });
    try {
      const out = await buildDavinciPackage(detail, fpsChoice ? Number(fpsChoice) : null, setPkg);
      downloadBytes(out.zipName, out.bytes);
      setNote(`Свален е ${out.zipName}: ${out.captionCount} надписа, ${out.pngCount} PNG файла.`);
    } catch (e) {
      if (e instanceof FontsMissingError) setPkgError({ text: `${e.message} Качи ги, за да се изрисуват надписите.`, fonts: true });
      else setPkgError({ text: `Архивът не се получи: ${(e as Error).message}`, fonts: false });
    } finally { setPkg(null); }
  }
  const pct = pkg ? (pkg.phase === 'render' ? Math.round((pkg.done / Math.max(1, pkg.total)) * 100) : pkg.phase === 'zip' ? 100 : 0) : 0;

  function get(f: ExportFile) {
    downloadFile(f);
    setNote(`Свалено: ${f.name}`);
    setTimeout(() => setNote((n) => (n === `Свалено: ${f.name}` ? null : n)), 3000);
  }
  async function zip() {
    setZipping(true);
    try { await downloadZip(`${safeName(detail.job.title)}.zip`, allFiles(bundle)); setNote('Свален е архив със всички файлове.'); }
    finally { setZipping(false); }
  }

  return (
    <section className="panel space-y-4" aria-labelledby="export-title">
      <h2 id="export-title" className="panel-title">Експорт</h2>

      <label className="block">
        <span className="eyebrow mb-1 block">Кадри в секунда на таймлайна</span>
        <select className="field" value={fpsChoice} onChange={(e) => setFpsChoice(e.target.value)}>
          <option value="">{detail.job.timeline_fps ? `Както е зададено: ${FPS_LABEL(bundle.fps.label)}` : `Авто: ${FPS_LABEL(bundle.fps.label)}`}</option>
          {TIMELINE_FPS_OPTIONS.map((o) => <option key={o} value={o}>{FPS_LABEL(o)}</option>)}
        </select>
      </label>

      {hasScript && (
        <div className="space-y-2 rounded-xl border border-brand-yellow/40 bg-brand-yellow/[0.06] p-3">
          <button type="button" className="btn btn-primary w-full" onClick={davinci} disabled={!!pkg || !canPkg} data-testid="davinci-zip">
            <Icon name="download" className="h-4 w-4" /> {pkg ? 'Подготвям архива...' : 'Изтегли за DaVinci (видео + надписи)'}
          </button>
          <p className="text-xs text-cream-dim">
            Таймлайн с надписи на втора писта, само надписи, .srt и PNG файлове. Стил: {style.label}.
            {!canPkg && ' Първо трябва да има избрани дублове с говор.'}
          </p>
          {pkg && (
            <div role="status" aria-live="polite">
              <ProgressBar value={pct} label="Рисуване на надписите" />
              <p className="mt-1 text-xs text-cream-dim">
                {pkg.phase === 'fonts' ? 'Зареждам шрифтовете' : pkg.phase === 'render' ? `Рисувам надписите: ${pkg.done} от ${pkg.total}` : 'Опаковам архива'}
              </p>
            </div>
          )}
          {pkgError && (
            <p className="text-sm text-down" role="alert" data-testid="davinci-error">
              {pkgError.text} {pkgError.fonts && <Link to="/montage#fonts" className="underline">Към Шрифтове</Link>}
            </p>
          )}
        </div>
      )}

      <div className="space-y-2">
        {hasScript && (
          <>
            <Row
              title="Таймлайн" ext=".fcpxml" hint="Избраните дублове в реда на сценария, с маркер за всеки ред."
              file={bundle.cutFcpxml} disabledHint="Няма избрани дублове." onGet={get}
            />
            <Row title="Субтитри за таймлайна" ext=".srt" hint="Времената са по подредения таймлайн." file={bundle.cutSrt} disabledHint="Няма избрани дублове." onGet={get} />
          </>
        )}
        <Row
          title="Всички клипове с маркери" ext=".fcpxml" hint="Всеки клип по ред, маркер на всеки откъс с текста му."
          file={noClips ? null : bundle.allClipsFcpxml} disabledHint="Още няма клипове." onGet={get}
        />
      </div>

      {detail.clips.length > 0 && (
        <details className="group rounded-xl border border-cream/10">
          <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 px-3 text-sm font-medium hover:text-brand-yellow [&::-webkit-details-marker]:hidden">
            <Icon name="chevD" className="h-4 w-4 transition-transform group-open:rotate-180" />
            Субтитри и транскрипт по клип
          </summary>
          <ul className="divide-y divide-cream/5 border-t border-cream/10">
            {bundle.perClip.map(({ clip, srt, txt }) => (
              <li key={clip.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1 break-all font-mono text-xs">{clip.name}</span>
                <button type="button" className="btn btn-ghost !min-h-[34px] !px-3 text-xs" onClick={() => get(srt)} aria-label={`Свали субтитри за ${clip.name}`}>.srt</button>
                <button type="button" className="btn btn-ghost !min-h-[34px] !px-3 text-xs" onClick={() => get(txt)} aria-label={`Свали транскрипт за ${clip.name}`}>.txt</button>
              </li>
            ))}
          </ul>
        </details>
      )}

      <button type="button" className="btn btn-ghost w-full" onClick={zip} disabled={zipping || noClips}>
        <Icon name="download" className="h-4 w-4" /> {zipping ? 'Подготвям архива...' : 'Всичко в един .zip'}
      </button>
      <p className="min-h-[1.25rem] text-xs text-up" role="status" aria-live="polite">{note}</p>

      <div className="rounded-xl border border-brand-yellow/30 bg-brand-yellow/[0.06] p-4 text-sm">
        <h3 className="eyebrow !text-brand-yellow">Как в DaVinci Resolve</h3>
        <ol className="mt-2 space-y-2 text-cream-dim">
          <li className="flex gap-2.5"><span className="font-display text-lg font-bold leading-none text-brand-yellow">1</span><span>Свали клиповете от Drive в една папка. Разархивирай свалената папка с надписите до тях.</span></li>
          <li className="flex gap-2.5"><span className="font-display text-lg font-bold leading-none text-brand-yellow">2</span><span>File, Import, Timeline и избери .fcpxml файла. Получаваш дублове на V1 и надписи на V2.</span></li>
          <li className="flex gap-2.5"><span className="font-display text-lg font-bold leading-none text-brand-yellow">3</span><span>При въпрос за липсващи файлове посочи общата папка (клипове и надписи). Само надписи: импортирай файла „captions_only“. Ако предпочиташ субтитри, плъзни .srt върху таймлайна.</span></li>
        </ol>
      </div>
    </section>
  );
}

function Row({ title, ext, hint, file, disabledHint, onGet }: {
  title: string; ext: string; hint: string; file: ExportFile | null; disabledHint: string; onGet: (f: ExportFile) => void;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-cream/10 p-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title} <span className="font-mono text-xs font-normal text-cream-mute">{ext}</span></p>
        <p className="text-xs text-cream-dim">{file ? hint : disabledHint}</p>
      </div>
      <button
        type="button" className="btn btn-primary shrink-0 !px-3.5" disabled={!file} onClick={() => file && onGet(file)}
        aria-label={`Свали: ${title} (${ext})`}
      >
        <Icon name="download" className="h-4 w-4" /> Свали
      </button>
    </div>
  );
}
