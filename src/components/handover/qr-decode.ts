import { BinaryBitmap, ChecksumException, FormatException, HybridBinarizer, NotFoundException, QRCodeReader, RGBLuminanceSource } from '@zxing/library';

/**
 * QR decoding for the handover scanner (pure: no DOM, testable in Node).
 *
 * @zxing/library 0.23 fails to decode roughly 1 in 13 of the ticket QR codes this app issues
 * (qrcode 1.5, verified against zxing-cpp, which reads all of them): its detector mis-reads some
 * symbols in one orientation but reads them when the image is rotated. Each frame is therefore
 * tried at 0°, 90°, 180° and 270°, then again at half size, until one attempt decodes (measured:
 * about 1 in 400 codes still fails on a single frozen frame; a live camera retries every frame).
 * Wrong readings are not possible: a QR decode either passes Reed-Solomon error correction or fails.
 */
export function decodeLuminance(lum: Uint8ClampedArray, width: number, height: number): string | null {
  return attempt(lum, width, height) ?? (Math.min(width, height) >= 200 ? attempt(...halve(lum, width, height)) : null);
}

function attempt(lum: Uint8ClampedArray, width: number, height: number): string | null {
  const reader = new QRCodeReader();
  for (const angle of [0, 90, 180, 270] as const) {
    const [data, w, h] = rotate(lum, width, height, angle);
    try {
      return reader.decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(data, w, h)))).getText();
    } catch (error) {
      if (!(error instanceof NotFoundException || error instanceof ChecksumException || error instanceof FormatException)) throw error;
    } finally {
      reader.reset();
    }
  }
  return null;
}

/** Luminance of RGBA pixels (canvas ImageData), Rec. 601 weights. */
export function luminanceOf(rgba: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) out[i] = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000;
  return out;
}

function halve(src: Uint8ClampedArray, w: number, h: number): [Uint8ClampedArray, number, number] {
  const W = w >> 1, H = h >> 1, out = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = 2 * y * w + 2 * x;
      out[y * W + x] = (src[i] + src[i + 1] + src[i + w] + src[i + w + 1]) >> 2;
    }
  }
  return [out, W, H];
}

function rotate(src: Uint8ClampedArray, w: number, h: number, angle: 0 | 90 | 180 | 270): [Uint8ClampedArray, number, number] {
  if (angle === 0) return [src, w, h];
  const out = new Uint8ClampedArray(w * h);
  if (angle === 180) {
    for (let i = 0; i < src.length; i += 1) out[src.length - 1 - i] = src[i];
    return [out, w, h];
  }
  // 90° / 270°: the result is h wide and w high.
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const v = src[y * w + x];
      if (angle === 90) out[x * h + (h - 1 - y)] = v;
      else out[(w - 1 - x) * h + y] = v;
    }
  }
  return [out, h, w];
}
