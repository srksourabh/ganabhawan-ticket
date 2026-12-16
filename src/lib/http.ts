import { AppError } from './errors';

const SESSION_COOKIE = 'festival_session';
const MAX_AGE = 12 * 60 * 60; // 12 hours in seconds

/**
 * Successful authenticated JSON (admin, scanner, handover, account data) is never stored by the
 * browser, a service worker or any shared cache. Public cacheable routes set their own headers.
 * Error bodies (no customer data) keep the default: with no-store, Chrome reads a response body
 * only as the page consumes it, and several callers ignore the body of a 401.
 */
const PRIVATE = { 'Cache-Control': 'private, no-store' };

export function jsonOk(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: PRIVATE });
}

export function jsonError(error: unknown): Response {
  if (error instanceof AppError) {
    return Response.json({ error: error.message, code: error.code, ...(error.productId ? { productId: error.productId } : {}) }, { status: error.status });
  }
  console.error('[unhandled]', error);
  return Response.json({ error: 'Something went wrong while processing your request. Please try again.', code: 'INTERNAL_ERROR' }, { status: 500 });
}

/**
 * The request's JSON body. With `maxBytes`, a larger body is refused with 413 and
 * `tooLargeMessage` (checked from Content-Length first, then while reading, so an oversized
 * body is never buffered whole); nothing is truncated. Without it, unchanged behaviour.
 */
export async function readJson<T = unknown>(request: Request, limit?: { maxBytes: number; tooLargeMessage: string }): Promise<T> {
  if (!limit) {
    try {
      return await request.json() as T;
    } catch {
      throw new AppError(400, 'Invalid JSON body.');
    }
  }
  const tooLarge = () => new AppError(413, limit.tooLargeMessage, 'PAYLOAD_TOO_LARGE');
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit.maxBytes) throw tooLarge();
  if (!request.body) throw new AppError(400, 'Invalid JSON body.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit.maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    throw new AppError(400, 'Invalid JSON body.');
  }
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    '0.0.0.0'
  );
}

function cookieFlags(maxAge: number): string {
  const secure = (process.env.APP_URL ?? '').startsWith('https://') ? '; Secure' : '';
  return `HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

export function setSessionCookie(response: Response, sessionToken: string): Response {
  response.headers.append('Set-Cookie', `${SESSION_COOKIE}=${sessionToken}; ${cookieFlags(MAX_AGE)}`);
  return response;
}

export function clearSessionCookie(response: Response): Response {
  response.headers.append('Set-Cookie', `${SESSION_COOKIE}=; ${cookieFlags(0)}`);
  return response;
}
