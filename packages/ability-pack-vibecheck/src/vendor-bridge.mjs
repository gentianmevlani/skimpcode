/**
 * Safe ESM Bridge to the vendored `@wholestack/vibecheck` engine (`vendor/@wholestack/vibecheck/index.mjs`)
 * with zero-hang iCloud dataless stub detection and automatic pure-Node stdlib fallback.
 *
 * NEVER imports `vendor/@wholestack/vibecheck/index.mjs` when `statSync().blocks === 0` (evicted iCloud
 * dataless stub) or when absent (e.g., standalone npm tarball). Never modifies any file under `vendor/`.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDatalessFile } from './repo-walk.mjs';
import * as stdlibFallback from './vendor-fallback.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const VENDOR_VIBECHECK_PATH = resolve(HERE, '../../../vendor/@wholestack/vibecheck/index.mjs');

let cachedPromise = null;
let cachedMode = null;

/**
 * Inspects whether `vendor/@wholestack/vibecheck/index.mjs` is present and physically materialized on disk.
 */
export function probeVendoredVibecheckStatus(vendorPath = VENDOR_VIBECHECK_PATH) {
  if (!existsSync(vendorPath)) {
    return { available: false, reason: 'missing', mode: 'stdlib-fallback' };
  }
  let st;
  try {
    st = statSync(vendorPath);
  } catch {
    return { available: false, reason: 'unreadable', mode: 'stdlib-fallback' };
  }
  if (isDatalessFile(st) || st.size === 0) {
    return { available: false, reason: 'dataless_or_empty', mode: 'stdlib-fallback' };
  }
  return { available: true, reason: 'materialized', mode: 'vendored' };
}

/**
 * Returns the active VibeCheck engine module (`vendored` when materialized, else `stdlib-fallback`),
 * tagging the returned facade with `vendorEngineMode` and `vendorFallbackReason`.
 */
export async function getVibecheckVendor() {
  if (!cachedPromise) {
    cachedPromise = (async () => {
      const probe = probeVendoredVibecheckStatus(VENDOR_VIBECHECK_PATH);
      if (!probe.available) {
        cachedMode = 'stdlib-fallback';
        return {
          ...stdlibFallback,
          vendorEngineMode: 'stdlib-fallback',
          vendorFallbackReason: probe.reason,
        };
      }

      try {
        // Bundled TypeScript's `isFileSystemCaseSensitive()` reads global `__filename`.
        if (typeof globalThis.__filename !== 'string') {
          globalThis.__filename = VENDOR_VIBECHECK_PATH;
        }
        if (typeof globalThis.__dirname !== 'string') {
          globalThis.__dirname = dirname(VENDOR_VIBECHECK_PATH);
        }
        const mod = await import(pathToFileURL(VENDOR_VIBECHECK_PATH).href);
        if (typeof mod?.buildCodeGraph === 'function' && typeof mod?.scanRepository === 'function') {
          cachedMode = 'vendored';
          return {
            ...mod,
            vendorEngineMode: 'vendored',
            vendorFallbackReason: null,
          };
        }
      } catch {
        // Fall through to pure-Node stdlib fallback
      }

      cachedMode = 'stdlib-fallback';
      return {
        ...stdlibFallback,
        vendorEngineMode: 'stdlib-fallback',
        vendorFallbackReason: 'import_failed',
      };
    })();
  }
  return cachedPromise;
}

export function getLoadedVendorEngineMode() {
  return cachedMode || probeVendoredVibecheckStatus(VENDOR_VIBECHECK_PATH).mode;
}
