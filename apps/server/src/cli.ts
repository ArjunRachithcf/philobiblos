// `philobiblos recover <handle> [--force]` (ADR 0010): when an admin, or an adult who once signed in, has lost every
// passkey, the person who runs Philobiblos's container writes a one-time link (24 hours) for them to enrol a new one. The
// link goes into PHILOBIBLOS_DATA_DIR/setup-link.txt (0600), never to the terminal or a log. Refused while they still have
// a passkey (--force when it is listed but lost); logged, and the admins and the person are told.
// `philobiblos media-check [jobs]`: hands the media worker a tiny made-up image (that many times) and says whether it came
// back re-encoded (ADR 0009). `philobiblos media-check video < file.mp4`: hands it a video from stdin and says how many frames
// came back (the smoke test's check of ffmpeg in the worker's own container).
import { createRecoveryLink } from './auth/invites';
import { loadConfig } from './config';
import { openDb } from './db/open';
import { mediaCheckBusy } from './media/check-busy';
import { MediaUnavailable, noHoldAtStart, runMediaJob } from './media/client';
import { recordChange } from './household/changes';
import { household } from './household/people';
import { notify, pushClient } from './push/push';

// A 1×1 PNG, made for this check.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64');

const [cmd, handle, ...rest] = process.argv.slice(2);
// media-check hands over only its own input, nothing of a person's: no wait for a job of before its start. It is outside
// the server's hold, so it refuses while a job of the server's may still be running (gate round 5, media/check-busy.ts).
if (cmd === 'media-check') {
  noHoldAtStart();
  const workDir = loadConfig().workDir;
  const busy = workDir ? mediaCheckBusy(workDir) : null;
  if (busy) { console.error(busy); process.exit(3); }
}
if (cmd === 'media-check' && handle === 'video' && !rest.length) {
  (async () => {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    const r = await runMediaJob(loadConfig().workDir, 'video.frames', Buffer.concat(chunks));
    if (!r.ok || r.kind !== 'video.frames') { console.log(`media worker: ${r.ok ? 'failed' : r.error} (video.frames)`); process.exit(1); }
    console.log(`media worker: ok (video.frames, ${r.frames.length} frames)`);
    process.exit(0);
  })().catch((e) => { console.error(e instanceof MediaUnavailable ? e.message : 'media worker: failed'); process.exit(1); });
} else if (cmd === 'media-check' && (!handle || /^\d{1,3}$/.test(handle)) && !rest.length) {
  // `philobiblos media-check 50`: that many jobs in a row, each must come back (the smoke test's check that clean jobs
  // never make the worker restart).
  const times = Number(handle ?? 1);
  (async () => {
    for (let i = 0; i < times; i++) {
      const r = await runMediaJob(loadConfig().workDir, 'image.reencode', PNG);
      if (!r.ok) { console.log(`media worker: ${r.error} (job ${i + 1} of ${times})`); process.exit(1); }
    }
    console.log(`media worker: ok (image.reencode${times > 1 ? `, ${times} jobs` : ''})`);
    process.exit(0);
  })().catch((e) => { console.error(e instanceof MediaUnavailable ? e.message : 'media worker: failed'); process.exit(1); });
} else if (cmd !== 'recover' || !handle || rest.length > 1 || (rest.length === 1 && rest[0] !== '--force')) {
  console.error('usage: philobiblos recover <handle> [--force] | philobiblos media-check [jobs] | philobiblos media-check video < file');
  process.exit(2);
} else (async () => {
  const cfg = loadConfig();
  const db = openDb(cfg.dbFile);
  const r = createRecoveryLink(db, cfg, handle, { force: rest[0] === '--force' });
  console.log(`A one-time link for ${handle} (24 hours) is in ${r.file}. Open it on the new device; it is removed once used.`);
  // Logged, and told to the admins and the person, as any change to people is (gate round 2).
  recordChange(db, { personId: r.personId, name: r.name, kind: 'recovery', change: 'recovery link made on the server', by: null });
  const people = household(db).filter((p) => p.role === 'admin' || p.id === r.personId).map((p) => p.id);
  const told = await Promise.race([notify(db, cfg, pushClient(cfg), 'people', { people }), new Promise<null>((ok) => setTimeout(() => ok(null), 15_000).unref())]);
  if (!told || told.status !== 'done') console.log('The admins could not be notified; tell them yourself.');
  process.exit(0);
})().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
