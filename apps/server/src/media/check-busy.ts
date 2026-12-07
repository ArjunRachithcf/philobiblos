// `philobiblos media-check` and the server's hold (gate round 5): the command runs in its own process, outside the
// server's queue and its hold between owners (media/client.ts), so it starts only when no job of the server's is
// waiting, running, or recent enough that its child may still run: none in in/ written within a video's whole hold.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { HOLD_MARGIN_MS, JOB_ID, dirs, jobTimeoutMs } from '@philobiblos/contracts/media';

/** How recently another job was written for media-check to wait: the longest a child may run, and the margin. */
export const MEDIA_CHECK_QUIET_MS = jobTimeoutMs('video.frames') + HOLD_MARGIN_MS;

/** Null when media-check may run now; otherwise why not. A folder that cannot be read counts as busy. */
export function mediaCheckBusy(workDir: string, now = Date.now()): string | null {
  let names: string[];
  try { names = readdirSync(dirs(workDir).in); } catch (e) {
    // No folder: the server has written nothing yet. Any other failure (no permission, not a folder): busy.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return `media-check: the worker's in/ folder cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'}); not starting`;
  }
  for (const n of names) {
    if (!n.endsWith('.json') || !JOB_ID.test(n.slice(0, -5))) continue;
    let at: number;
    try { at = statSync(join(dirs(workDir).in, n)).mtimeMs; } catch { continue; } // collected meanwhile
    if (now - at < MEDIA_CHECK_QUIET_MS) return `media-check: the server handed the worker a job less than ${MEDIA_CHECK_QUIET_MS / 1000} s ago; try again in a minute`;
  }
  return null;
}
