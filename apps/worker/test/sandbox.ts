// nowrite for the worker's tests: built from apps/worker/sandbox/nowrite.c with the system's C compiler into a fresh
// folder. CI's check job installs one; without a compiler the tests that need it fail under CI and skip elsewhere.
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function buildSandbox(): string | null {
  const out = mkdtempSync(join(tmpdir(), 'philobiblos-nowrite-'));
  try {
    execFileSync(fileURLToPath(new URL('../sandbox/build.sh', import.meta.url)), [out], { stdio: ['ignore', 'ignore', 'pipe'] });
    return join(out, 'nowrite');
  } catch (e) {
    if (process.env.CI) throw new Error(`nowrite could not be built (a C compiler is needed): ${(e as Error).message}`, { cause: e });
    return null;
  }
}
