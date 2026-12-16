/** Display helpers shared by the scanner (/gate) and the admin handover screens. Client-safe. */

/** Zone names as the hall uses them on the physical tickets. */
export const ZONE_LABEL: Record<string, string> = { Premier: 'Front Block', Superior: 'Second Block', Balcony: 'First Floor' };
export const zoneName = (zone: string | null | undefined) => (zone ? ZONE_LABEL[zone] ?? zone : '');

/** India Standard Time, as staff read it (e.g. "19 Dec 2026, 6:00 pm"). */
export function ist(value: string | null | undefined, withSeconds = false) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}),
  });
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export const HANDOVER_DISABLED_TEXT = 'Physical ticket collection is currently closed. Please contact the administrator.';
export const CONNECTION_INTERRUPTED_TEXT =
  'Connection interrupted. Handover status could not be confirmed. Please check the dashboard or retry before handing over additional tickets.';

export const EVENT_LABEL: Record<string, string> = {
  QR_SCAN_SUCCESS: 'QR scanned', QR_SCAN_INVALID: 'Invalid QR', QR_SCAN_DUPLICATE: 'Already scanned',
  EMAIL_LOOKUP_SUCCESS: 'Email lookup', EMAIL_LOOKUP_NO_RESULT: 'Email: no result', EMAIL_LOOKUP_AMBIGUOUS: 'Email: ambiguous',
  HANDOVER_SUCCESS: 'Handed over', HANDOVER_DUPLICATE_BLOCKED: 'Duplicate blocked', HANDOVER_FAILED: 'Handover failed', HANDOVER_INELIGIBLE: 'Not eligible',
  SCANNER_ENABLED: 'Scanner enabled', SCANNER_DISABLED: 'Scanner disabled', SALES_OPENED: 'Sales opened', SALES_CLOSED: 'Sales closed',
};

/** Status is never shown by colour alone: every badge has an icon and words. */
export const STATUS_BADGE: Record<string, { icon: string; label: string; tone: 'ok' | 'warn' | 'bad' | 'info' }> = {
  SUCCESS: { icon: '✓', label: 'Success', tone: 'ok' },
  BLOCKED: { icon: '⊘', label: 'Blocked', tone: 'warn' },
  FAILED: { icon: '✕', label: 'Failed', tone: 'bad' },
  INFO: { icon: 'ℹ', label: 'Info', tone: 'info' },
};

export type ApiResult<T> =
  | { ok: true; status: number; body: T }
  | { ok: false; status: number; body: { error?: string; code?: string } & Partial<T>; network?: false }
  | { ok: false; status: 0; body: { error?: string; code?: string }; network: true; aborted?: boolean };

/**
 * JSON request with a timeout. A network failure or timeout is reported as `network: true`
 * (the server may or may not have acted), never as a refusal. `signal` lets the caller cancel
 * (a superseded refresh, an unmounted panel): that result has `aborted: true` and must be ignored.
 */
export async function api<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<ApiResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 20000);
  const outer = init.signal;
  const forward = () => controller.abort();
  if (outer) { if (outer.aborted) controller.abort(); else outer.addEventListener('abort', forward, { once: true }); }
  try {
    const res = await fetch(url, {
      ...init,
      cache: 'no-store',
      signal: controller.signal,
      headers: init.body ? { 'Content-Type': 'application/json', ...(init.headers ?? {}) } : init.headers,
    });
    const body = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, status: res.status, body: body as T } : { ok: false, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: {}, network: true, aborted: Boolean(outer?.aborted) };
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', forward);
  }
}
