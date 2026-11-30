// "Start now": asks the Vercel function to dispatch the montage workflow right away instead of waiting for the 5 minute cron.
import { DEMO_MODE, supabase } from '../lib/supabase';

export interface Notice { id: number; text: string; tone: 'ok' | 'error' }

let seq = 0;
let current: Notice | null = null;
const listeners = new Set<() => void>();

/** Small global toast, shown by <Toaster /> in the layout. */
export function notify(text: string, tone: Notice['tone'] = 'ok'): void {
  current = { id: ++seq, text, tone };
  listeners.forEach((l) => l());
}
export function clearNotice(): void { current = null; listeners.forEach((l) => l()); }
export const subscribeNotice = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const getNotice = (): Notice | null => current;

export interface StartResult { ok: boolean; skipped?: boolean; message?: string }

/** Never throws. In demo mode it does nothing. Shows a toast with the outcome. */
export async function startNow(fetchImpl: typeof fetch = fetch): Promise<StartResult> {
  if (DEMO_MODE || !supabase) return { ok: true, skipped: true };
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) { const m = 'Влез отново, за да пуснеш обработката.'; notify(m, 'error'); return { ok: false, message: m }; }
    const r = await fetchImpl('/api/dispatch', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    let body: { ok?: boolean; dispatched?: boolean; message?: string; error?: string } = {};
    try { body = await r.json(); } catch { /* not JSON: a 404 on a host without the function */ }
    if (r.ok && body.ok) {
      const m = body.dispatched === false ? body.message ?? 'Обработката вече върви.' : 'Обработката тръгна';
      notify(m, 'ok');
      return { ok: true, message: m };
    }
    const m = body.error ?? (r.status === 404 ? 'Бързото пускане не е настроено на този адрес. Обработката ще започне до 5 минути.' : `Не успях да пусна обработката (${r.status}). Тя ще започне до 5 минути.`);
    notify(m, 'error');
    return { ok: false, message: m };
  } catch {
    const m = 'Няма връзка с услугата за пускане. Обработката ще започне до 5 минути.';
    notify(m, 'error');
    return { ok: false, message: m };
  }
}
