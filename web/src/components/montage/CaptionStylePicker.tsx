import { CAPTION_STYLE_LIST } from '../../lib/montage/captionStyles';
import type { CaptionStyleId } from '../../types/db';

/** Two big radio cards: A Диалог, B Влог. */
export default function CaptionStylePicker({ value, onChange, disabled }: { value: CaptionStyleId; onChange: (v: CaptionStyleId) => void; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Стил на надписите" className="grid gap-2 sm:grid-cols-2">
      {CAPTION_STYLE_LIST.map((s) => {
        const on = value === s.id;
        return (
          <button
            key={s.id} type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => onChange(s.id)}
            className={`rounded-xl border p-3 text-left transition disabled:opacity-60 ${on ? 'border-brand-yellow bg-brand-yellow/10' : 'border-cream/15 hover:border-cream/40'}`}
          >
            <span className="flex items-center gap-2">
              <span className={`grid h-5 w-5 place-items-center rounded-full border text-[11px] font-bold ${on ? 'border-brand-yellow bg-brand-yellow text-ink' : 'border-cream/30 text-cream-dim'}`}>{s.id}</span>
              <span className="font-display text-base font-bold">{s.label}</span>
            </span>
            <span className="mt-1 block text-xs text-cream-dim">{s.hint}</span>
          </button>
        );
      })}
    </div>
  );
}
