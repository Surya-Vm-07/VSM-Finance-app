/**
 * Browser dev target only; never loaded on Android.
 *
 * @sqlite.org/sqlite-wasm >= 3.53 exports `sqlite3Worker1Promiser` already
 * bound to its promise-returning v2 variant, while
 * @capgo/capacitor-fast-sql's web.js still calls `sqlite3Worker1Promiser.v2()`.
 * Both modules import the same ES module instance, so giving the exported
 * function a `.v2` that points at itself restores the shape fast-sql expects.
 *
 * This runs at runtime, so it works whatever the bundler did: `vite dev`
 * (pre-bundled or not, any cache state), `vite build` and `vite preview`.
 * The `fastSqlWebPromiserFix` transform in vite.config.ts stays as a second line.
 */
import { sqlite3Worker1Promiser } from '@sqlite.org/sqlite-wasm';

export function ensurePromiserV2(): void {
  const fn = sqlite3Worker1Promiser as unknown as { v2?: unknown };
  if (typeof fn.v2 !== 'function') fn.v2 = sqlite3Worker1Promiser;
}
