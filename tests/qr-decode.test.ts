/**
 * The handover scanner's QR decoder (src/components/handover/qr-decode.ts) reads the QR codes this
 * app actually issues: real ticket tokens (32 random bytes, base64url) rendered by the same
 * qrcode library and settings as the ticket emails (src/lib/tickets.ts). @zxing/library alone
 * fails on about 1 in 13 of them on a single frame. The sample is fixed (deterministic tokens) so
 * the test is stable; measured residual on random tokens is ~0.15% per frozen frame (a live
 * camera retries on the next frame), so the bound below allows at most 1 of 300.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import QRCode from 'qrcode';
import { BinaryBitmap, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from '../src/components/handover/zxing';
import { decodeLuminance, luminanceOf } from '../src/components/handover/qr-decode';

const require = createRequire(import.meta.url);
const { PNG } = require(require.resolve('pngjs', { paths: [require.resolve('qrcode')] })) as { PNG: { sync: { read(b: Buffer): { width: number; height: number; data: Buffer } } } };

async function render(text: string, width = 480) {
  const png = PNG.sync.read(await QRCode.toBuffer(text, { width, margin: 1 }));
  return { lum: luminanceOf(new Uint8ClampedArray(png.data), png.width, png.height), width: png.width, height: png.height };
}
const plainZxing = (lum: Uint8ClampedArray, w: number, h: number) => {
  try { return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum, w, h)))).getText(); } catch { return null; }
};

test('reads ticket-format QR codes from a single frame, including those plain zxing misreads', async () => {
  let plainFailures = 0;
  const failures: number[] = [];
  for (let i = 0; i < 300; i += 1) {
    const token = createHash('sha256').update(`handover-qr-sample-${i}`).digest('base64url');
    const { lum, width, height } = await render(token, i % 2 ? 480 : 200);
    if (plainZxing(lum, width, height) !== token) plainFailures += 1;
    const read = decodeLuminance(lum, width, height);
    assert.ok(read === null || read === token, `token #${i} must never decode to a different value`);
    if (read !== token) failures.push(i);
  }
  assert.ok(plainFailures >= 10, `the sample includes codes plain zxing cannot read (${plainFailures})`);
  assert.ok(failures.length <= 1, `unread on a single frame: ${failures.join(', ')}`);
});

test('a code inside a larger camera-like frame (offset, grey background) is read', async () => {
  const token = randomBytes(32).toString('base64url');
  const { lum, width } = await render(token, 300);
  const W = 640, H = 480, frame = new Uint8ClampedArray(W * H).fill(170);
  for (let y = 0; y < width; y += 1) frame.set(lum.subarray(y * width, (y + 1) * width), (90 + y) * W + 200);
  assert.equal(decodeLuminance(frame, W, H), token);
});

test('no code in the frame → null (never a guess)', () => {
  const W = 320, H = 240, noise = new Uint8ClampedArray(W * H);
  for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 7919) % 251;
  assert.equal(decodeLuminance(noise, W, H), null);
  assert.equal(decodeLuminance(new Uint8ClampedArray(W * H).fill(255), W, H), null);
});
