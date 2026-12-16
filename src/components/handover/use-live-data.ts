'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './format';

export interface LiveData<T> {
  /** The last successfully loaded value (kept when a later refresh fails). */
  data: T | null;
  /** Why the latest load failed ('' after a success). */
  error: string;
  /** `data` is from an earlier load because the latest one failed. */
  stale: boolean;
  /** When `data` was loaded (ISO). */
  loadedAt: string | null;
  loading: boolean;
  /** Load now (cancels a load in progress). */
  refresh: () => void;
}

/** Failures worth one quick retry for a READ: lost connection, gateway or temporarily unavailable. */
const RETRYABLE = new Set([0, 502, 503, 504]);
const RETRY_DELAY_MS = 2000;

/**
 * A read-only JSON resource that stays current without piling up requests:
 * - at most ONE request in flight; an interval tick while one is running is skipped;
 * - a newer load (refresh, new URL, unmount) aborts the older one and its answer is discarded;
 * - refreshes only while the page is visible, and immediately on becoming visible if due;
 * - one bounded retry for a read that failed with a connection/503-type error, then it waits for
 *   the next tick;
 * - a failed refresh keeps the last good data and marks it stale (never replaced by zeros).
 * `url = null` pauses it. Never use for writes.
 */
export function useLiveData<T>(url: string | null, opts: { intervalMs?: number; timeoutMs?: number; auto?: boolean } = {}): LiveData<T> {
  const { intervalMs = 30000, timeoutMs, auto = true } = opts;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const current = useRef<AbortController | null>(null);
  const lastAttempt = useRef(0);

  const load = useCallback(async () => {
    if (!url) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    lastAttempt.current = Date.now();
    setLoading(true);
    let res = await api<T>(url, { signal: controller.signal, timeoutMs });
    if (!res.ok && RETRYABLE.has(res.status) && !controller.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS + Math.random() * 500));
      if (!controller.signal.aborted) res = await api<T>(url, { signal: controller.signal, timeoutMs });
    }
    if (controller.signal.aborted || current.current !== controller) return; // superseded: discard
    current.current = null;
    setLoading(false);
    if (res.ok) {
      setData(res.body);
      setError('');
      setLoadedAt(new Date().toISOString());
    } else {
      setError('network' in res && res.network
        ? 'Connection interrupted or the server took too long to answer.'
        : res.body.error || `The server could not answer (HTTP ${res.status}).`);
    }
  }, [url, timeoutMs]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    return () => { current.current?.abort(); current.current = null; };
  }, [load]);

  useEffect(() => {
    if (!auto || !url) return;
    const due = () => document.visibilityState === 'visible' && !current.current && Date.now() - lastAttempt.current >= intervalMs - 250;
    const id = setInterval(() => { if (due()) void load(); }, intervalMs);
    const onVisible = () => { if (due()) void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, [auto, url, intervalMs, load]);

  return { data, error, stale: Boolean(error) && data !== null, loadedAt, loading, refresh: () => { void load(); } };
}
