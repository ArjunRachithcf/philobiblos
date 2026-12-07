// The fourth security gate's outsider finding (~/.cache/gate4-outside/scripts/slowread2.py as a regression test): a
// client that asks for a large file and stops reading no longer holds its connection; the socket goes after
// SOCKET_IDLE_MS without a byte either way (app.ts connectionTimeout).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHARE_UPLOADS } from '../src/shares/shares';
import { buildApp, SOCKET_IDLE_MS } from '../src/app';
import { loadConfig } from '../src/config';
import { fakeWebAuthn, household } from './helpers';

describe('gate round 4 (outside S1): a reader that stops reading is let go', () => {
  it('a 4 MB file to a client that reads nothing: the socket is destroyed once idle', async () => {
    const base = mkdtempSync(join(tmpdir(), 'gate4-outside-'));
    const web = join(base, 'web');
    mkdirSync(join(web, 'assets'), { recursive: true });
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>x</title>');
    writeFileSync(join(web, 'assets', 'app-4m.js'), Buffer.alloc(4 * 1024 * 1024, 0x61));
    const cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: join(base, 'data'), PHILOBIBLOS_EGRESS: 'off', PHILOBIBLOS_WEB_DIR: web });
    const { app } = await buildApp(cfg, household(), { webauthn: fakeWebAuthn(), socketIdleMs: 500 });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    const t0 = Date.now();
    let got = 0;
    const closedAfter = await new Promise<number>((resolve) => {
      const s = connect({ host: '127.0.0.1', port }, () => {
        s.write('GET /assets/app-4m.js HTTP/1.1\r\nHost: localhost\r\n\r\n');
        s.pause(); // never reads: the server's writes stall once the buffers are full
      });
      s.on('error', () => {});
      s.on('close', () => resolve(Date.now() - t0));
      // The server ends it from its side; the client only sees that once it looks.
      setTimeout(() => { s.on('data', (d: Buffer) => { got += d.length; }); s.resume(); }, 2_000);
      setTimeout(() => { s.destroy(); resolve(-1); }, 8_000);
    });
    expect(closedAfter).toBeGreaterThan(0);
    expect(closedAfter).toBeLessThan(8_000);
    // The client got far less than the file: the server gave up on it, it did not finish sending.
    expect(got).toBeLessThan(4 * 1024 * 1024);
    await app.close();
  }, 15_000);
  it('idle means no byte either way, longer than a share upload\'s own idle limit', () => {
    expect(SOCKET_IDLE_MS).toBe(60_000);
    expect(SOCKET_IDLE_MS).toBeGreaterThan(SHARE_UPLOADS.idleMs);
  });
});
