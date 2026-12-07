// The second security gate's outsider findings (~/.cache/gate2-outside's scripts as regression tests): sign-in steps
// without a store to fill, the edge refused when the container's surroundings are unknown, old cookie names only for
// sessions made before the cutover (test/auth.test.ts), and a deadline for every body but a share's upload.
import { mkdtempSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { SignInSteps } from '../src/auth/webauthn';
import { loadConfig } from '../src/config';
import { openDb } from '../src/db/open';
import { edgeHopProblem, readSurroundings } from '../src/net/networks';
import { parseTrustedProxy } from '../src/net/proxy';
import { ORIGIN, fakeWebAuthn, household } from './helpers';

describe('gate round 2 (outside N1): sign-in steps keep no state a flood could fill', () => {
  it('a step works once, for the client it was made for, until it expires; a forged or altered one never', () => {
    const steps = new SignInSteps(120_000, 3);
    const id = steps.issue('challenge-1', 'client-a', 1_000);
    expect(steps.take(id, 'client-b', 2_000)).toBeNull(); // another client
    const held = steps.take(id, 'client-a', 2_000);
    expect(held).toMatchObject({ challenge: 'challenge-1' });
    expect(steps.take(id, 'client-a', 2_000)).toBeNull(); // held while it is verified
    expect(steps.spend((held as { key: string }).key, 'client-a', 2_000)).toBe(true);
    expect(steps.take(id, 'client-a', 2_000)).toBeNull(); // once
    const late = steps.issue('challenge-2', 'client-a', 1_000);
    expect(steps.take(late, 'client-a', 1_000 + 120_001)).toBeNull(); // expired
    const [body, mac] = steps.issue('challenge-3', 'client-a', 1_000).split('.');
    const other = Buffer.from(JSON.stringify({ c: 'mine', e: 100_000 })).toString('base64url');
    expect(steps.take(`${other}.${mac}`, 'client-a', 2_000)).toBeNull();
    expect(steps.take(`${body}.${mac}x`, 'client-a', 2_000)).toBeNull();
    expect(new SignInSteps().take(`${body}.${mac}`, 'client-a', 2_000)).toBeNull(); // another server's secret
  });
  it('1500 options from 250 addresses leave the household\'s sign-in working', async () => {
    const db = household();
    const cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: mkdtempSync(join(tmpdir(), 'gate2-outside-')), PHILOBIBLOS_EGRESS: 'off' });
    const { app } = await buildApp(cfg, db, { webauthn: fakeWebAuthn() });
    // The rate limit stops one address; with no store, many addresses cost the server nothing kept.
    for (let i = 0; i < 1500; i++) {
      await app.inject({ method: 'POST', url: '/api/auth/sign-in/options', headers: { origin: ORIGIN }, remoteAddress: `198.51.100.${i % 250}` });
    }
    const o = (await app.inject({ method: 'POST', url: '/api/auth/sign-in/options', headers: { origin: ORIGIN }, remoteAddress: '192.0.2.7' }));
    expect(o.statusCode).toBe(200);
    await app.close();
  });
});

describe('gate round 2 (outside N2): the edge is refused when the container\'s surroundings are unknown', () => {
  // A container on a bridge 172.18.0.0/16, its gateway 172.18.0.1 (the route file as Docker gives it).
  const route = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\neth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\neth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n';
  const sys = (ipv6: 'present' | 'missing' | 'denied', v4 = true) => ({
    exists: (p: string) => p === '/.dockerenv', interfaces: () => [{ cidr: '172.18.0.5/16', internal: false }] as never,
    read: (f: string) => {
      if (f === '/proc/net/route') { if (v4) return route; throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); }
      if (ipv6 === 'present') return '';
      throw Object.assign(new Error(ipv6), { code: ipv6 === 'missing' ? 'ENOENT' : 'EACCES' });
    },
  });
  it('ipv6.disable=1: the IPv4 gateway is still read, and refused as the edge', () => {
    expect(edgeHopProblem(readSurroundings(sys('missing')), parseTrustedProxy('172.18.0.1'))).toMatch(/gateway/);
    expect(edgeHopProblem(readSurroundings(sys('missing')), parseTrustedProxy('172.18.0.9'))).toBeNull();
    expect(edgeHopProblem(readSurroundings(sys('present')), parseTrustedProxy('172.18.0.1'))).toMatch(/gateway/);
  });
  it('surroundings that could not be read: any edge is refused', () => {
    expect(edgeHopProblem(readSurroundings(sys('denied')), parseTrustedProxy('172.18.0.9'))).toMatch(/could not be read/);
    expect(edgeHopProblem(readSurroundings(sys('present', false)), parseTrustedProxy('172.18.0.9'))).toMatch(/could not be read/);
    expect(edgeHopProblem(readSurroundings(sys('missing')), parseTrustedProxy('fd00::9'))).toMatch(/could not be read/);
  });
});

describe('gate round 2 (outside, slow bodies): every body but a share\'s upload has a short deadline', () => {
  it('a body sent a byte at a time is cut at the deadline, an unauthorised share upload\'s too', async () => {
    const db = openDb(':memory:');
    const cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: mkdtempSync(join(tmpdir(), 'gate2-outside-')), PHILOBIBLOS_EGRESS: 'off' });
    const { app } = await buildApp(cfg, db, { webauthn: fakeWebAuthn(), bodyDeadlineMs: 300 });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    const slow = (path: string) => new Promise<number>((resolve) => {
      const t0 = Date.now();
      const s = connect({ host: '127.0.0.1', port }, () => s.write(`POST ${path} HTTP/1.1\r\nHost: localhost\r\nOrigin: ${ORIGIN}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{`));
      s.on('data', () => {});
      s.on('error', () => {});
      s.on('close', () => resolve(Date.now() - t0));
      setTimeout(() => { s.destroy(); }, 1_500);
    });
    const [signIn, share] = await Promise.all([slow('/api/auth/sign-in/options'), slow('/api/shares')]);
    expect(signIn).toBeLessThan(1_200);
    // Round 3: a share upload without a token or session is no exception (test/gate3-outside.test.ts has one that is).
    expect(share).toBeLessThan(1_200);
    await app.close();
  });
});
