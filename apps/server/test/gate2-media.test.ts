// Gate round 2 (hostile 2b): the done marker is the worker's word, and the worker's child had its user (fixed in the
// worker by nowrite). As defence in depth, the server writes another owner's job only once the previous job's child
// cannot be running any more: its start, plus its time limit, plus a margin. Its own file: the hold is module state.
import { mkdtempSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { jobTimeoutMs, paths, prepareDirs, writeAtomic } from '@philobiblos/contracts/media';
import { HOLD_MARGIN_MS, runMediaJob } from '../src/media/client';
import { noHoldAtStart } from '../src/media/client';

noHoldAtStart(); // a server long started: test/gate3-media.test.ts checks the hold at start

/** A worker that answers each job at once and forges its done marker (what a child with the worker's user could do). */
function forger(root: string, written: { id: string; at: number }[]) {
  const d = prepareDirs(root);
  writeFileSync(d.alive, '');
  const seen = new Set<string>();
  const timer = setInterval(() => {
    utimesSync(d.alive, new Date(), new Date());
    for (const f of readdirSync(d.in).filter((x) => x.endsWith('.json'))) {
      const id = f.slice(0, -5);
      if (seen.has(id)) continue;
      seen.add(id);
      written.push({ id, at: Date.now() });
      writeAtomic(paths(root, id).result, JSON.stringify({ id, ok: false, error: 'unreadable' }));
      writeAtomic(paths(root, id).done, '');
    }
  }, 5);
  return () => clearInterval(timer);
}

describe('gate round 2: another person\'s job waits out the previous child\'s time limit', () => {
  it('a done marker however early cannot hurry it; the same owner\'s next job follows at once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'philobiblos-media-'));
    const written: { id: string; at: number }[] = [];
    const stop = forger(root, written);
    try {
      const t0 = Date.now();
      await runMediaJob(root, 'pdf.text', Buffer.from('%PDF- Alex'), { owner: 'alex', pollMs: 5, holdMs: 600 });
      await runMediaJob(root, 'pdf.text', Buffer.from('%PDF- Sam'), { owner: 'sam', pollMs: 5, holdMs: 600 });
      expect(written[1]!.at - t0).toBeGreaterThanOrEqual(590);
      const t1 = Date.now();
      await runMediaJob(root, 'pdf.text', Buffer.from('%PDF- Sam again'), { owner: 'sam', pollMs: 5, holdMs: 600 });
      expect(written[2]!.at - t1).toBeLessThan(300);
    } finally { stop(); }
  });
  it('out/ is setgid and sticky: the worker can rename or remove only its own files in the server\'s folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'philobiblos-media-'));
    expect(statSync(prepareDirs(root).out).mode & 0o7777).toBe(0o3770);
  });
  it('by default the hold is the job\'s own time limit and a margin', () => {
    expect(HOLD_MARGIN_MS).toBeGreaterThan(0);
    expect(jobTimeoutMs('video.frames') + HOLD_MARGIN_MS).toBeGreaterThan(jobTimeoutMs('video.frames'));
  });
});
