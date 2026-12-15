import * as ZXing from '@zxing/library';

/**
 * The @zxing/library classes the handover scanner uses, loaded so that they work everywhere the
 * decoder runs: browser bundles (Next.js/Turbopack, Vite/vinext for Cloudflare Workers) and native
 * Node.js (the tests, on every Node version the project supports: package.json "engines" >=22, CI 22).
 *
 * Why this module exists. @zxing/library 0.23 (the latest release) has no "exports" map; it ships
 * a CommonJS build ("main") and an ES-module build ("module"):
 *   - Bundlers read "module": every class is a real named export, imported statically below, so the
 *     unused parts of the library are still tree-shaken out of the scanner bundle.
 *   - Native Node ignores "module" and loads the CommonJS build. An ES module importing CommonJS
 *     only gets the named exports Node's static analysis can find. The library defines its core
 *     classes as getters (`get: function () { return __importDefault(m).default; }`) that Node 22's
 *     cjs-module-lexer does not detect (14 names found; BinaryBitmap, QRCodeReader … missing);
 *     Node 24 detects all 119. `import { BinaryBitmap } from '@zxing/library'` therefore fails on
 *     Node 22: "does not provide an export named 'BinaryBitmap'".
 * So each class is the named export when there is one (always, in bundles), and otherwise is read
 * from the CommonJS build through Node's own `createRequire` — the same module instance Node already
 * loaded for the import above. Nothing is copied, wrapped or mocked; a missing class fails at import.
 * The fallback uses `process.getBuiltinModule` (a runtime call, Node ≥22.3), which bundlers do not
 * try to resolve, and it never runs in a bundle because the named exports are present there.
 */
type ZXingLibrary = typeof ZXing;
const NEEDED = ['BinaryBitmap', 'ChecksumException', 'FormatException', 'HybridBinarizer', 'NotFoundException', 'QRCodeReader', 'RGBLuminanceSource'] as const;

function isZXingLibrary(value: unknown): value is ZXingLibrary {
  if (typeof value !== 'object' || value === null) return false;
  return NEEDED.every((name) => typeof Reflect.get(value, name) === 'function');
}

let commonJsBuild: ZXingLibrary | undefined;
function fromCommonJsBuild(): ZXingLibrary | undefined {
  if (commonJsBuild) return commonJsBuild;
  const nodeModule = globalThis.process?.getBuiltinModule?.('node:module');
  if (!nodeModule) return undefined;
  const loaded: unknown = nodeModule.createRequire(import.meta.url)('@zxing/library');
  commonJsBuild = isZXingLibrary(loaded) ? loaded : undefined;
  return commonJsBuild;
}

function resolve<K extends (typeof NEEDED)[number]>(name: K, named: ZXingLibrary[K] | undefined): ZXingLibrary[K] {
  const value = named ?? fromCommonJsBuild()?.[name];
  if (value === undefined) throw new Error(`@zxing/library does not provide ${name} in this environment.`);
  return value;
}

export const BinaryBitmap = resolve('BinaryBitmap', ZXing.BinaryBitmap);
export const ChecksumException = resolve('ChecksumException', ZXing.ChecksumException);
export const FormatException = resolve('FormatException', ZXing.FormatException);
export const HybridBinarizer = resolve('HybridBinarizer', ZXing.HybridBinarizer);
export const NotFoundException = resolve('NotFoundException', ZXing.NotFoundException);
export const QRCodeReader = resolve('QRCodeReader', ZXing.QRCodeReader);
export const RGBLuminanceSource = resolve('RGBLuminanceSource', ZXing.RGBLuminanceSource);
