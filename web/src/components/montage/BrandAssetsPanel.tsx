import { useMemo, useRef, useState } from 'react';
import { api } from '../../data';
import { bumpAssets, useAssetsVersion } from '../../data/assetsBus';
import { fmtDec } from '../../lib/format';
import { useAsync } from '../../lib/useAsync';
import type { BrandAsset, BrandAssetKind } from '../../types/db';
import Icon from '../Icon';
import { safeParse, sfxNamesOf } from './ScriptEditor';

const SFX_ACCEPT = '.wav,.mp3,.m4a';
const LUT_ACCEPT = '.cube';
const MAX_BYTES = 50 * 1024 * 1024;
const LICENSE_HINTS = ['Pixabay Content License', 'CC0'];

const baseName = (f: string) => f.replace(/\.[^.]+$/, '').trim().toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '');
const validName = (n: string) => /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,39}$/u.test(n);
const isUrl = (u: string) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };

/** LUTs and sound effects of the team (bucket brand-assets + table brand_assets). */
export default function BrandAssetsPanel({ script = '' }: { script?: string }) {
  const ver = useAssetsVersion();
  const q = useAsync(() => api.getBrandAssets(), [ver]);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [adding, setAdding] = useState<BrandAssetKind | null>(null);
  const assets = q.data ?? [];
  const luts = assets.filter((a) => a.kind === 'lut');
  const sfx = assets.filter((a) => a.kind === 'sfx');

  const referenced = useMemo(() => sfxNamesOf(safeParse(script).doc), [script]);
  const have = useMemo(() => new Set(sfx.map((a) => a.name.toLowerCase())), [sfx]);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setErr(null);
    try { await fn(); bumpAssets(); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); setConfirmId(null); }
  }

  return (
    <section className="panel space-y-4" aria-labelledby="assets-title" id="assets" data-testid="brand-assets">
      <div>
        <h2 id="assets-title" className="panel-title">Брандови файлове</h2>
        <p className="mt-1 text-xs text-cream-dim">LUT за цветови тон и звукови ефекти за сценария. Файловете са частни за екипа.</p>
      </div>

      {q.loading && !q.data && <p className="text-sm text-cream-dim" role="status">Зареждане...</p>}
      {q.error && <p className="text-sm text-down" role="alert">{q.error} <button type="button" className="underline hover:text-brand-yellow" onClick={q.reload}>Опитай пак</button></p>}

      {referenced.length > 0 && (
        <div className="rounded-xl border border-brand-yellow/30 bg-brand-yellow/[0.06] p-3" data-testid="script-sfx">
          <p className="eyebrow mb-1.5 !text-brand-yellow">Ефекти в сценария</p>
          <ul className="flex flex-wrap gap-1.5">
            {referenced.map((n) => {
              const ok = have.has(n.toLowerCase());
              return (
                <li key={n} className={`chip gap-1 ${ok ? '!border-up/40 !text-up' : '!border-down/50 !text-down'}`}>
                  <Icon name={ok ? 'check' : 'warn'} className="h-3 w-3" />{n}: {ok ? 'има го' : 'липсва'}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <Group
        title="LUT (цветови тон)" kind="lut" items={luts} busy={busy} confirmId={confirmId} setConfirmId={setConfirmId}
        onDefault={(a) => act(`def:${a.id}`, () => api.setDefaultBrandAsset(a.id))} onDelete={(a) => act(`del:${a.id}`, () => api.deleteBrandAsset(a.id))}
        empty="Още няма LUT. Без него рендерът остава без цветови тон." open={adding === 'lut'} onToggle={() => setAdding(adding === 'lut' ? null : 'lut')}
        form={<AssetForm kind="lut" existing={assets} onDone={() => { setAdding(null); bumpAssets(); }} />}
      />
      <Group
        title="Звукови ефекти" kind="sfx" items={sfx} busy={busy} confirmId={confirmId} setConfirmId={setConfirmId}
        onDefault={(a) => act(`def:${a.id}`, () => api.setDefaultBrandAsset(a.id))} onDelete={(a) => act(`del:${a.id}`, () => api.deleteBrandAsset(a.id))}
        empty="Още няма ефекти. Качи например whoosh за преход [преход: whip]." open={adding === 'sfx'} onToggle={() => setAdding(adding === 'sfx' ? null : 'sfx')}
        form={<AssetForm kind="sfx" existing={assets} onDone={() => { setAdding(null); bumpAssets(); }} />}
      />
      {err && <p className="text-sm text-down" role="alert">{err}</p>}
    </section>
  );
}

function Group({ title, kind, items, busy, confirmId, setConfirmId, onDefault, onDelete, empty, open, onToggle, form }: {
  title: string; kind: BrandAssetKind; items: BrandAsset[]; busy: string | null; confirmId: string | null; setConfirmId: (id: string | null) => void;
  onDefault: (a: BrandAsset) => void; onDelete: (a: BrandAsset) => void; empty: string; open: boolean; onToggle: () => void; form: React.ReactNode;
}) {
  return (
    <div data-testid={`assets-${kind}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="eyebrow">{title}</h3>
        <button type="button" className="btn btn-ghost !min-h-[36px] !px-3 text-xs" onClick={onToggle} aria-expanded={open} data-testid={`add-${kind}`}>
          <Icon name={open ? 'close' : 'plus'} className="h-3.5 w-3.5" /> {open ? 'Затвори' : 'Качи'}
        </button>
      </div>
      {open && form}
      {items.length === 0 ? <p className="text-sm text-cream-mute">{empty}</p> : (
        <ul className="space-y-2">
          {items.map((a) => (
            <li key={a.id} className="rounded-xl border border-cream/10 p-2.5" data-testid="asset-row">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <div className="min-w-[11rem] flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                    <span className="break-all">{a.name}</span>
                    {a.is_default && <span className="chip !border-brand-yellow/50 !py-0 text-[11px] !text-brand-yellow">по подразбиране</span>}
                  </p>
                  <p className="text-xs text-cream-mute">
                    {a.license ?? 'без лиценз'}{a.duration_s != null ? `, ${fmtDec(a.duration_s)} с` : ''}
                    {a.source_url && isUrl(a.source_url) && <> · <a href={a.source_url} target="_blank" rel="noreferrer noopener" className="underline hover:text-brand-yellow">източник</a></>}
                  </p>
                </div>
                {confirmId === a.id ? (
                  <div className="flex flex-wrap items-center gap-2" role="alertdialog" aria-label={`Потвърждение: изтриване на ${a.name}`}>
                    <span className="text-xs">Да изтрия ли?</span>
                    <button type="button" className="btn btn-ghost !min-h-[34px] !px-3 text-xs" onClick={() => setConfirmId(null)}>Отказ</button>
                    <button type="button" className="btn !min-h-[34px] !bg-brand-red !px-3 text-xs text-white" disabled={!!busy} onClick={() => onDelete(a)}>Да, изтрий</button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {kind === 'lut' && !a.is_default && (
                      <button type="button" className="btn btn-ghost !min-h-[34px] !px-3 text-xs" disabled={!!busy} onClick={() => onDefault(a)} aria-label={`Направи по подразбиране: ${a.name}`}>
                        По подразбиране
                      </button>
                    )}
                    <button type="button" className="btn btn-ghost !min-h-[34px] !px-3 text-xs hover:!border-down hover:!text-down" disabled={!!busy} onClick={() => setConfirmId(a.id)} aria-label={`Изтрий: ${a.name}`}>
                      <Icon name="trash" className="h-3.5 w-3.5" /> Изтрий
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AssetForm({ kind, existing, onDone }: { kind: 'lut' | 'sfx'; existing: BrandAsset[]; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [license, setLicense] = useState('');
  const [source, setSource] = useState('');
  const [asDefault, setAsDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sfxKind = kind === 'sfx';

  function pick(f: File | undefined) {
    setFile(f ?? null); setError(null);
    if (f && !name.trim()) setName(baseName(f.name));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim().toLowerCase();
    if (!file) { setError('Избери файл.'); fileRef.current?.focus(); return; }
    const okExt = sfxKind ? /\.(wav|mp3|m4a)$/i.test(file.name) : /\.cube$/i.test(file.name);
    if (!okExt) { setError(sfxKind ? 'Позволени са .wav, .mp3 и .m4a.' : 'Позволен е само .cube файл.'); return; }
    if (file.size > MAX_BYTES) { setError('Файлът е над 50 МБ.'); return; }
    if (!validName(n)) { setError('Името е с букви, цифри, тире или долна черта, до 40 знака. То се пише в сценария, например [звук: whoosh].'); return; }
    if (existing.some((a) => a.kind === kind && a.name.toLowerCase() === n)) { setError('Вече има файл с това име.'); return; }
    if (sfxKind) {
      if (!license.trim()) { setError('Добави лиценза.'); return; }
      if (!isUrl(source.trim())) { setError('Добави линк към източника (започва с https://).'); return; }
    } else {
      try {
        const head = await file.slice(0, 20000).text();
        if (!/LUT_3D_SIZE/i.test(head)) { setError('Това не изглежда като 3D LUT: липсва ред LUT_3D_SIZE.'); return; }
      } catch { /* unreadable preview: let the server side decide */ }
    }
    setBusy(true); setError(null);
    try {
      await api.uploadBrandAsset({
        kind, name: n, file, license: sfxKind ? license.trim() : license.trim() || 'Собствена', source_url: source.trim() || null, is_default: !sfxKind && asDefault,
      });
      onDone();
    } catch (er) { setError((er as Error).message); setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="mb-3 space-y-3 rounded-xl border border-brand-yellow/30 bg-brand-yellow/[0.05] p-3" aria-label={sfxKind ? 'Нов звуков ефект' : 'Нов LUT'} data-testid={`asset-form-${kind}`}>
      {sfxKind && (
        <p className="text-xs text-cream-dim">
          Качвай само ефекти, на които имаш право: <strong className="text-cream">Pixabay</strong> (Pixabay Content License) или <strong className="text-cream">Freesound</strong> само с лиценз <strong className="text-cream">CC0</strong>.
          Не качвай CC BY, само за некомерсиална употреба или звуци, изрязани от видеа и социални мрежи. Репото е публично, затова лицензът и източникът се пазят само тук.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="eyebrow mb-1 block">Файл ({sfxKind ? '.wav, .mp3, .m4a' : '.cube'})</span>
          <input ref={fileRef} type="file" accept={sfxKind ? SFX_ACCEPT : LUT_ACCEPT} className="field !py-1.5 file:mr-3 file:rounded-full file:border-0 file:bg-cream/10 file:px-3 file:py-1 file:text-xs file:font-semibold file:text-cream" onChange={(e) => pick(e.target.files?.[0])} data-testid={`asset-file-${kind}`} />
          {file && <span className="mt-1 block text-xs text-cream-mute">{file.name}, {fmtDec(file.size / 1024 / 1024)} МБ</span>}
        </label>
        <label className="block min-w-0">
          <span className="eyebrow mb-1 block">Име в сценария</span>
          <input className="field" value={name} onChange={(e) => { setName(e.target.value); setError(null); }} maxLength={40} placeholder={sfxKind ? 'whoosh' : 'snimai-warm'} autoComplete="off" spellCheck={false} data-testid={`asset-name-${kind}`} />
        </label>
        <label className="block min-w-0">
          <span className="eyebrow mb-1 block">Лиценз{sfxKind ? ' (задължително)' : ''}</span>
          <input className="field" value={license} onChange={(e) => { setLicense(e.target.value); setError(null); }} list={`lic-${kind}`} placeholder={sfxKind ? 'Pixabay Content License' : 'Собствена'} data-testid={`asset-license-${kind}`} />
          <datalist id={`lic-${kind}`}>{LICENSE_HINTS.map((l) => <option key={l} value={l} />)}</datalist>
        </label>
        <label className="block min-w-0">
          <span className="eyebrow mb-1 block">Линк към източника{sfxKind ? ' (задължително)' : ''}</span>
          <input className="field" value={source} onChange={(e) => { setSource(e.target.value); setError(null); }} inputMode="url" placeholder="https://pixabay.com/sound-effects/..." autoComplete="off" data-testid={`asset-source-${kind}`} />
        </label>
      </div>
      {!sfxKind && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={asDefault} onChange={(e) => setAsDefault(e.target.checked)} className="h-4 w-4 accent-[#F2C314]" /> Направи го LUT по подразбиране
        </label>
      )}
      {error && <p className="text-sm text-down" role="alert" data-testid={`asset-error-${kind}`}>{error}</p>}
      <div className="flex justify-end">
        <button type="submit" className="btn btn-primary" disabled={busy} data-testid={`asset-submit-${kind}`}>{busy ? 'Качвам...' : 'Качи'}</button>
      </div>
    </form>
  );
}
