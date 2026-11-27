import { useId } from 'react';

export default function Stepper({ label, value, onChange, max = 9999 }: { label: string; value: number; onChange: (n: number) => void; max?: number }) {
  const id = useId();
  const set = (n: number) => onChange(Math.min(max, Math.max(0, Math.round(Number.isFinite(n) ? n : 0))));
  const btn = 'grid h-10 w-10 shrink-0 place-items-center text-lg font-semibold text-cream-dim transition hover:bg-cream/10 hover:text-brand-yellow disabled:opacity-30';
  return (
    <div>
      <label htmlFor={id} className="eyebrow mb-1 block">{label}</label>
      <div className="flex overflow-hidden rounded-xl border border-cream/20 bg-ink-800">
        <button type="button" className={btn} onClick={() => set(value - 1)} disabled={value <= 0} aria-label={`Намали: ${label}`}>{'−'}</button>
        <input
          id={id} type="number" inputMode="numeric" min={0} max={max} value={value}
          onChange={(e) => set(e.target.value === '' ? 0 : Number(e.target.value))}
          onFocus={(e) => e.currentTarget.select()}
          className="tabular w-full min-w-0 border-x border-cream/10 bg-transparent text-center text-sm font-semibold text-cream [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <button type="button" className={btn} onClick={() => set(value + 1)} aria-label={`Увеличи: ${label}`}>+</button>
      </div>
    </div>
  );
}
