/**
 * readJson's optional size bound (src/lib/http.ts), used by the programme create/update routes:
 * an oversized body is refused with 413 and a clear message (never truncated), from the declared
 * Content-Length or while streaming; without the option every other route behaves as before.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../src/lib/http';
import { PROGRAMME_REQUEST_MAX_BYTES, PROGRAMME_TOO_LARGE_MESSAGE } from '../src/lib/programme-content';
import { longSynopsis } from './helpers/long-synopsis';

const limit = { maxBytes: PROGRAMME_REQUEST_MAX_BYTES, tooLargeMessage: PROGRAMME_TOO_LARGE_MESSAGE };
const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api/admin/shows', { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers }, duplex: 'half' } as RequestInit);
/** A body without Content-Length (chunked), as a client may stream it. */
const streamed = (text: string, chunk = 64 * 1024) => {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += chunk) controller.enqueue(bytes.slice(at, at + chunk));
      controller.close();
    },
  });
};
const tooLarge = (e: Error & { status?: number; code?: string }) =>
  e.status === 413 && e.code === 'PAYLOAD_TOO_LARGE' && e.message === PROGRAMME_TOO_LARGE_MESSAGE;

test('a long bilingual programme save is read whole and exactly', async () => {
  const content = { synopsis: { en: longSynopsis('en', 20_000).html, bn: longSynopsis('bn', 20_000).html } };
  const body = JSON.stringify({ title: 'Macbeth 2.0', titleBn: 'ম্যাকবেথ ২.০', content });
  assert.ok(new TextEncoder().encode(body).length > 60_000, 'a realistic long save (tens of KB)');
  assert.deepEqual(await readJson(post(body), limit), JSON.parse(body));
  assert.deepEqual(await readJson(post(streamed(body, 997)), limit), JSON.parse(body), 'multi-byte Bengali split across chunks decodes intact');
});

test('a body just under the bound is accepted; just over is refused with 413 and a clear message', async () => {
  const filler = (bytes: number) => JSON.stringify({ synopsis: { en: 'x'.repeat(bytes - 22) } });
  const exact = filler(PROGRAMME_REQUEST_MAX_BYTES);
  assert.equal(new TextEncoder().encode(exact).length, PROGRAMME_REQUEST_MAX_BYTES);
  assert.ok(await readJson(post(exact), limit));
  const over = filler(PROGRAMME_REQUEST_MAX_BYTES + 1);
  await assert.rejects(readJson(post(over), limit), tooLarge, 'declared Content-Length');
  await assert.rejects(readJson(post(streamed(over)), limit), tooLarge, 'streamed without Content-Length');
  await assert.rejects(readJson(post('{}', { 'content-length': String(PROGRAMME_REQUEST_MAX_BYTES + 1) }), limit), tooLarge, 'refused before reading');
});

test('invalid JSON is still a 400; without a bound readJson behaves exactly as before', async () => {
  await assert.rejects(readJson(post('{not json', {}), limit), (e: Error & { status?: number }) => e.status === 400 && /Invalid JSON/.test(e.message));
  await assert.rejects(readJson(new Request('http://localhost/x', { method: 'POST' }), limit), (e: Error & { status?: number }) => e.status === 400);
  const big = JSON.stringify({ text: 'y'.repeat(PROGRAMME_REQUEST_MAX_BYTES + 10) });
  assert.equal(((await readJson(post(big))) as { text: string }).text.length, PROGRAMME_REQUEST_MAX_BYTES + 10, 'other routes: no new limit');
  await assert.rejects(readJson(post('nope')), (e: Error & { status?: number }) => e.status === 400);
});
