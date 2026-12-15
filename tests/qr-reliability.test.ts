/**
 * QR reliability under conditions a phone camera meets at the desk and the door (doc 15 / 13 §10):
 * small codes, low contrast, dim and over-exposed screens, glare, sensor noise, rotation and the
 * printed rehearsal card. Simulated frames only — this is NOT a real-device test; the manual
 * checklist for Android Chrome and iPhone Safari is in 14-REAL-DEVICE-REHEARSAL-GUIDE.md.
 * Rule under test: a frame decodes to the exact token or to nothing — never to another value.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import QRCode from 'qrcode';
import { decodeLuminance, luminanceOf } from '../src/components/handover/qr-decode';

const require = createRequire(import.meta.url);
const { PNG } = require(require.resolve('pngjs', { paths: [require.resolve('qrcode')] })) as { PNG: { sync: { read(b: Buffer): { width: number; height: number; data: Buffer } } } };
const SAMPLE = 40;
const tokenOf = (i: number) => createHash('sha256').update(`reliability-${i}`).digest('base64url');

async function frame(token: string, width: number, margin = 1) {
  const png = PNG.sync.read(await QRCode.toBuffer(token, { width, margin }));
  return { lum: luminanceOf(new Uint8ClampedArray(png.data), png.width, png.height), w: png.width, h: png.height };
}
type Frame = Awaited<ReturnType<typeof frame>>;
const map = (f: Frame, fn: (v: number, x: number, y: number) => number): Frame => {
  const out = new Uint8ClampedArray(f.lum.length);
  for (let y = 0; y < f.h; y += 1) for (let x = 0; x < f.w; x += 1) out[y * f.w + x] = fn(f.lum[y * f.w + x], x, y);
  return { ...f, lum: out };
};
const rotate90 = (f: Frame): Frame => {
  const out = new Uint8ClampedArray(f.lum.length);
  for (let y = 0; y < f.h; y += 1) for (let x = 0; x < f.w; x += 1) out[x * f.h + (f.h - 1 - y)] = f.lum[y * f.w + x];
  return { lum: out, w: f.h, h: f.w };
};
let seed = 1;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

async function rate(name: string, make: (token: string) => Promise<Frame>, minimum: number) {
  const unread: number[] = [];
  for (let i = 0; i < SAMPLE; i += 1) {
    const token = tokenOf(i);
    const f = await make(token);
    const read = decodeLuminance(f.lum, f.w, f.h);
    assert.ok(read === null || read === token, `${name}: #${i} decoded to a different value`);
    if (read !== token) unread.push(i);
  }
  const ok = SAMPLE - unread.length;
  assert.ok(ok >= minimum, `${name}: ${ok}/${SAMPLE} read on a single frame (unread ${unread.join(',')})`);
  return ok;
}

test('app sizes: ticket page 480 px, email 400 px, PDF 200 px', async () => {
  await rate('480', (t) => frame(t, 480), SAMPLE - 1);
  await rate('400/m2', (t) => frame(t, 400, 2), SAMPLE - 1);
  await rate('200', (t) => frame(t, 200), SAMPLE - 1);
});

test('small on screen: about 2 pixels per module (phone held far away / tiny print)', async () => {
  await rate('small', (t) => frame(t, 90), SAMPLE - 2);
});

test('low contrast, dim screen and over-exposure', async () => {
  await rate('low contrast', async (t) => map(await frame(t, 300), (v) => (v < 128 ? 95 : 175)), SAMPLE - 1);
  await rate('dim', async (t) => map(await frame(t, 300), (v) => v * 0.3), SAMPLE - 1);
  await rate('over-exposed', async (t) => map(await frame(t, 300), (v) => Math.min(255, v * 0.45 + 140)), SAMPLE - 1);
});

test('glare gradient and sensor noise', async () => {
  await rate('glare', async (t) => map(await frame(t, 300), (v, x) => Math.min(255, v + (x / 300) * 110)), SAMPLE - 1);
  seed = 7;
  await rate('noise', async (t) => map(await frame(t, 300), (v) => Math.max(0, Math.min(255, v + (rand() - 0.5) * 90))), SAMPLE - 1);
});

test('rotated 90° (phone or ticket turned)', async () => {
  await rate('rotated', async (t) => rotate90(await frame(t, 300)), SAMPLE - 1);
});

test('the rehearsal card layout: QR with a solid label band close above it', async () => {
  await rate('card', async (t) => {
    const q = await frame(t, 300);
    const W = 420, H = 480, out = new Uint8ClampedArray(W * H).fill(255);
    for (let y = 0; y < 40; y += 1) out.fill(60, y * W, y * W + W); // red label band (dark in luminance)
    for (let y = 0; y < q.h; y += 1) out.set(q.lum.subarray(y * q.w, (y + 1) * q.w), (64 + y) * W + 60);
    return { lum: out, w: W, h: H };
  }, SAMPLE - 1);
});
