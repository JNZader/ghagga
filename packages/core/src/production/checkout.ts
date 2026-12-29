/**
 * Hardened checkout reads for production scanners.
 *
 * A path from the diff is untrusted. The reader rejects escapes, follows
 * the real path only when it stays inside the checkout, and accepts only a
 * regular file under a size cap.
 */

import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

const MAX_CHECKOUT_BYTES = 512_000;

export function readCheckoutFile(repoDir: string, relativePath: string): string | undefined {
  if (
    !relativePath ||
    relativePath.includes('\0') ||
    relativePath.startsWith('/') ||
    relativePath.split(/[\\/]/).includes('..')
  ) {
    return undefined;
  }
  try {
    const root = realpathSync(repoDir);
    const candidate = resolve(root, relativePath);
    const link = lstatSync(candidate);
    if (!link.isFile() && !link.isSymbolicLink()) return undefined;
    const real = realpathSync(candidate);
    if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) return undefined;
    const info = statSync(real);
    if (!info.isFile() || info.size > MAX_CHECKOUT_BYTES) return undefined;
    return readFileSync(real, 'utf8');
  } catch {
    return undefined;
  }
}
