import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BRAND_FONTS, type BrandFont, FONT_ACCEPT, getFontsSnapshot, refreshFonts, subscribeFonts, uploadFont } from '../../lib/montage/fonts';
import Icon from '../Icon';

const LABEL = { unknown: 'проверявам', checking: 'проверявам', present: 'качен', missing: 'липсва', error: 'грешка' } as const;

export function useFonts() {
  return useSyncExternalStore(subscribeFonts, getFontsSnapshot, getFontsSnapshot);
}

/** Status and upload of the two licensed caption fonts. */
export default function FontsPanel() {
  const snap = useFonts();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { void refreshFonts(); }, []);

  async function pick(font: BrandFont, file: File | undefined) {
    if (!file) return;
    setBusy(font.file); setErr(null);
    try { await uploadFont(font, file); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  }

  return (
    <section className="panel mb-6 space-y-3" aria-labelledby="fonts-title" id="fonts">
      <div>
        <h2 id="fonts-title" className="panel-title">Шрифтове</h2>
        <p className="mt-1 text-xs text-cream-dim">Helvetica Neue е лицензиран шрифт: качва се веднъж и остава частен за екипа.</p>
      </div>
      <ul className="grid gap-2 md:grid-cols-2">
        {BRAND_FONTS.map((f) => (
          <FontRow key={f.file} font={f} state={snap.state[f.file]} busy={busy === f.file} onPick={(file) => pick(f, file)} />
        ))}
      </ul>
      {(err || snap.error) && <p className="text-sm text-down" role="alert">{err ?? snap.error}</p>}
    </section>
  );
}

function FontRow({ font, state, busy, onPick }: { font: BrandFont; state: keyof typeof LABEL; busy: boolean; onPick: (f: File | undefined) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const ok = state === 'present';
  return (
    <li className="flex items-center gap-3 rounded-xl border border-cream/10 p-3" data-testid={`font-${font.file}`}>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{font.label}</p>
        <p className="font-mono text-xs text-cream-mute">{font.file}</p>
      </div>
      <span
        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${ok ? 'border-up/40 text-up' : state === 'missing' || state === 'error' ? 'border-down/40 text-down' : 'border-cream/20 text-cream-dim'}`}
        data-testid={`font-status-${font.file}`}
      >
        {ok && <Icon name="check" className="h-3.5 w-3.5" />}{LABEL[state]}
      </span>
      <input
        ref={input} type="file" accept={FONT_ACCEPT} className="sr-only" tabIndex={-1} aria-label={`Файл за ${font.label}`}
        onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = ''; }}
      />
      <button type="button" className="btn btn-ghost !min-h-[36px] !px-3 text-xs" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Качвам...' : ok ? 'Замени' : 'Качи'}
      </button>
    </li>
  );
}
