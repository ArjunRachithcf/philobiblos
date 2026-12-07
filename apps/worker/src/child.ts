// One job, in its own process (main.ts starts it with a heap limit and kills it after the time limit, under nowrite):
// reads its input from descriptor 4, which the worker opened for it (it is given no path), and answers on descriptor 3
// with its result and the output's bytes (main.ts frameAnswer). It writes no file, and cannot (nowrite's filter): the
// worker's main process alone writes out/ (gate fixes).
import { fstatSync, readSync } from 'node:fs';
import { Socket } from 'node:net';
import { MEDIA_LIMITS, type MediaKind, type MediaResult } from '@philobiblos/contracts/media';
import { JobError, pdfText, reencodeImage } from './jobs';
import { videoFrames } from './video';
import { frameAnswer } from './answer';

/** The input's descriptor (main.ts runChild's stdio[4]). */
export const INPUT_FD = 4;

const [kind, id] = process.argv.slice(2) as [MediaKind | 'test.spin' | 'test.alloc' | 'test.linger' | 'test.setsid' | 'test.doublefork', string];

interface Answer { r: MediaResult; data?: Buffer }

/** The input, read whole from its descriptor (images and PDFs), within the kind's limit. */
function readInput(max: number): Buffer {
  const size = fstatSync(INPUT_FD).size;
  if (size > max) throw new JobError('too_large');
  const buf = Buffer.alloc(size + 1);
  let n = 0;
  for (let k; n < buf.length && (k = readSync(INPUT_FD, buf, n, buf.length - n, n)) > 0;) n += k;
  if (n > max) throw new JobError('too_large');
  return buf.subarray(0, n);
}

/** The answer's descriptor (main.ts runChild's stdio[3], a pipe). */
const ANSWER_FD = 3;
/** Sends the answer, once, and closes the pipe after it. */
const answer = (a: Answer) => new Promise<void>((ok) => { new Socket({ fd: ANSWER_FD, readable: false, writable: true }).end(frameAnswer(a), () => ok()); });

async function run(): Promise<Answer> {
  if (kind === 'video.frames') {
    // The video is never read in here whole: ffmpeg gets a descriptor of it (video.ts).
    const frames = await videoFrames(INPUT_FD);
    return { r: { id, ok: true, kind, frames: frames.map(({ width, height, data, at }) => ({ width, height, bytes: data.length, at })) }, data: Buffer.concat(frames.map((f) => f.data)) };
  }
  if (kind === 'image.reencode') {
    const r = await reencodeImage(readInput(MEDIA_LIMITS.maxInput[kind]));
    return { r: { id, ok: true, kind, width: r.width, height: r.height, format: 'jpeg', bytes: r.data.length }, data: r.data };
  }
  if (kind === 'pdf.text') return { r: { id, ok: true, kind, ...(await pdfText(readInput(MEDIA_LIMITS.maxInput[kind]))) } };
  // Only for the worker's own tests (PHILOBIBLOS_WORKER_TEST=1): a job that never ends, and one that eats its heap.
  // (Their processes write to inherited descriptors: 'ignore' would open /dev/null for writing, which nowrite refuses.)
  if (process.env.PHILOBIBLOS_WORKER_TEST === '1' && kind === 'test.spin') for (;;) { /* until killed */ }
  // …and one that answers (its pid and its own process's, as the data), then keeps running: both must be killed with it.
  if (process.env.PHILOBIBLOS_WORKER_TEST === '1' && kind === 'test.linger') {
    const { spawn } = await import('node:child_process');
    const sub = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
    await answer({ r: { id, ok: false, error: 'failed' }, data: Buffer.from(`${process.pid} ${sub.pid}`) });
    for (;;) await new Promise((r) => setTimeout(r, 1000));
  }
  // …and one whose own child starts a session of its own (setsid), out of reach of the group kill.
  if (process.env.PHILOBIBLOS_WORKER_TEST === '1' && kind === 'test.setsid') {
    const { spawn } = await import('node:child_process');
    const sub = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
    sub.unref();
    await answer({ r: { id, ok: false, error: 'failed' }, data: Buffer.from(`${process.pid} ${sub.pid}`) });
    for (;;) await new Promise((r) => setTimeout(r, 1000));
  }
  // …and a double fork: a detached child starts another in a session of its own and exits, so it is nobody's child.
  if (process.env.PHILOBIBLOS_WORKER_TEST === '1' && kind === 'test.doublefork') {
    const { spawnSync } = await import('node:child_process');
    const inner = "const s = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 2, 2], detached: true }); s.unref(); process.stdout.write(process.pid + ' ' + s.pid);";
    const out = spawnSync(process.execPath, ['-e', inner], { stdio: ['ignore', 'pipe', 'inherit'] }).stdout;
    await answer({ r: { id, ok: false, error: 'failed' }, data: Buffer.from(out) });
    for (;;) await new Promise((r) => setTimeout(r, 1000));
  }
  if (process.env.PHILOBIBLOS_WORKER_TEST === '1' && kind === 'test.alloc') { const keep: string[] = []; for (;;) keep.push('x'.repeat(1 << 20) + keep.length); }
  return { r: { id, ok: false, error: 'failed' } };
}

run().then(
  (a) => answer(a).then(() => process.exit(0)),
  (e) => answer({ r: { id, ok: false, error: e instanceof JobError ? e.code : 'failed' } satisfies MediaResult }).then(() => process.exit(0)),
);
