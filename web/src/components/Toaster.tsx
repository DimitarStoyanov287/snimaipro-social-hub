import { useEffect, useSyncExternalStore } from 'react';
import { clearNotice, getNotice, subscribeNotice } from '../data/dispatch';

/** One global toast, polite live region, closes itself. */
export default function Toaster() {
  const n = useSyncExternalStore(subscribeNotice, getNotice, getNotice);
  useEffect(() => {
    if (!n) return;
    const t = setTimeout(clearNotice, n.tone === 'error' ? 7000 : 3500);
    return () => clearTimeout(t);
  }, [n]);
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-40 z-[60] mx-auto max-w-md lg:bottom-20" role="status" aria-live="polite">
      {n && (
        <div
          key={n.id} data-testid="dispatch-toast"
          className={`pointer-events-auto rounded-xl border bg-ink-800 px-4 py-3 text-center text-sm shadow-2xl animate-rise ${n.tone === 'error' ? 'border-brand-red/60 text-down' : 'border-brand-yellow/50 text-cream'}`}
        >
          {n.text}
        </div>
      )}
    </div>
  );
}
