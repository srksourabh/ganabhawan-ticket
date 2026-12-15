/**
 * The QR decoder loads and works under native Node.js ES-module loading (what `npm test` and CI use),
 * with the real @zxing/library — no mocks. Regression for CI on Node 22:
 *   SyntaxError: The requested module '@zxing/library' does not provide an export named 'BinaryBitmap'
 * Node 22 cannot see the library's CommonJS named exports (see src/components/handover/zxing.ts), so
 * a plain named import made this whole file (and every test importing the decoder) fail to load.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import QRCode from 'qrcode';
import * as zxing from '../src/components/handover/zxing';
import { decodeLuminance, luminanceOf } from '../src/components/handover/qr-decode';

const require = createRequire(import.meta.url);
const { PNG } = require(require.resolve('pngjs', { paths: [require.resolve('qrcode')] })) as { PNG: { sync: { read(b: Buffer): { width: number; height: number; data: Buffer } } } };
const commonJs = require('@zxing/library') as Record<string, unknown>;

test('every ZXing class the decoder needs is available at runtime and is the library’s own class', () => {
  const names = ['BinaryBitmap', 'ChecksumException', 'FormatException', 'HybridBinarizer', 'NotFoundException', 'QRCodeReader', 'RGBLuminanceSource'] as const;
  for (const name of names) {
    assert.equal(typeof zxing[name], 'function', `${name} is a class`);
    assert.equal(zxing[name], commonJs[name], `${name} is the library's class itself, not a copy`);
  }
});

test('the decoder reads a valid ticket QR image', async () => {
  const token = 'Zx8m2Q-runtime-import-regression-token_0123456789ab';
  const png = PNG.sync.read(await QRCode.toBuffer(token, { width: 320, margin: 1 }));
  assert.equal(decodeLuminance(luminanceOf(new Uint8ClampedArray(png.data), png.width, png.height), png.width, png.height), token);
});

test('an image without a QR code gives null (ZXing’s own exceptions are recognised, nothing thrown)', () => {
  const w = 240, h = 240;
  const noise = new Uint8ClampedArray(w * h);
  for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 7919) % 251;
  assert.equal(decodeLuminance(new Uint8ClampedArray(w * h).fill(255), w, h), null);
  assert.equal(decodeLuminance(noise, w, h), null);
});
