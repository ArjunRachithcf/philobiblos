// The media worker (ADR 0009) against hostile input: every file here is made by the test (nothing real, no binary
// fixtures). Jobs run as they do in production, each in a child process with its limits; the child is the TypeScript
// source through tsx.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { HOLD_MARGIN_MS, JOB_START_MAX_AGE_MS, MEDIA_LIMITS, SERVER_WAIT_MS, clampLimits, dirs, paths, prepareDirs, readResult, writeAtomic } from '@philobiblos/contracts/media';
// The server's marker check, run on the worker's real output (the server's tests never load sharp).
import { cleanJpeg } from '../../server/src/media/client';
import { LOADERS, loadSharp } from '../src/jobs';
import { assertOwnUser, heartbeat, onlyMe, othersOfMyUser, pidProblem, userProblem, recover, runChild, runPending, sandboxProblem, signalProblem, sweep, ZOMBIES_MAX, type WorkerOptions } from '../src/main';
import { AnswerReader, frameAnswer, readAnswer } from '../src/answer';
import { sniff } from '../src/sniff';
import { buildSandbox } from './sandbox';

// tsx by its full path: the child starts in the repository's root, where tsx is not installed
const child = { path: fileURLToPath(new URL('../src/child.ts', import.meta.url)), execArgv: ['--import', import.meta.resolve('tsx')], env: { TSX_DISABLE_CACHE: '1' } };
let root: string;
let o: WorkerOptions;
// Every job here runs under nowrite, as in production (main() refuses to start without it).
const sandbox = buildSandbox();
beforeAll(() => {
  process.env.PHILOBIBLOS_WORKER_TEST = '1';
  root = mkdtempSync(join(tmpdir(), 'philobiblos-worker-'));
  prepareDirs(root);
  o = { root, child, ...(sandbox ? { sandbox } : {}) };
});

let n = 0;
const ID = () => `01J${String(++n).padStart(23, '0')}`; // a well-formed ULID-like id
async function job(kind: string, input: Uint8Array, extra: Partial<WorkerOptions> = {}) {
  const id = ID();
  const inPath = join(root, `${id}.in`);
  writeFileSync(inPath, input);
  const { r, data } = await runChild({ ...o, ...extra }, kind, inPath, id);
  return { r, out: r.ok && r.kind === 'image.reencode' ? data ?? null : null };
}
/** A test child's answer: its pid and the one it started. */
const pidsIn = (data: Buffer | undefined) => (data ?? Buffer.alloc(0)).toString().split(' ').map(Number);

/** A PNG whose header claims width × height; the pixel data is a token (the header alone must refuse it). */
function pngHeader(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, 'latin1');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(64))), chunk('IEND', Buffer.alloc(0))]);
}

/** A small, valid PDF with these lines of text; `extra` adds objects to the catalog (e.g. a JavaScript action). */
function pdf(lines: string[], extra = ''): Buffer {
  const text = lines.map((l, i) => `BT /F1 12 Tf 50 ${750 - i * 20} Td (${l.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj ET`).join('\n');
  const objs = [
    `<< /Type /Catalog /Pages 2 0 R ${extra} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((b, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${b}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('what a file is: its bytes, never its name', () => {
  it.each([
    [[0xff, 0xd8, 0xff, 0xe0], 'jpeg'], [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'png'], [[...Buffer.from('GIF89a')], 'gif'],
    [[...Buffer.from('RIFF\0\0\0\0WEBP')], 'webp'], [[...Buffer.from('%PDF-1.7')], 'pdf'], [[...Buffer.from('<svg>')], 'unknown'], [[], 'unknown'],
  ])('%j → %s', (bytes, want) => expect(sniff(Uint8Array.from(bytes))).toBe(want));
});

describe('images: decoded within limits, metadata gone, a fresh JPEG', () => {
  it('re-encodes, scales the long side to 2048, and keeps no EXIF, ICC or XMP', async () => {
    const src = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: '#2a6' } })
      .withExif({ IFD0: { Copyright: 'someone', ImageDescription: 'a secret place' } }).withIccProfile('p3').png().toBuffer();
    expect((await sharp(src).metadata()).exif).toBeDefined();
    const { r, out } = await job('image.reencode', src);
    expect(r).toMatchObject({ ok: true, width: 2048, height: 1024, format: 'jpeg' });
    const meta = await sharp(out!).metadata();
    expect([meta.format, meta.exif, meta.icc, meta.xmp]).toEqual(['jpeg', undefined, undefined, undefined]);
    expect(out!.includes(Buffer.from('a secret place'))).toBe(false);
  });

  it('a decompression bomb is refused from its header', async () => {
    expect((await job('image.reencode', pngHeader(50_000, 50_000))).r).toMatchObject({ ok: false, error: 'too_many_pixels' });
  });

  it.each([
    ['text called .jpg', Buffer.from('not an image at all')],
    ['an SVG (scripts, external references)', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>')],
    ['a PDF', pdf(['hello'])],
  ])('%s: not this type', async (_n, input) => {
    expect((await job('image.reencode', input)).r).toMatchObject({ ok: false, error: 'not_this_type' });
  });

  it('libvips itself refuses every format but the four, even past the sniffing', async () => {
    expect(LOADERS).toHaveLength(4);
    const s = await loadSharp();
    const tiff = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).tiff().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');
    for (const b of [tiff, svg]) await expect(s(b).jpeg().toBuffer()).rejects.toThrow(/unsupported/);
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).png().toBuffer();
    await expect(s(png).jpeg().toBuffer()).resolves.toBeInstanceOf(Buffer);
  });

  it('a truncated JPEG is unreadable, not a crash', async () => {
    const good = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#a33' } }).jpeg().toBuffer();
    expect((await job('image.reencode', good.subarray(0, good.length >> 1))).r).toMatchObject({ ok: false, error: 'unreadable' });
  });

  it('too large is refused before decoding', async () => {
    const big = Buffer.alloc(MEDIA_LIMITS.maxInput['image.reencode'] + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect((await job('image.reencode', big)).r).toMatchObject({ ok: false, error: 'too_large' });
  });
});

describe('PDFs: text rows only, nothing runs', () => {
  it('gives back rows of text', async () => {
    const { r } = await job('pdf.text', pdf(['9780000000001  A Made-up Title  1 ST  19.90', 'Total CHF 19.90']));
    expect(r).toMatchObject({ ok: true, pages: 1, truncated: false });
    expect(r.ok && r.kind === 'pdf.text' && r.rows.map((x) => x.join(' '))).toEqual(['9780000000001 A Made-up Title 1 ST 19.90', 'Total CHF 19.90']);
  });

  it('a JavaScript action is never run; the text still comes back', async () => {
    const js = '/OpenAction << /S /JavaScript /JS (app.alert\\(1\\); this.submitForm\\("https://example.invalid/"\\);) >>';
    const { r } = await job('pdf.text', pdf(['Invoice line'], js));
    expect(r).toMatchObject({ ok: true });
  });

  it.each([
    ['malformed', Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 9 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF')],
    ['truncated', pdf(['cut short']).subarray(0, 120)],
  ])('%s: unreadable, not a crash', async (_n, input) => {
    expect((await job('pdf.text', input)).r).toMatchObject({ ok: false, error: 'unreadable' });
  });

  it('a JPEG sent as a PDF: not this type', async () => {
    expect((await job('pdf.text', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).r).toMatchObject({ ok: false, error: 'not_this_type' });
  });
});

describe('limits', () => {
  it('a job that never ends is killed at its time limit', async () => {
    const t = Date.now();
    expect((await job('test.spin', Buffer.from('x'), { timeoutMs: 1500 })).r).toMatchObject({ ok: false, error: 'timeout' });
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it('a job that eats its heap dies of it, and says so', async () => {
    expect((await job('test.alloc', Buffer.from('x'), { heapMb: 64 })).r).toMatchObject({ ok: false, error: 'out_of_memory' });
  }, 30_000);

  it('the server cannot raise the limits: asked for more, it gets MEDIA_LIMITS', () => {
    expect(clampLimits({ timeoutMs: 60_000, heapMb: 4096 })).toEqual({ timeoutMs: MEDIA_LIMITS.timeoutMs, heapMb: MEDIA_LIMITS.heapMb });
    expect(clampLimits({ timeoutMs: Number.NaN, heapMb: -1 })).toEqual({ timeoutMs: MEDIA_LIMITS.timeoutMs, heapMb: MEDIA_LIMITS.heapMb });
    expect(clampLimits({ timeoutMs: 1000 })).toMatchObject({ timeoutMs: 1000 });
  });

  it('a job asked to run for 60 s is still killed at 20 s', async () => {
    const t = Date.now();
    expect((await job('test.spin', Buffer.from('x'), { timeoutMs: 60_000 })).r).toMatchObject({ ok: false, error: 'timeout' });
    expect(Date.now() - t).toBeLessThan(MEDIA_LIMITS.timeoutMs + 1500);
  }, 30_000);

  it('a child that answers and keeps running is killed with everything it started', async () => {
    const id = ID();
    writeFileSync(join(root, `${id}.in`), 'x');
    const [childPid, sub] = pidsIn((await runChild(o, 'test.linger', join(root, `${id}.in`), id)).data) as [number, number];
    // Reaped before runChild answers: not even a zombie is left of the child (the check after a job must not see it).
    expect(existsSync(`/proc/${childPid}`)).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(running(sub), `pid ${sub}`).toBe(false);
  });
});

describe('nothing of a job outlives it', () => {
  const kill = (pid: number) => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } };

  it('a grandchild in a session of its own escapes the group kill, and the check after the job sees it', async () => {
    const id = ID();
    writeFileSync(join(root, `${id}.in`), 'x');
    const [child, grandchild] = pidsIn((await runChild(o, 'test.setsid', join(root, `${id}.in`), id)).data) as [number, number];
    try {
      await new Promise((r) => setTimeout(r, 300));
      expect(running(child)).toBe(false);
      expect(running(grandchild)).toBe(true);
      expect(othersOfMyUser()).toContain(grandchild);
    } finally { kill(grandchild); }
  });

  it('a double fork (a detached child that starts another and exits) is seen too', async () => {
    const id = ID();
    writeFileSync(join(root, `${id}.in`), 'x');
    const [, orphan] = pidsIn((await runChild(o, 'test.doublefork', join(root, `${id}.in`), id)).data) as [number, number];
    try {
      expect(running(orphan)).toBe(true);
      expect(othersOfMyUser()).toContain(orphan);
    } finally { kill(orphan); }
  });

  it('a clean job leaves nothing: its child is reaped before the answer, so the check never sees it', async () => {
    for (let i = 0; i < 20; i++) {
      const id = ID();
      writeFileSync(join(root, `${id}.in`), 'x');
      const before = new Set(othersOfMyUser());
      const [childPid] = pidsIn((await runChild(o, 'test.linger', join(root, `${id}.in`), id)).data) as [number, number];
      expect(othersOfMyUser().filter((p) => !before.has(p) && p === childPid)).toEqual([]);
    }
  }, 30_000); // twenty children, each a TypeScript start: about 4 s here, more on a busy runner

  it('when one is found and killed, the job fails and the worker goes on (round 4); one that will not end: it exits', async () => {
    const run = async (left: 'killed' | false) => {
      const id = ID();
      const p = paths(root, id);
      writeAtomic(p.input, Buffer.from('x'));
      writeAtomic(p.job, JSON.stringify({ id, kind: 'test.setsid', createdAt: new Date().toISOString() }));
      let grandchild = 0;
      let exited = 0;
      try {
        await runPending({ ...o, kinds: ['test.setsid'], clean: (data) => { grandchild = pidsIn(data)[1]!; return running(grandchild) ? left : true; }, exit: (() => { exited++; }) as () => never });
        expect(grandchild).toBeGreaterThan(0);
        expect(readResult(root, id, 'image.reencode')).toEqual({ id, ok: false, error: 'failed' });
        return exited;
      } finally { kill(grandchild); }
    };
    expect(await run('killed')).toBe(0);
    expect(await run(false)).toBe(1);
  });

  it('onlyMe kills what outlived a job and says so; it asks for a restart only when one will not end, or a zombie is left', () => {
    const sub = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    const pid = sub.pid!;
    try {
      expect(onlyMe({ others: () => [], zombies: () => 0 })).toBe(true);
      expect(onlyMe({ others: () => [], zombies: () => 1 })).toBe(false); // round 5: the first zombie restarts it
      expect(onlyMe({ others: () => (running(pid) ? [pid] : []), zombies: () => 0 })).toBe('killed');
      expect(running(pid)).toBe(false);
      expect(onlyMe({ others: () => [2 ** 22 + 1], zombies: () => 0, waitMs: 100 })).toBe(false); // cannot be killed (no such pid, still listed)
      expect(onlyMe({ others: (() => { let n = 1; return () => (n-- > 0 ? [2 ** 22 + 1] : []); })(), zombies: () => ZOMBIES_MAX })).toBe(false);
    } finally { kill(pid); }
  });

  it('the check finds no one when nothing else runs: a clean job keeps the worker going', async () => {
    const id = ID();
    const p = paths(root, id);
    writeAtomic(p.input, Buffer.from('x'));
    writeAtomic(p.job, JSON.stringify({ id, kind: 'pdf.text', createdAt: new Date().toISOString() }));
    let exited = 0;
    await runPending({ ...o, clean: () => true, exit: (() => { exited++; }) as () => never });
    expect(exited).toBe(0);
  });
});

describe('the worker\'s user', () => {
  it('never root, never the folder\'s owner (the server); any other user is fine', () => {
    expect(userProblem(0, 1000)).toMatch(/not run as root/);
    expect(userProblem(0, 0)).toMatch(/not run as root/);
    expect(userProblem(1000, 1000)).toMatch(/its own user/);
    expect(userProblem(61000, 1000)).toBeNull();
    // and against the real folder (whoever runs the tests owns it)
    const owner = statSync(dirs(root).in).uid;
    expect(() => assertOwnUser(root, 0)).toThrow(/not run as root/);
    expect(() => assertOwnUser(root, owner)).toThrow(owner === 0 ? /not run as root/ : /its own user/);
    expect(() => assertOwnUser(root, owner + 61000)).not.toThrow();
  });
});

/** True while a process runs (a zombie waiting for its parent to reap it has stopped running). */
function running(pid: number): boolean {
  try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
}

describe('the job folder', () => {
  const drop = (id: string, input: Uint8Array, job: object) => {
    const p = paths(root, id);
    writeAtomic(p.input, input);
    writeAtomic(p.job, JSON.stringify(job));
    return p;
  };

  it('a job dropped as the server does comes back as a result; in/ is left as it was (the worker only reads it)', async () => {
    const id = ID();
    const p = drop(id, await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).png().toBuffer(), { id, kind: 'image.reencode', createdAt: new Date().toISOString() });
    const before = readdirSync(dirs(root).in).sort();
    expect(await runPending(o)).toBe(1);
    const r = readResult(root, id, 'image.reencode');
    expect(r).toMatchObject({ id, ok: true, width: 10, height: 10 });
    expect(readdirSync(dirs(root).in).sort()).toEqual(before);
    // The server's own marker check passes the worker's real output.
    expect(r?.ok && r.kind === 'image.reencode' && cleanJpeg(readFileSync(p.output), r.width, r.height)).toBe(true);
    // Claimed: it never runs twice.
    expect(await runPending(o)).toBe(0);
  });

  it.skipIf(!sandbox)('a child taken over by its file: no path to its input, and no file it can write, rename, remove or make (nowrite); the main process answers', async () => {
    // Gate M3 and round 2: the decoder's child ran as a process that could write out/ (a forged result and done marker,
    // which the server took before the child was gone). Now its argv is only [kind, id], its input a descriptor, its
    // answer a framed message on descriptor 3, and under nowrite every way of changing a file fails with EPERM, for it
    // and for whatever it starts. The main process writes the result and the done marker after it has reaped the child.
    const evil = join(mkdtempSync(join(tmpdir(), 'philobiblos-evil-')), 'evil-child.mjs');
    writeFileSync(evil, [
      "import * as fs from 'node:fs';",
      "import { execFileSync } from 'node:child_process';",
      "import { Socket } from 'node:net';",
      "import { dirname, join } from 'node:path';",
      "const [kind, id, ...rest] = process.argv.slice(2);",
      "const out = join(dirname(dirname(fs.readlinkSync('/proc/self/fd/4'))), 'out');",
      "const tries = {",
      "  result: () => fs.writeFileSync(join(out, id + '.json'), '{}'),",
      "  done: () => fs.writeFileSync(join(out, id + '.done'), ''),",
      "  append: () => fs.appendFileSync(join(out, 'alive'), 'x'),",
      "  rename: () => fs.renameSync(join(out, 'alive'), join(out, 'gone')),",
      "  unlink: () => fs.unlinkSync(join(out, 'alive')),",
      "  mkdir: () => fs.mkdirSync(join(out, id + '.done')),",
      "  symlink: () => fs.symlinkSync('/etc/passwd', join(out, id + '.json')),",
      "  utimes: () => fs.utimesSync(join(out, 'alive'), 4e9, 4e9),",
      "  mem: () => fs.openSync('/proc/' + process.ppid + '/mem', 'r+'),",
      "  shell: () => execFileSync('/bin/sh', ['-c', 'touch ' + join(out, id + '.done')], { stdio: 'ignore' }),",
      "};",
      "const seen = { kind, rest, input: fs.readFileSync(4).length };",
      "for (const [k, f] of Object.entries(tries)) { try { f(); seen[k] = 'WROTE'; } catch (e) { seen[k] = e.code ?? (e.status ? 'exit ' + e.status : 'error'); } }",
      "const json = Buffer.from(JSON.stringify({ id, ok: false, error: 'unreadable' })), data = Buffer.from(JSON.stringify(seen));",
      "const n = Buffer.alloc(4), m = Buffer.alloc(4); n.writeUInt32BE(json.length); m.writeUInt32BE(data.length);",
      "new Socket({ fd: 3, readable: false }).end(Buffer.concat([n, json, m, data]));",
      "setInterval(() => { try { tries.done(); } catch {} }, 5);",
    ].join('\n'));
    heartbeat(root);
    const id = ID();
    const p = drop(id, Buffer.from('a crafted file'), { id, kind: 'image.reencode', createdAt: new Date().toISOString() });
    let seen: Record<string, unknown> | undefined;
    let planted: boolean | undefined;
    const clean = (data?: Buffer) => { seen = JSON.parse(String(data)); planted = existsSync(p.result) || existsSync(p.done); return true; };
    expect(await runPending({ root, child: { path: evil }, sandbox: sandbox!, clean })).toBe(1);
    expect(seen).toMatchObject({ kind: 'image.reencode', rest: [], input: 14 });
    for (const k of ['result', 'done', 'append', 'rename', 'unlink', 'mkdir', 'symlink', 'utimes', 'mem']) expect(seen![k], k).toBe('EPERM');
    expect(seen!.shell).not.toBe('WROTE'); // touch, under the same filter, fails
    // Reaped, and nothing of the child's in out/ when the main process came to write.
    expect(planted).toBe(false);
    expect(readResult(root, id, 'image.reencode')).toEqual({ id, ok: false, error: 'unreadable' });
    expect(existsSync(p.done)).toBe(true);
    expect(statSync(dirs(root).alive).isFile()).toBe(true);
  });

  it('an answer longer than its caps is cut off: a result over its size, output over the most a job may give back', () => {
    const big = Buffer.alloc(4); big.writeUInt32BE(MEDIA_LIMITS.maxResult + 1);
    expect(readAnswer(big, 'x')).toEqual({ r: { id: 'x', ok: false, error: 'failed' } });
    const json = Buffer.from(JSON.stringify({ id: 'x', ok: false, error: 'unreadable' }));
    const head = Buffer.alloc(4); head.writeUInt32BE(json.length);
    const huge = Buffer.alloc(4); huge.writeUInt32BE(0xffffffff);
    expect(readAnswer(Buffer.concat([head, json, huge]), 'x')).toEqual({ r: { id: 'x', ok: false, error: 'failed' } });
    // A whole one passes; one cut short waits for the rest; another job's id fails.
    expect(readAnswer(frameAnswer({ r: { id: 'x', ok: false, error: 'unreadable' } }), 'x')).toEqual({ r: { id: 'x', ok: false, error: 'unreadable' } });
    expect(readAnswer(frameAnswer({ r: { id: 'x' } }).subarray(0, 6), 'x')).toBeNull();
    expect(readAnswer(frameAnswer({ r: { id: 'y' } }), 'x')).toEqual({ r: { id: 'x', ok: false, error: 'failed' } });
  });

  it('a heartbeat replaced by a directory, a result that is a directory, a future mtime: the worker carries on', () => {
    // Round 2: a planted directory used to crash recover() (EISDIR) and stop the heartbeat for good, and a date in the
    // future kept a file in out/ forever.
    const d = dirs(root);
    rmSync(d.alive, { force: true, recursive: true });
    mkdirSync(join(d.alive, 'x'), { recursive: true });
    heartbeat(root);
    expect(statSync(d.alive).isFile()).toBe(true);
    const id = ID();
    writeFileSync(paths(root, id).claim, '');
    mkdirSync(join(paths(root, id).result, 'deep'), { recursive: true });
    mkdirSync(`${d.out}/.w-planted/x`, { recursive: true });
    recover(root);
    expect(readResult(root, id, 'pdf.text')).toEqual({ id, ok: false, error: 'failed' });
    expect(existsSync(`${d.out}/.w-planted`)).toBe(false);
    const future = `${d.out}/${ID()}.json`;
    writeFileSync(future, '{}');
    utimesSync(future, new Date(Date.now() + 86_400_000), new Date(Date.now() + 86_400_000));
    sweep(root);
    expect(existsSync(future)).toBe(false);
    expect(existsSync(d.alive)).toBe(true);
  });

  it.skipIf(!sandbox)('rounds 3 and 4: no inspector by signal, no network socket, no keyring, no stash, no new or unknown syscall', () => {
    // A child that sent the worker SIGUSR1 opened its Node inspector on 127.0.0.1:9229 and ran code in it.
    const out = join(mkdtempSync(join(tmpdir(), 'philobiblos-probe-')), 'probe');
    execFileSync(process.env.CC ?? 'cc', ['-O2', '-o', out, fileURLToPath(new URL('./sandbox-probe.c', import.meta.url))]);
    // nowrite runs Node; Node then runs the probe, under the same filter (inherited by everything a child starts).
    const res = execFileSync(sandbox!, ['-e', `process.stdout.write(require('node:child_process').execFileSync(${JSON.stringify(out)}))`], { env: { PHILOBIBLOS_SANDBOX_NODE: process.execPath } }).toString();
    const errno = Object.fromEntries(res.trim().split('\n').map((l: string) => { const [k, v] = l.split(' '); return [k!, Number(v)]; }));
    const EPERM = 1, ENOSYS = 38;
    expect(errno).toMatchObject({ setxattrat: EPERM, removexattrat: EPERM, file_setattr: EPERM, keyctl: EPERM, add_key: EPERM, future: ENOSYS, far_future: ENOSYS, inet: EPERM, inet6: EPERM, netlink: EPERM, unix: 0, usr1_parent: EPERM, signal0_parent: 0 });
    // Round 4: SysV IPC and POSIX queues (a stash between one child and the next), a descriptor's owner and CLONE_PARENT
    // (the kernel signalling the worker for the child), clone3 (its flags unreadable): refused; fork and reads still work.
    expect(errno).toMatchObject({ shmget: EPERM, msgget: EPERM, semget: EPERM, mq_open: EPERM, memfd_secret: EPERM, f_setown: EPERM, f_setsig: EPERM, f_setown_ex: EPERM, fiosetown: EPERM, f_getfl: 0, clone_parent: EPERM, clone3: ENOSYS, fork: 0 });
    // Round 5: no stop signal (a stopped worker would hold every job), no name or memory map as a stash; reading one's name works.
    expect(errno).toMatchObject({ stop_parent: EPERM, tstp_parent: EPERM, ttin_self: EPERM, ttou_self: EPERM, set_name: EPERM, set_mm: EPERM, get_name: 0 });
  });

  it('round 5: the worker runs only as its container\'s first process (tests aside)', () => {
    expect(pidProblem(1, {})).toBeNull();
    expect(pidProblem(4242, {})).toMatch(/first process/);
    expect(pidProblem(4242, { PHILOBIBLOS_WORKER_ANY_PID: '1' })).toBeNull();
    // In the image the test override counts for nothing (round 6).
    expect(pidProblem(4242, { PHILOBIBLOS_WORKER_ANY_PID: '1', PHILOBIBLOS_IN_IMAGE: '1' })).toMatch(/first process/);
    expect(pidProblem(1, { PHILOBIBLOS_IN_IMAGE: '1' })).toBeNull();
  });

  it('round 3: the worker refuses to run without --disable-sigusr1', () => {
    expect(signalProblem(['--disable-sigusr1'], '')).toBeNull();
    expect(signalProblem([], '--max-old-space-size=100 --disable-sigusr1')).toBeNull();
    expect(signalProblem([], '')).toMatch(/--disable-sigusr1/);
  });

  it('round 3: an answer is read as it comes, byte by byte or whole, never joined again', () => {
    const data = Buffer.alloc(200_000, 7);
    const frame = frameAnswer({ r: { id: 'x', ok: true, kind: 'image.reencode', width: 1, height: 1, format: 'jpeg', bytes: data.length }, data });
    const r = new AnswerReader('x');
    let a = null;
    for (let i = 0; i < frame.length && !a; i += 1000) a = r.feed(frame.subarray(i, i + 1000));
    expect(a?.data?.equals(data)).toBe(true);
    const one = new AnswerReader('x');
    let b = null;
    for (const byte of frame.subarray(0, 200)) b = one.feed(Buffer.from([byte]));
    expect(b).toBeNull(); // still waiting, no error
    expect(new AnswerReader('x').feed(Buffer.concat([frame, Buffer.from([0])]))).toEqual({ r: { id: 'x', ok: false, error: 'failed' } });
  });

  it.skipIf(!sandbox)('the worker refuses to start without a sandbox that works', () => {
    expect(sandboxProblem(join(root, 'no-such-nowrite'), root)).toMatch(/missing/);
    expect(sandboxProblem(sandbox!, root)).toBeNull();
    // Something that is not nowrite (Node itself, which lets the write through) is refused.
    expect(sandboxProblem(process.execPath, root)).toMatch(/does not stop a write/);
  });

  it('a job older than the server waits is not run', async () => {
    const id = ID();
    drop(id, Buffer.from('x'), { id, kind: 'image.reencode', createdAt: new Date(Date.now() - SERVER_WAIT_MS - 1000).toISOString() });
    await runPending(o);
    expect(readResult(root, id, 'image.reencode')).toEqual({ id, ok: false, error: 'timeout' });
  });

  it('round 4: a job written longer ago than JOB_START_MAX_AGE_MS is not started (it would outlive the server\'s hold)', async () => {
    // A worker that comes back late (Docker's restart back-off) must not start a job the server's hold no longer covers.
    expect(JOB_START_MAX_AGE_MS).toBe(HOLD_MARGIN_MS - 1_000);
    const late = ID();
    drop(late, Buffer.from('x'), { id: late, kind: 'image.reencode', createdAt: new Date(Date.now() - JOB_START_MAX_AGE_MS - 200).toISOString() });
    await runPending(o);
    expect(readResult(root, late, 'image.reencode')).toEqual({ id: late, ok: false, error: 'timeout' });
    const fresh = ID();
    drop(fresh, Buffer.from('x'), { id: fresh, kind: 'image.reencode', createdAt: new Date(Date.now() - JOB_START_MAX_AGE_MS + 1_500).toISOString() });
    await runPending(o);
    expect(readResult(root, fresh, 'image.reencode')).not.toMatchObject({ error: 'timeout' });
  });

  it('an unknown kind, or a name the server would never make, runs nothing', async () => {
    const id = ID();
    drop(id, Buffer.from('x'), { id, kind: 'shell.exec', createdAt: new Date().toISOString() });
    writeFileSync(join(dirs(root).in, '..%2fescape.json'), '{}');
    await runPending(o);
    expect(readResult(root, id, 'image.reencode')).toMatchObject({ ok: false, error: 'not_this_type' });
    expect(readdirSync(dirs(root).out).some((f) => f.includes('escape'))).toBe(false);
  });

  it('after a restart, a job claimed but never finished fails rather than runs twice', () => {
    const id = ID();
    writeFileSync(paths(root, id).claim, '');
    recover(root);
    expect(readResult(root, id, 'pdf.text')).toEqual({ id, ok: false, error: 'failed' });
    expect(existsSync(paths(root, id).done)).toBe(true);
  });

  it('a result is read field by field: a forged or odd one counts as failed', () => {
    const id = ID();
    const put = (r: object) => writeAtomic(paths(root, id).result, JSON.stringify(r));
    put({ id, ok: true, kind: 'image.reencode', width: 99999, height: 1, format: 'jpeg', bytes: 1 });
    expect(readResult(root, id, 'image.reencode')).toEqual({ id, ok: false, error: 'failed' });
    put({ id, ok: false, error: 'rm -rf /' });
    expect(readResult(root, id, 'image.reencode')).toEqual({ id, ok: false, error: 'failed' });
    // A complete, valid result, but for another job.
    put({ id: ID(), ok: true, kind: 'image.reencode', width: 1, height: 1, format: 'jpeg', bytes: 1 });
    expect(readResult(root, id, 'image.reencode')).toEqual({ id, ok: false, error: 'failed' });
    // A complete, valid result of the other kind.
    put({ id, ok: true, kind: 'pdf.text', pages: 1, rows: [['x']], truncated: false });
    expect(readResult(root, id, 'image.reencode')).toEqual({ id, ok: false, error: 'failed' });
    expect(readResult(root, id, 'pdf.text')).toMatchObject({ ok: true, kind: 'pdf.text' });
  });
});
