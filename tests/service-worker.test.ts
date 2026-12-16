/**
 * public/sw.js routing: authenticated API calls (admin, scanner, handover) never pass through the
 * service worker (so the page's abort/timeout and no-store headers apply as sent) and nothing under
 * the network-only paths is ever written to the cache; static assets are still cached and offline
 * navigations still get the offline page. The worker stays enabled.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

type FetchEvent = { request: { url: string; method: string; mode: string }; respondWith: (r: Promise<Response> | Response) => void };

function loadWorker(network: (req: unknown) => Promise<Response>) {
  const listeners: Record<string, (e: FetchEvent) => void> = {};
  const puts: string[] = [];
  const cache = { match: async () => undefined, put: async (req: { url: string }) => { puts.push(req.url); }, addAll: async () => undefined };
  const sandbox = {
    self: { addEventListener: (type: string, fn: (e: FetchEvent) => void) => { listeners[type] = fn; }, location: { origin: 'https://festival.test' }, skipWaiting: () => undefined, clients: { claim: async () => undefined } },
    caches: { open: async () => cache, match: async () => undefined, keys: async () => [], delete: async () => true },
    fetch: network, Response, URL, Promise,
  };
  vm.runInNewContext(readFileSync(join(import.meta.dirname, '..', 'public', 'sw.js'), 'utf8'), sandbox);
  return {
    dispatch(url: string, mode = 'cors', method = 'GET') {
      let responded: Promise<Response> | Response | null = null;
      listeners.fetch({ request: { url, method, mode }, respondWith: (r) => { responded = r; } });
      return responded as Promise<Response> | Response | null;
    },
    puts,
  };
}

test('admin, scanner and handover API requests bypass the service worker entirely', () => {
  let networkCalls = 0;
  const sw = loadWorker(async () => { networkCalls += 1; return new Response('{}'); });
  for (const path of ['/api/admin/scanner', '/api/handover/summary', '/api/handover/events?page=1', '/api/admin/handover-logs/register', '/api/admin/festival', '/api/cart']) {
    assert.equal(sw.dispatch(`https://festival.test${path}`), null, path);
  }
  assert.equal(networkCalls, 0, 'the worker made no request of its own');
  assert.deepEqual(sw.puts, []);
});

test('a network-only page navigation goes to the network, with the offline page as fallback, never cached', async () => {
  const sw = loadWorker(async () => { throw new TypeError('offline'); });
  const r = await sw.dispatch('https://festival.test/admin', 'navigate');
  assert.ok(r);
  assert.match(await (r as Response).text(), /You're offline/);
  assert.deepEqual(sw.puts, []);
});

test('static assets are still cached (the worker is not disabled)', async () => {
  const sw = loadWorker(async () => new Response('body{}', { status: 200 }));
  const r = await sw.dispatch('https://festival.test/_next/static/app.css', 'no-cors');
  assert.ok(r);
  await r;
  assert.deepEqual(sw.puts, ['https://festival.test/_next/static/app.css']);
});
