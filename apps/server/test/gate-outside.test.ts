// The first security gate's outsider findings (~/.cache/gate-outside's scripts as regression tests): the identity
// headers once each and the name as the edge encodes it, the sign-in steps' store per client and never evicted,
// PHILOBIBLOS_EGRESS=off stopping mail too, an edge that is no hop, and the data folder its user's alone.
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { CHALLENGE_LIMITS, Challenges } from '../src/auth/webauthn';
import { loadConfig } from '../src/config';
import { openDb } from '../src/db/open';
import { edgeName, resolveIdentity } from '../src/identity';
import { refreshMail } from '../src/mail/job';
import { edgeHopProblem, NO_SURROUNDINGS } from '../src/net/networks';
import { parseTrustedProxy } from '../src/net/proxy';
import { CFG, fakeBox } from './mailkit';
import { ORIGIN, fakeWebAuthn, household } from './helpers';

const hl = { mode: 'homerslab' as const, trustedProxy: parseTrustedProxy('172.30.0.2') };
const raw = (...pairs: [string, string][]) => pairs.flat();

describe('gate (outside #1): an identity header sent twice is no identity', () => {
  it('Node joins a repeated header with ", "; the raw list shows it, and the request has no identity', () => {
    const joined = { 'x-homerslab-person': 'victim, attacker', 'x-homerslab-role': 'admin' };
    expect(resolveIdentity(hl, '172.30.0.2', joined, raw(['X-HomersLab-Person', 'victim'], ['X-HomersLab-Person', 'attacker'], ['X-HomersLab-Role', 'admin']))).toBeNull();
    // a comma in the id is what a joined repeat looks like: never an id
    expect(resolveIdentity(hl, '172.30.0.2', joined, raw(['X-HomersLab-Person', 'victim, attacker'], ['X-HomersLab-Role', 'admin']))).toBeNull();
    for (const h of ['X-HomersLab-Role', 'X-HomersLab-Name', 'X-HomersLab-Email', 'X-HomersLab-Auth-Time']) {
      expect(resolveIdentity(hl, '172.30.0.2', { 'x-homerslab-person': 'p1' }, raw(['X-HomersLab-Person', 'p1'], [h, 'a'], [h.toLowerCase(), 'b']))).toBeNull();
    }
    expect(resolveIdentity(hl, '172.30.0.2', { 'x-homerslab-person': 'p1', 'x-homerslab-role': 'adult' }, raw(['X-HomersLab-Person', 'p1'], ['X-HomersLab-Role', 'adult'])))
      .toMatchObject({ externalId: 'p1', role: 'adult' });
  });
  it('through the app: a repeated X-HomersLab-Role from the edge is refused (401), not merged', async () => {
    const cfg = loadConfig({ PHILOBIBLOS_MODE: 'homerslab', PHILOBIBLOS_EDGE_IDENTITY: 'homerslab-v1', PHILOBIBLOS_TRUSTED_PROXY: '127.0.0.1', PHILOBIBLOS_ORIGIN: ORIGIN, PHILOBIBLOS_DATA_DIR: '/nonexistent' });
    const a = await buildApp(cfg, household(), { webauthn: fakeWebAuthn() });
    const r = await a.app.inject({ url: '/api/me', headers: { 'x-homerslab-person': 'hl-alex', 'x-homerslab-role': ['admin', 'admin'] } });
    expect(r.statusCode).toBe(401);
    expect((await a.app.inject({ url: '/api/me', headers: { 'x-homerslab-person': 'hl-alex', 'x-homerslab-role': 'admin' } })).statusCode).toBe(200);
    await a.app.close();
  });
});

describe('gate (outside #5): X-HomersLab-Name is percent-encoded UTF-8, one plain line', () => {
  it('decodes it, takes plain ASCII as it is, and refuses what is not a name', () => {
    expect(edgeName('Zo%C3%AB%20M%C3%BCller')).toBe('Zoë Müller');
    expect(edgeName('Sam')).toBe('Sam');
    expect(edgeName('ZoÃ«')).toBeNull(); // raw UTF-8 bytes, read as Latin-1
    expect(edgeName('%E2%80%AEevil')).toBeNull(); // a bidi override
    expect(edgeName('a%0Ab')).toBeNull(); // a line break
    expect(edgeName('%C3')).toBeNull(); // cut UTF-8
    expect(edgeName('100%')).toBeNull(); // a bare % is no escape
    expect(edgeName(null)).toBeNull();
    // cut at 60 code points, never inside a surrogate pair
    const long = edgeName(encodeURIComponent('😀'.repeat(70)))!;
    expect(Array.from(long)).toHaveLength(60);
    expect(long).toBe('😀'.repeat(60));
  });
  it('a name that is not one becomes the one they had, or "Someone"', () => {
    expect(resolveIdentity(hl, '172.30.0.2', { 'x-homerslab-person': 'p1', 'x-homerslab-name': 'ZoÃ«' })).toMatchObject({ name: null });
  });
});

describe('gate (outside #2): sign-in steps are kept per client, apart by kind, and never evicted', () => {
  it('a flood from many addresses fills its own share and is refused; the victim\'s step stays', () => {
    const c = new Challenges(5 * 60_000, 50, 5);
    const victim = c.put({ challenge: 'v', kind: 'sign-in' }, 0, 'a:192.0.2.1')!;
    let refused = 0;
    for (let i = 0; i < 200; i++) if (!c.put({ challenge: `x${i}`, kind: 'sign-in' }, 0, `a:198.51.100.${i % 60}`)) refused++;
    expect(refused).toBeGreaterThan(0);
    expect(c.take(victim, 'sign-in', 1)).toMatchObject({ challenge: 'v' });
  });
  it('one client gets at most its share; enrolments and join steps have a store of their own', () => {
    const c = new Challenges(5 * 60_000, 1000, 3);
    for (let i = 0; i < 3; i++) expect(c.put({ challenge: `s${i}`, kind: 'sign-in' }, 0, 'a:203.0.113.9')).toEqual(expect.any(String));
    expect(c.put({ challenge: 's3', kind: 'sign-in' }, 0, 'a:203.0.113.9')).toBeNull();
    expect(c.put({ challenge: 'e', kind: 'enrol' }, 0, 'a:203.0.113.9')).toEqual(expect.any(String));
    // expired steps make room again
    expect(c.put({ challenge: 's4', kind: 'sign-in' }, 5 * 60_000 + 1, 'a:203.0.113.9')).toEqual(expect.any(String));
    expect(CHALLENGE_LIMITS.perClient).toBeLessThan(CHALLENGE_LIMITS.max);
  });
  it('through the app: past its share a client gets 429, and another client still gets a step', async () => {
    const a = await buildApp(loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: '/nonexistent' }), household(), { webauthn: fakeWebAuthn() });
    const step = (ip: string) => a.app.inject({ method: 'POST', url: '/api/auth/sign-in/options', remoteAddress: ip, headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: '{}' });
    const codes: number[] = [];
    for (let i = 0; i < CHALLENGE_LIMITS.perClient + 1; i++) codes.push((await step('192.0.2.7')).statusCode);
    expect(codes.slice(0, CHALLENGE_LIMITS.perClient).every((s) => s === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
    expect((await step('192.0.2.8')).statusCode).toBe(200);
    await a.app.close();
  });
});

describe('gate (outside #3): PHILOBIBLOS_EGRESS=off stops mail too', () => {
  it('SMTP counts as unset (no code mail, the rule not offered), and the mailbox is not read', async () => {
    const env = { PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: '/nonexistent', PHILOBIBLOS_SMTP_HOST: 'smtp.example.org', PHILOBIBLOS_SMTP_USER: 'u', PHILOBIBLOS_SMTP_PASSWORD: 'p', PHILOBIBLOS_SMTP_FROM: 'join@example.org' };
    expect(loadConfig(env).smtp).not.toBeNull();
    expect(loadConfig({ ...env, PHILOBIBLOS_EGRESS: 'off' }).smtp).toBeNull();
    const box = fakeBox([]);
    let opened = 0;
    const r = await refreshMail(household(), { ...CFG, egress: false }, { open: async () => { opened++; return box; } });
    expect(r).toMatchObject({ status: 'blocked', detail: expect.stringMatching(/PHILOBIBLOS_EGRESS=off/) });
    expect(opened).toBe(0);
  });
});

describe('gate (outside #4): under HomersLab the edge is never loopback or the container\'s gateway', () => {
  it('refused at start (main.ts), whatever else the address is', () => {
    expect(edgeHopProblem(NO_SURROUNDINGS, parseTrustedProxy('127.0.0.1'))).toMatch(/loopback/);
    expect(edgeHopProblem(NO_SURROUNDINGS, parseTrustedProxy('::1'))).toMatch(/loopback/);
    const container = { container: true, known: true, hops: ['172.20.0.1'], onLink: [] };
    expect(edgeHopProblem(container, parseTrustedProxy('172.20.0.1'))).toMatch(/gateway/);
    expect(edgeHopProblem(container, parseTrustedProxy('172.20.0.5'))).toBeNull();
  });
});

describe('gate (outside, L3): the database is its user\'s alone', () => {
  it('0600, whatever the umask', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gate-perm-'));
    const old = process.umask(0o022);
    try { openDb(join(dir, 'db.sqlite')); } finally { process.umask(old); }
    expect(statSync(join(dir, 'db.sqlite')).mode & 0o777).toBe(0o600);
  });
});
