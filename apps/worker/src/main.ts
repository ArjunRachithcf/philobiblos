// The media worker (ADR 0009): its own container, as its own user, with no network, a read-only root, no capabilities
// and memory and process limits (docker-compose.yml). It sees only the job folder, reads in/ (mounted read-only) and
// writes only out/. It takes jobs one at a time; each runs in a child process, the leader of its own process group,
// with a heap limit and a wall-clock limit (a video's is longer), and the whole group, ffmpeg included, is killed once
// the result is in (or the time is up). The child gets its input as a descriptor this process opened and answers over
// IPC; this process alone writes out/, the job's done marker last, once the child is reaped (the server waits for it
// before it drops the next job). Anything that goes wrong becomes a fixed error code.
import { fork } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JOB_ID, MEDIA_KINDS, MEDIA_LIMITS, clampLimits, dirs, paths, serverWaitMs, writeAtomic, type MediaKind, type MediaResult } from '@philobiblos/contracts/media';
import { resolveEnv } from '@philobiblos/contracts/env';

export interface WorkerOptions {
  root: string;
  /** The child's script and Node flags (tests run the TypeScript through tsx). */
  child?: { path: string; execArgv?: string[] };
  timeoutMs?: number;
  heapMb?: number;
  kinds?: readonly string[];
  now?: () => number;
  /**
   * After each job, before its result: false if something of that job outlived it (main() passes `onlyMe`). The
   * result then says 'failed' and the worker exits, so Docker restarts the container and its PID namespace goes too.
   * `data`: what the child answered (its tests' children answer their pids).
   */
  clean?: (data?: Buffer) => boolean;
  exit?: () => never;
}

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));

/** Kills a child's whole process group (it is the group's leader), whatever it started. */
function killGroup(pid: number | undefined) {
  if (!pid) return;
  try { process.kill(-pid, 'SIGKILL'); } catch { /* gone already */ }
}

/** What a job's child answers over IPC: its result, and the output bytes (a JPEG, or a video's frames back to back). */
export interface ChildAnswer { r: MediaResult; data?: Buffer }

/** The most output bytes a job may give back (an image's JPEG, or every frame of a video). */
const MAX_DATA = Math.max(MEDIA_LIMITS.maxOutput, MEDIA_LIMITS.framesMax * MEDIA_LIMITS.frameMaxBytes);

/** The input, opened by the worker for the child: never through a link, never blocking, a regular file. */
function openInput(path: string): number | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try { if (fstatSync(fd).isFile()) return fd; } catch { /* gone */ }
  closeSync(fd);
  return null;
}

/**
 * Runs one job in a child process and returns its answer; never throws. The child never outlives this: the answer
 * comes once the child's whole group is killed and the child reaped. The child gets the input as its descriptor 4 (the
 * worker opened it) and no path, and answers over IPC; it writes nothing (gate fixes: only this process writes out/).
 */
export function runChild(o: WorkerOptions, kind: string, input: string, id: string): Promise<ChildAnswer> {
  const { timeoutMs, heapMb } = clampLimits(o, kind);
  const fd = openInput(input);
  if (fd === null) return Promise.resolve({ r: { id, ok: false, error: 'unreadable' } });
  return new Promise((resolve) => {
    let done = false;
    let child: ReturnType<typeof fork>;
    try {
      child = fork(o.child?.path ?? here('./child.js'), [kind, id], {
        execArgv: [...(o.child?.execArgv ?? []), `--max-old-space-size=${heapMb}`],
        // The child gets no environment of the worker's beyond what it needs, no stdin, and the input as descriptor 4.
        env: { NODE_ENV: 'production', ...(process.env.PHILOBIBLOS_WORKER_TEST === '1' ? { PHILOBIBLOS_WORKER_TEST: '1' } : {}) },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc', fd],
        // Buffers cross as bytes (a JPEG, frames), not as JSON arrays of numbers.
        serialization: 'advanced',
        detached: true,
      });
    } catch {
      closeSync(fd);
      resolve({ r: { id, ok: false, error: 'failed' } });
      return;
    }
    closeSync(fd); // the child has its own copy
    // The answer counts only once the child is gone: its group killed, and the child itself reaped (its exit status
    // collected), so the check for leftovers after the job never sees the job's own child still on its way out.
    const exited = new Promise<void>((ok) => {
      if (child.exitCode !== null || child.signalCode !== null) ok();
      else child.once('exit', () => ok());
    });
    const finish = (a: ChildAnswer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      killGroup(child.pid);
      if (!child.pid) { resolve(a); return; } // never started: nothing to wait for
      void exited.then(() => resolve(a));
    };
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
    const timer = setTimeout(() => finish({ r: { id, ok: false, error: 'timeout' } }), timeoutMs);
    child.on('message', (m) => finish(answerOf(m, id)));
    child.on('error', () => finish({ r: { id, ok: false, error: 'failed' } }));
    child.on('exit', () => finish({ r: { id, ok: false, error: /heap out of memory|allocation failed/i.test(stderr) ? 'out_of_memory' : 'failed' } }));
  });
}

/** The child's message as an answer: a result for this job, and bytes within the cap; anything else failed. */
function answerOf(m: unknown, id: string): ChildAnswer {
  const failed: ChildAnswer = { r: { id, ok: false, error: 'failed' } };
  if (!m || typeof m !== 'object') return failed;
  const { r, data } = m as { r?: unknown; data?: unknown };
  if (!r || typeof r !== 'object' || (r as { id?: unknown }).id !== id) return failed;
  if (data === undefined) return { r: r as MediaResult };
  if (!(data instanceof Uint8Array) || data.length > MAX_DATA) return failed;
  return { r: r as MediaResult, data: Buffer.from(data.buffer, data.byteOffset, data.length) };
}

/** The bytes a result says it has: an image's, or its frames' together. */
const bytesOf = (r: MediaResult) => (!r.ok ? 0 : r.kind === 'image.reencode' ? r.bytes : r.kind === 'video.frames' ? r.frames.reduce((k, f) => k + f.bytes, 0) : 0);

/** Creates the claim; false if it exists already (the job ran, or is running). Never through a link. */
function claim(path: string): boolean {
  try { closeSync(openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o640)); return true; } catch { return false; }
}

/** Runs the jobs waiting in in/, oldest first, that have no claim yet. Returns how many it took. */
export async function runPending(o: WorkerOptions): Promise<number> {
  const d = dirs(o.root);
  const kinds = o.kinds ?? MEDIA_KINDS;
  const now = o.now ?? Date.now;
  let ran = 0;
  for (const name of readdirSync(d.in).filter((f) => f.endsWith('.json')).sort()) {
    const id = name.slice(0, -5);
    // Only names the server makes; anything else is never read (in/ is the server's: the worker cannot remove it).
    if (!JOB_ID.test(id)) continue;
    const p = paths(o.root, id);
    if (!claim(p.claim)) continue;
    ran++;
    let job: { kind?: unknown; createdAt?: unknown } = {};
    try { job = JSON.parse(readFileSync(p.job, 'utf8')) as typeof job; } catch { /* not JSON, or gone */ }
    const kind = kinds.includes(job.kind as string) ? (job.kind as MediaKind) : null;
    const created = typeof job.createdAt === 'string' ? Date.parse(job.createdAt) : NaN;
    let a: ChildAnswer;
    // A job nobody waits for any more (the server gave up) is not run: its input stays unread.
    if (!(now() - created <= serverWaitMs(kind ?? undefined))) a = { r: { id, ok: false, error: 'timeout' } };
    else if (!kind) a = { r: { id, ok: false, error: 'not_this_type' } };
    else a = await runChild(o, kind, p.input, id);
    // The child is reaped by now. Something of the job's that outlived it: the job fails, and the worker exits below.
    const clean = o.clean?.(a.data) ?? true;
    let r = clean ? a.r : { id, ok: false as const, error: 'failed' as const };
    // Only this process writes out/: the output (exactly the bytes the result names), the result, then the done marker.
    const want = bytesOf(r);
    if (r.ok && want > 0) {
      if (a.data?.length === want) writeAtomic(p.output, a.data);
      else r = { id, ok: false, error: 'failed' };
    }
    if (!r.ok) rmSync(p.output, { force: true });
    writeAtomic(p.result, JSON.stringify(r));
    writeAtomic(p.done, '');
    if (!clean) (o.exit ?? (() => process.exit(1)))();
  }
  return ran;
}

/** Marks the worker alive for the server (workerAlive). */
export function heartbeat(root: string): void {
  const f = dirs(root).alive;
  if (!existsSync(f)) writeAtomic(f, '');
  const t = new Date();
  utimesSync(f, t, t);
}

/** After a restart: a claim without a result was a job that never finished; it fails rather than runs twice. */
export function recover(root: string): void {
  const d = dirs(root);
  for (const f of readdirSync(d.out)) {
    const id = f.slice(0, -'.claim'.length);
    if (f.endsWith('.claim') && JOB_ID.test(id) && !existsSync(paths(root, id).done)) {
      if (!existsSync(paths(root, id).result)) writeAtomic(paths(root, id).result, JSON.stringify({ id, ok: false, error: 'failed' }));
      writeAtomic(paths(root, id).done, '');
    }
    if (f.startsWith('.w-')) rmSync(`${d.out}/${f}`, { force: true });
  }
}

/**
 * The worker's own user: never root (no capabilities is still root after a kernel escape), never the folder's owner
 * (the server: the same user could write in/ and replace out/). Throws otherwise.
 */
export function assertOwnUser(root: string, uid = process.getuid?.()): void {
  if (uid === undefined) return; // not POSIX: nothing to compare
  const problem = userProblem(uid, lstatSync(dirs(root).in).uid);
  if (problem) throw new Error(problem);
}

/** Why `uid` may not run the worker over a folder owned by `owner`, or null. */
export function userProblem(uid: number, owner: number): string | null {
  if (uid === 0) return 'the media worker must not run as root (PHILOBIBLOS_WORKER_UID)';
  if (uid === owner) return 'the media worker must run as its own user, not the server\'s (PHILOBIBLOS_WORKER_UID)';
  return null;
}

/** Other processes of this user (from /proc): in the worker's container there must be none between jobs. */
export function othersOfMyUser(uid = process.getuid?.(), self = process.pid): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === self) continue;
    try {
      const status = readFileSync(`/proc/${d}/status`, 'utf8');
      if (/^State:\s+Z/m.test(status)) continue; // a zombie runs nothing; it waits to be reaped
      const ids = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m.exec(status);
      if (ids && ids.slice(1).some((x) => Number(x) === uid)) out.push(Number(d));
    } catch { /* gone */ }
  }
  return out;
}

/** True when nothing but the worker runs as its user; otherwise kills what it finds and says so. */
export function onlyMe(): boolean {
  const others = othersOfMyUser();
  for (const pid of others) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  if (others.length) console.error(`media worker: ${others.length} process(es) outlived a job; restarting`);
  return others.length === 0;
}

async function loop(root: string) {
  try { assertOwnUser(root); } catch (e) { console.error((e as Error).message); process.exit(1); }
  recover(root);
  const d = dirs(root);
  for (let n = 0; ; n++) {
    heartbeat(root);
    // What nobody collected (the server gave up waiting, or stopped): gone after 10 minutes.
    if (n % 240 === 0) {
      for (const f of readdirSync(d.out)) {
        if (f === 'alive') continue;
        const p = `${d.out}/${f}`;
        try { if (Date.now() - lstatSync(p).mtimeMs > 600_000) rmSync(p, { force: true, recursive: true }); } catch { /* raced */ }
      }
    }
    if (!(await runPending({ root, clean: onlyMe }))) await new Promise((r) => setTimeout(r, 250));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = resolveEnv().PHILOBIBLOS_WORK_DIR;
  if (!root) { console.error('PHILOBIBLOS_WORK_DIR must be set'); process.exit(1); }
  void loop(root);
}
