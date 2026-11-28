import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Loads data and, while `shouldPoll(data)` is true, refreshes it quietly every `ms` milliseconds
 * (no loading flash, errors of background refreshes are ignored).
 */
export function usePolled<T>(fn: () => Promise<T>, deps: unknown[], shouldPoll: (d: T) => boolean, ms = 10000) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const alive = useRef(true);
  const seq = useRef(0);

  const load = useCallback(async (silent: boolean) => {
    const mine = ++seq.current;
    if (!silent) { setLoading(true); setError(null); }
    try {
      const d = await fnRef.current();
      if (alive.current && mine === seq.current) { setData(d); setError(null); }
    } catch (e) {
      if (alive.current && mine === seq.current && !silent) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current && mine === seq.current && !silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    setData(undefined);
    void load(false);
    return () => { alive.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const active = data !== undefined && shouldPoll(data);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => { void load(true); }, ms);
    return () => clearInterval(t);
  }, [active, ms, load]);

  return { data, setData, error, loading, reload: () => load(false), refresh: () => load(true), polling: active };
}
