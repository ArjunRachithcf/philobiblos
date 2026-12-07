// Gate round 3 (hostile, suspected): the owner hold lived in memory, so a restarted server wrote a job at once while a
// child of a job handed over before the restart could still run. Now the first job after start waits the longest a
// child may run, whoever's it is. Its own file: the hold is module state, fresh here.
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { jobTimeoutMs, prepareDirs } from '@philobiblos/contracts/media';

it('the first job after a start waits out the longest time a child may run', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
  try {
    const { HOLD_MARGIN_MS, runMediaJob } = await import('../src/media/client');
    const root = mkdtempSync(join(tmpdir(), 'philobiblos-media-'));
    const d = prepareDirs(root);
    writeFileSync(d.alive, '');
    const run = runMediaJob(root, 'pdf.text', Buffer.from('%PDF- Sam'), { owner: 'sam', pollMs: 5, waitMs: 10 });
    await vi.advanceTimersByTimeAsync(jobTimeoutMs('video.frames') + HOLD_MARGIN_MS - 1_000);
    writeFileSync(d.alive, '');
    expect(readdirSync(d.in)).toEqual([]); // not written yet
    await vi.advanceTimersByTimeAsync(2_000);
    await run;
  } finally { vi.useRealTimers(); }
});
