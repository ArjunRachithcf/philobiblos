// The third security gate's outsider findings (~/.cache/gate3-outside's scripts as regression tests): a sign-in step is
// remembered only once it signed someone in, a few per client; a body's deadline holds until the request has ended,
// whatever the reply; a share's upload is spared it only once its token or session passed.
import { mkdtempSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { SESSION_COOKIE, createSession } from '../src/auth/sessions';
import { SIGN_IN_PER_CLIENT, SignInSteps } from '../src/auth/webauthn';
import { loadConfig } from '../src/config';
import { ORIGIN, fakeWebAuthn, household } from './helpers';

describe('gate round 3 (outside 1): failed sign-ins fill nothing', () => {
  it('a step that fails is released, not remembered; one client holds only a few at once', () => {
    const steps = new SignInSteps(120_000, 2, { inFlight: 2, used: 1 });
    // Ten MAC-valid steps that fail: none of them is kept.
    for (let i = 0; i < 10; i++) {
      const h = steps.take(steps.issue(`c${i}`, 'flood', 0), 'flood', 1);
      expect(h).toMatchObject({ challenge: `c${i}` });
      steps.release((h as { key: string }).key);
    }
    // A real sign-in from elsewhere still has room.
    const ok = steps.take(steps.issue('mine', 'alex', 0), 'alex', 1) as { key: string };
    expect(steps.spend(ok.key, 'alex', 1)).toBe(true);
    // In flight at once, per client: past the cap, 'full'.
    expect(steps.take(steps.issue('a', 'flood', 0), 'flood', 1)).toMatchObject({ challenge: 'a' });
    expect(steps.take(steps.issue('b', 'flood', 0), 'flood', 1)).toMatchObject({ challenge: 'b' });
    expect(steps.take(steps.issue('c', 'flood', 0), 'flood', 1)).toBe('full');
    // Used ones, per client: past the cap the sign-in is refused, never forgotten.
    const second = steps.take(steps.issue('again', 'alex', 0), 'alex', 1) as { key: string };
    expect(steps.spend(second.key, 'alex', 1)).toBe(false);
    expect(SIGN_IN_PER_CLIENT.inFlight).toBeGreaterThan(0);
  });
  it('through the app: a wrong passkey does not use the step up; the right one then signs in, once', async () => {
    const db = household();
    const cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: mkdtempSync(join(tmpdir(), 'gate3-outside-')), PHILOBIBLOS_EGRESS: 'off' });
    const { app } = await buildApp(cfg, db, { webauthn: fakeWebAuthn() });
    const o = (await app.inject({ method: 'POST', url: '/api/auth/sign-in/options', headers: { origin: ORIGIN } })).json();
    const verify = (challenge: string) => app.inject({ method: 'POST', url: '/api/auth/sign-in/verify', headers: { origin: ORIGIN }, payload: { challengeId: o.challengeId, response: { id: 'pk1', challenge } } });
    expect((await verify('wrong')).statusCode).toBe(401);
    expect((await verify(o.options.challenge)).statusCode).toBe(200);
    expect((await verify(o.options.challenge)).statusCode).toBe(401); // replayed
    await app.close();
  });
});

describe('gate round 3 (outside 2): a body\'s deadline holds until the request ended', () => {
  async function server() {
    const db = household();
    const cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: mkdtempSync(join(tmpdir(), 'gate3-outside-')), PHILOBIBLOS_EGRESS: 'off' });
    const { app } = await buildApp(cfg, db, { webauthn: fakeWebAuthn(), bodyDeadlineMs: 300 });
    await app.listen({ host: '127.0.0.1', port: 0 });
    return { app, db, port: (app.server.address() as AddressInfo).port };
  }
  const slow = (port: number, head: string) => new Promise<number>((resolve) => {
    const t0 = Date.now();
    const s = connect({ host: '127.0.0.1', port }, () => s.write(head));
    s.on('data', () => {});
    s.on('error', () => {});
    s.on('close', () => resolve(Date.now() - t0));
    setTimeout(() => s.destroy(), 2_000);
  });
  it('a reply before the body ended (an early 401) closes the connection, not later than the deadline', async () => {
    const { app, port } = await server();
    // No session: the route answers at once, the body never comes.
    const t = await slow(port, `POST /api/people HTTP/1.1\r\nHost: localhost\r\nOrigin: ${ORIGIN}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{`);
    expect(t).toBeLessThan(1_000);
    await app.close();
  });
  it('a share upload without a valid token or session gets the same deadline; with one, its own limits', async () => {
    const { app, db, port } = await server();
    const head = (auth: string) => `POST /api/shares HTTP/1.1\r\nHost: localhost\r\nOrigin: ${ORIGIN}\r\n${auth}Content-Type: multipart/form-data; boundary=b\r\nContent-Length: 100000\r\n\r\n--b\r\n`;
    expect(await slow(port, head('Authorization: Bearer not-a-token\r\n'))).toBeLessThan(1_000);
    expect(await slow(port, head(''))).toBeLessThan(1_000);
    const cookie = `${SESSION_COOKIE}=${createSession(db, 'p_alex').token}`;
    expect(await slow(port, head(`Cookie: ${cookie}\r\n`))).toBeGreaterThanOrEqual(1_900);
    await app.close();
  });
});
