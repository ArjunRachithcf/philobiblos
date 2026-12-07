// The media worker (ADR 0009): its own container, as its own user, with no network, a read-only root, no capabilities
// and memory and process limits (docker-compose.yml). It sees only the job folder, reads in/ (mounted read-only) and
// writes only out/. It takes jobs one at a time; each runs in a child process, the leader of its own process group,
// with a heap limit and a wall-clock limit (a video's is longer), and the whole group, ffmpeg included, is killed once
// the result is in (or the time is up). The child gets its input as a descriptor this process opened and answers over
// IPC; this process alone writes out/, the job's done marker last, once the child is reaped (the server waits for it
// before it drops the next job). Anything that goes wrong becomes a fixed error code.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JOB_ID, JOB_START_MAX_AGE_MS, MEDIA_KINDS, clampLimits, dirs, paths, serverWaitMs, writeAtomic, type MediaKind, type MediaResult } from '@philobiblos/contracts/media';
import { resolveEnv } from '@philobiblos/contracts/env';
import { AnswerReader, type ChildAnswer } from './answer';

export type { ChildAnswer } from './answer';

export interface WorkerOptions {
  root: string;
  /** The child's script, Node flags and extra environment (tests run the TypeScript through tsx, its cache off). */
  child?: { path: string; execArgv?: string[]; env?: Record<string, string> };
  timeoutMs?: number;
  heapMb?: number;
  kinds?: readonly string[];
  now?: () => number;
  /**
   * After each job, before its result: true when nothing of that job outlived it (main() passes `onlyMe`); 'killed'
   * when something did and is gone now (the result says 'failed', the worker goes on: round 4, an exit and Docker's
   * restart back-off made the next job start late); false when it could not be ended (the result says 'failed' and the
   * worker exits, so Docker restarts the container and its PID namespace goes too). `data`: what the child answered
   * (its tests' children answer their pids).
   */
  clean?: (data?: Buffer) => boolean | 'killed';
  exit?: () => never;
  /** nowrite (apps/worker/sandbox): the child runs under it, never able to write a file. main() requires it. */
  sandbox?: string;
}

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));

/** Kills a child's whole process group (it is the group's leader), whatever it started. */
function killGroup(pid: number | undefined) {
  if (!pid) return;
  try { process.kill(-pid, 'SIGKILL'); } catch { /* gone already */ }
}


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
 * worker opened it) and no path, and answers on its descriptor 3, a pipe: the result as JSON and the output's bytes,
 * each after its length (`frameAnswer`), read here within a cap, so a child that sends more is cut off before it costs
 * this process memory (gate round 2). With `o.sandbox` (main() always passes it), the child runs under nowrite: no
 * file can be written, renamed, removed or created by it or anything it starts (apps/worker/sandbox/nowrite.c).
 */
export function runChild(o: WorkerOptions, kind: string, input: string, id: string): Promise<ChildAnswer> {
  const { timeoutMs, heapMb } = clampLimits(o, kind);
  const fd = openInput(input);
  if (fd === null) return Promise.resolve({ r: { id, ok: false, error: 'unreadable' } });
  return new Promise((resolve) => {
    let done = false;
    let child: ReturnType<typeof spawn>;
    try {
      // Node itself, or nowrite, which installs its filter and then executes Node (PHILOBIBLOS_SANDBOX_NODE).
      child = spawn(o.sandbox ?? process.execPath, [...(o.child?.execArgv ?? []), `--max-old-space-size=${heapMb}`, o.child?.path ?? here('./child.js'), kind, id], {
        // The child gets no environment of the worker's beyond what it needs, no stdin, and the input as descriptor 4.
        env: {
          NODE_ENV: 'production',
          ...(o.sandbox ? { PHILOBIBLOS_SANDBOX_NODE: process.execPath } : {}),
          ...(process.env.PHILOBIBLOS_WORKER_TEST === '1' ? { PHILOBIBLOS_WORKER_TEST: '1' } : {}),
          ...o.child?.env,
        },
        stdio: ['ignore', 'ignore', 'pipe', 'pipe', fd],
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
    const reader = new AnswerReader(id);
    const answers = child.stdio[3] as NodeJS.ReadableStream | null;
    answers?.on('data', (d: Buffer) => {
      if (done) return;
      const a = reader.feed(d);
      if (a) finish(a);
    });
    answers?.on('error', () => finish({ r: { id, ok: false, error: 'failed' } }));
    child.on('error', () => finish({ r: { id, ok: false, error: 'failed' } }));
    child.on('exit', () => finish({ r: { id, ok: false, error: /heap out of memory|allocation failed/i.test(stderr) ? 'out_of_memory' : 'failed' } }));
  });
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
    // A job nobody waits for any more (the server gave up) is not run: its input stays unread. Nor is one written more
    // than JOB_START_MAX_AGE_MS ago (gate round 4): started that late, its child could outlive the server's hold and
    // meet the next owner's input (the worker was restarting, say). The server takes `timeout` and tries again.
    if (!(now() - created <= Math.min(JOB_START_MAX_AGE_MS, serverWaitMs(kind ?? undefined)))) a = { r: { id, ok: false, error: 'timeout' } };
    else if (!kind) a = { r: { id, ok: false, error: 'not_this_type' } };
    else a = await runChild(o, kind, p.input, id);
    // The child is reaped by now. Something of the job's that outlived it: the job fails, and the worker exits below.
    const left = o.clean?.(a.data) ?? true;
    const clean = left === true;
    let r = clean ? a.r : { id, ok: false as const, error: 'failed' as const };
    // Only this process writes out/: the output (exactly the bytes the result names), the result, then the done marker.
    const want = bytesOf(r);
    if (r.ok && want > 0) {
      if (a.data?.length === want) put(p.output, a.data);
      else r = { id, ok: false, error: 'failed' };
    }
    if (!r.ok) remove(p.output);
    put(p.result, JSON.stringify(r));
    put(p.done, '');
    if (left === false) (o.exit ?? (() => process.exit(1)))();
  }
  return ran;
}

/**
 * Marks the worker alive for the server (workerAlive): a fresh regular file written atomically each time, so whatever
 * was planted under the name (a directory, a link, a FIFO) is replaced, never followed or kept (gate round 2).
 */
export function heartbeat(root: string): void {
  const f = dirs(root).alive;
  try { writeAtomic(f, ''); } catch {
    // Something that a rename cannot replace (a directory): removed, then written.
    rmSync(f, { force: true, recursive: true });
    writeAtomic(f, '');
  }
}

/** Removes a name in out/ whatever it is (a file, a link, a directory); never throws. */
function remove(p: string): void {
  try { rmSync(p, { force: true, recursive: true }); } catch { /* not ours, or raced */ }
}

/**
 * After a restart: a claim without a done marker was a job that never finished; it fails rather than runs twice. Each
 * entry on its own: one that is not what its name says (a directory as a result) is removed, never a reason to stop.
 */
export function recover(root: string): void {
  const d = dirs(root);
  for (const f of readdirSync(d.out)) {
    try {
      if (f.startsWith('.w-')) { remove(`${d.out}/${f}`); continue; }
      const id = f.slice(0, -'.claim'.length);
      if (!f.endsWith('.claim') || !JOB_ID.test(id)) continue;
      const p = paths(root, id);
      if (isFile(p.done)) continue;
      remove(p.done);
      remove(p.output);
      remove(p.result);
      put(p.result, JSON.stringify({ id, ok: false, error: 'failed' }));
      put(p.done, '');
    } catch (e) { console.error(`media worker: could not recover ${f}: ${(e as Error).message}`); }
  }
}

/** writeAtomic, replacing whatever is under the name, a directory included. */
function put(p: string, data: string | Uint8Array): void {
  try { writeAtomic(p, data); } catch { remove(p); writeAtomic(p, data); }
}

const isFile = (p: string) => { try { return lstatSync(p).isFile(); } catch { return false; } };

/** Entries of out/ nobody collected: older than 10 minutes, or dated in the future (a planted mtime never ages). */
export function sweep(root: string, now = Date.now()): void {
  const d = dirs(root);
  for (const f of readdirSync(d.out)) {
    if (f === 'alive') continue;
    const p = `${d.out}/${f}`;
    try {
      const age = now - lstatSync(p).mtimeMs;
      if (age > 600_000 || age < -60_000) remove(p);
    } catch { /* raced */ }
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
export function onlyMe(o: { others?: () => number[]; zombies?: () => number; waitMs?: number } = {}): boolean | 'killed' {
  const others = o.others ?? (() => othersOfMyUser());
  const found = others();
  // A zombie of this user is one Node, the container's first process, will never reap: what a child left behind (its
  // name, its exit code) for the next one to read. The first one restarts the worker (round 5).
  if (!found.length) return (o.zombies ?? zombiesOfMyUser)() >= ZOMBIES_MAX ? (console.error('media worker: a process of a job was left unreaped; restarting'), false) : true;
  for (const pid of found) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  // SIGKILL cannot be caught; give the kernel a moment to end them (a killed process shows as a zombie, never counted).
  const until = Date.now() + (o.waitMs ?? 2_000);
  let left = others();
  while (left.length && Date.now() < until) {
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    left = others();
  }
  // Node as the container's first process never reaps what it did not start: a restart clears them (round 5: at the
  // first, since a zombie's name and exit code can carry something to the next child).
  const zombies = (o.zombies ?? zombiesOfMyUser)();
  if (left.length || zombies >= ZOMBIES_MAX) {
    console.error(`media worker: ${found.length} process(es) outlived a job; ${left.length ? `${left.length} would not end` : `${zombies} left unreaped`}; restarting`);
    return false;
  }
  console.error(`media worker: ${found.length} process(es) outlived a job; killed, going on`);
  return 'killed';
}

/** Zombies of this user at which the worker restarts: the first (round 5). */
export const ZOMBIES_MAX = 1;
function zombiesOfMyUser(uid = process.getuid?.()): number {
  let n = 0;
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const status = readFileSync(`/proc/${d}/status`, 'utf8');
      const ids = /^Uid:\s+(\d+)/m.exec(status);
      if (/^State:\s+Z/m.test(status) && ids && Number(ids[1]) === uid) n++;
    } catch { /* gone */ }
  }
  return n;
}

/** Whether nowrite runs and refuses a write: started once at the worker's start, on a name in out/ (fail closed). */
export function sandboxProblem(sandbox: string, root: string): string | null {
  if (!isFile(sandbox)) return `the media worker's sandbox ${sandbox} is missing`;
  const probe = `${dirs(root).out}/.sandbox-probe-${process.pid}`;
  const r = spawnSync(sandbox, ['-e', `try { require('node:fs').writeFileSync(${JSON.stringify(probe)}, 'x'); process.exit(3); } catch (e) { process.exit(e.code === 'EPERM' ? 0 : 4); }`], {
    env: { PHILOBIBLOS_SANDBOX_NODE: process.execPath }, stdio: 'ignore', timeout: 10_000,
  });
  remove(probe);
  return r.status === 0 ? null : `the media worker's sandbox ${sandbox} does not stop a write (exit ${r.status ?? r.signal})`;
}

/**
 * Why this process may not run the worker, or null: without --disable-sigusr1, a job's child (the same user) could
 * send it SIGUSR1, which opens Node's inspector on 127.0.0.1:9229, and run code here (gate round 3).
 */
export function signalProblem(execArgv: readonly string[] = process.execArgv, nodeOptions = process.env.NODE_OPTIONS ?? ''): string | null {
  if (execArgv.includes('--disable-sigusr1') || nodeOptions.split(/\s+/).includes('--disable-sigusr1')) return null;
  return 'the media worker must run as node --disable-sigusr1 (a job could otherwise open its inspector with a signal)';
}

/**
 * The worker's main process must be the container's first (round 5): any other process of its user could otherwise be
 * its parent's equal, and a child that stopped it (SIGSTOP) would hold every later job; as PID 1 it takes no signal it
 * has no handler for, SIGSTOP and SIGKILL from inside included. `PHILOBIBLOS_WORKER_ANY_PID=1` is for tests only: in
 * the image (`PHILOBIBLOS_IN_IMAGE=1`, its Dockerfile's ENV) it is ignored, so no deployment can switch the check off.
 */
export function pidProblem(pid = process.pid, env: Record<string, string | undefined> = process.env): string | null {
  if (pid === 1 || (env.PHILOBIBLOS_WORKER_ANY_PID === '1' && env.PHILOBIBLOS_IN_IMAGE !== '1')) return null;
  return `the media worker must be its container's first process (it is ${pid}): run it without an init (no --init, no init: true)`;
}

async function loop(root: string) {
  const pidp = pidProblem();
  if (pidp) { console.error(pidp); process.exit(1); }
  const sig = signalProblem();
  if (sig) { console.error(sig); process.exit(1); }
  try { assertOwnUser(root); } catch (e) { console.error((e as Error).message); process.exit(1); }
  const sandbox = here('../bin/nowrite');
  const problem = sandboxProblem(sandbox, root);
  if (problem) { console.error(problem); process.exit(1); }
  recover(root);
  for (let n = 0; ; n++) {
    heartbeat(root);
    // What nobody collected (the server gave up waiting, or stopped).
    if (n % 240 === 0) sweep(root);
    if (!(await runPending({ root, clean: () => onlyMe(), sandbox }))) await new Promise((r) => setTimeout(r, 250));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = resolveEnv().PHILOBIBLOS_WORK_DIR;
  if (!root) { console.error('PHILOBIBLOS_WORK_DIR must be set'); process.exit(1); }
  void loop(root);
}
