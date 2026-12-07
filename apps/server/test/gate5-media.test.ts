// The fifth security gate (hostile, suspected): `philobiblos media-check` runs outside the server's hold, so it starts
// only when no job of the server's was written within a video's whole hold (media/check-busy.ts).
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { describe, expect, it } from 'vitest';
import { MEDIA_CHECK_QUIET_MS, mediaCheckBusy } from '../src/media/check-busy';

describe('gate round 5: media-check waits for the server\'s jobs', () => {
  it('refuses while a job was written within the hold; runs once it is older, or with none', () => {
    const root = mkdtempSync(join(tmpdir(), 'gate5-media-'));
    expect(mediaCheckBusy(root)).toBeNull(); // no in/ yet
    mkdirSync(join(root, 'in'));
    writeFileSync(join(root, 'in', 'not-a-job.json'), '{}');
    expect(mediaCheckBusy(root)).toBeNull();
    const job = join(root, 'in', `${ulid()}.json`);
    writeFileSync(job, '{}');
    expect(mediaCheckBusy(root)).toMatch(/try again/);
    const old = new Date(Date.now() - MEDIA_CHECK_QUIET_MS - 1_000);
    utimesSync(job, old, old);
    expect(mediaCheckBusy(root)).toBeNull();
    expect(MEDIA_CHECK_QUIET_MS).toBe(65_000);
  });
  it('a folder that cannot be read counts as busy; only a missing one does not (round 6)', () => {
    const root = mkdtempSync(join(tmpdir(), 'gate5-media-'));
    writeFileSync(join(root, 'in'), 'a file where the folder should be');
    expect(mediaCheckBusy(root)).toMatch(/cannot be read \(ENOTDIR\)/);
  });
});
