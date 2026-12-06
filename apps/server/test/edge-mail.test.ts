// The mail-domain rule under HomersLab (ADR 0011, philobiblos#34 slice 4b): the address the edge passes as verified
// (X-HomersLab-Email, ArjunRachithcf/homeward#248), read only when the manifest asks for it (homerslab-v2, email: true)
// and only from PHILOBIBLOS_TRUSTED_PROXY, never one a person types. Without the header the rule never matches (the
// person waits); a match is an adult, never an admin; the address is kept as in slice 4a. Every name, id, domain and
// address is invented.
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { eq } from 'drizzle-orm';
import { parse } from 'yaml';
import { buildApp, type BuiltApp } from '../src/app';
import { WAITING_ANSWER } from '../src/auth/hook';
import { EDGE_ASKS, EDGE_IDENTITY, loadConfig } from '../src/config';
import type { Db } from '../src/db/open';
import * as t from '../src/db/schema';
import { EdgeMailError, arriveFromEdge, edgeMailDomain, setEdgeMailDomain } from '../src/household/edge-mail';
import { RULE_ROLE } from '../src/household/join-links';
import { WAITING, approve, decline, lapseWaiting } from '../src/household/waiting';
import { EDGE_MAIL_ADDRESS, edgeMailAddress, resolveIdentity } from '../src/identity';
import type { Egress } from '../src/net/egress';
import { parseTrustedProxy } from '../src/net/proxy';
import { ORIGIN, RFC8291_UA_KEY, TEST_SEALING_KEY, fakeWebAuthn, household, nowherePush } from './helpers';

const PROXY = '127.0.0.1';
const ELSEWHERE = '192.0.2.9';
const DOMAIN = 'family.example';
/** An invented list of public mail providers: anyone can have an address there. */
const listDir = mkdtempSync(pathJoin(tmpdir(), 'pb-4b-'));
const LIST = pathJoin(listDir, 'public.txt');
writeFileSync(LIST, '# invented\nfreemail.example\n');

const base = { PHILOBIBLOS_MODE: 'homerslab', PHILOBIBLOS_TRUSTED_PROXY: PROXY, PHILOBIBLOS_ORIGIN: ORIGIN, PHILOBIBLOS_DATA_DIR: '/nonexistent', PHILOBIBLOS_SEALING_KEY: TEST_SEALING_KEY, PHILOBIBLOS_PUBLIC_MAIL_DOMAINS_FILE: LIST };
/** The manifest's contract: homerslab-v2, the verified address asked. */
const asked = () => loadConfig({ ...base, PHILOBIBLOS_EDGE_IDENTITY: 'homerslab-v2' });
/** An edge on homerslab-v1: nothing asked beyond Person, Name and Role. */
const v1 = () => loadConfig({ ...base, PHILOBIBLOS_EDGE_IDENTITY: 'homerslab-v1' });
const standalone = () => loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: '/nonexistent', PHILOBIBLOS_SEALING_KEY: TEST_SEALING_KEY });

const hl = (person: string, name: string, role: string, email?: string | string[]) => ({
  'x-homerslab-person': person, 'x-homerslab-name': name, 'x-homerslab-role': role, ...(email !== undefined ? { 'x-homerslab-email': email } : {}),
});
const HL_ALEX = hl('hl-alex', 'Alex', 'admin');

let open: BuiltApp[] = [];
async function app(cfg = asked(), db = household(), push: Egress = nowherePush) {
  const b = await buildApp(cfg, db, { webauthn: fakeWebAuthn(), push });
  await b.app.ready();
  open.push(b);
  return { ...b, db };
}
afterEach(async () => { for (const b of open) await b.app.close(); open = []; });

const rule = (db: Db, domain: string | null) => {
  db.insert(t.householdSettings).values({ id: 1 }).onConflictDoNothing().run();
  db.update(t.householdSettings).set({ edgeMailDomain: domain }).where(eq(t.householdSettings.id, 1)).run();
};
const byExternal = (db: Db, externalId: string) => db.select().from(t.person).where(eq(t.person.externalId, externalId)).get();
const kept = (db: Db, personId: string) => db.select().from(t.joinRequest).where(eq(t.joinRequest.personId, personId)).get();
/** Every text cell of every table: an address must be nowhere once it is not kept. */
function everyCell(db: Db): string {
  const raw = (db as unknown as { $client: { prepare(s: string): { all(): Record<string, unknown>[] } } }).$client;
  const tables = raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((r) => String(r.name));
  return tables.map((n) => JSON.stringify(raw.prepare(`SELECT * FROM "${n}"`).all())).join('\n');
}

describe('the contract with the edge (homeward#248)', () => {
  it('the manifest asks homerslab-v2 with the verified mail address, and nothing else beyond v1', () => {
    const m = parse(readFileSync(new URL('../../../contracts/homerslab-app.yaml', import.meta.url), 'utf8'));
    expect(m.identity.edge).toBe(EDGE_IDENTITY);
    expect(EDGE_IDENTITY).toBe('homerslab-v2');
    expect(m.identity.email).toBe(true);
    expect(EDGE_ASKS).toEqual({ email: m.identity.email });
    // The sign-in time is homeward#253's, asked in its own slice: until then it is not asked (nor read).
    expect(m.identity).not.toHaveProperty('authTime');
  });

  it('homerslab-v2 tells the address; homerslab-v1 starts without it; any other contract stops the start', () => {
    expect(asked()).toMatchObject({ edgeIdentity: 'homerslab-v2', edgeEmail: true });
    expect(v1()).toMatchObject({ edgeIdentity: 'homerslab-v1', edgeEmail: false });
    expect(standalone()).toMatchObject({ edgeIdentity: null, edgeEmail: false });
    // A standalone PHILOBIBLOS_EDGE_IDENTITY means nothing.
    expect(loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: '/nonexistent', PHILOBIBLOS_EDGE_IDENTITY: 'homerslab-v2' })).toMatchObject({ edgeIdentity: null, edgeEmail: false });
    for (const e of ['homerslab-v3', 'homerslab-V2', ' homerslab-v2', '', 'homerslab-v2,homerslab-v1']) {
      expect(() => loadConfig({ ...base, PHILOBIBLOS_EDGE_IDENTITY: e }), e).toThrow(/PHILOBIBLOS_EDGE_IDENTITY/);
    }
  });

  it('on homerslab-v2 the public providers\' list is read, and one that cannot be read stops the start', () => {
    expect([...asked().publicMailDomains]).toEqual(['freemail.example']);
    expect(v1().publicMailDomains.size).toBe(0);
    expect(() => loadConfig({ ...base, PHILOBIBLOS_EDGE_IDENTITY: 'homerslab-v2', PHILOBIBLOS_PUBLIC_MAIL_DOMAINS_FILE: '/nonexistent/list.txt' })).toThrow(/cannot read/);
  });
});

describe('the header: one plain address, as the edge\'s edge.MailAddress', () => {
  it('takes one plain ASCII address, its domain in lower case', () => {
    for (const a of ['jo@family.example', 'jo.doe+books@mail.family.example', "o'neil@family.example", 'a!#$%&*/=?^_~-@x.example', 'jo@a-b.c-d.example', 'Jo@Family.Example']) {
      expect(edgeMailAddress(a), a).toBe(a.replace(/@.*/, (d) => d.toLowerCase()));
    }
    expect(edgeMailAddress(`${'a'.repeat(64)}@family.example`)).not.toBeNull();
    expect(edgeMailAddress(`jo@${'a.'.repeat(8)}example`)).not.toBeNull(); // nine labels
  });

  it('refuses everything else: absent, empty, two, a display name, quotes, spaces, line breaks, literals, Unicode, braces', () => {
    for (const a of [
      undefined, null, '', ' ', 'jo', '@family.example', 'jo@', 'jo@family', 'jo@@family.example',
      'jo@family.example, sam@family.example', 'jo@family.example,sam@family.example', ['jo@family.example', 'jo@family.example'],
      'Jo <jo@family.example>', '<jo@family.example>', '"jo"@family.example', '"jo doe"@family.example',
      ' jo@family.example', 'jo@family.example ', 'jo @family.example', 'jo@family.example\r\nBcc: x@y.example', 'jo@family.example\n',
      'jo@[192.0.2.1]', 'jo@192.0.2.1', 'jo@family.123', 'jó@family.example', 'jo@fámily.example', 'jo@xn--fmily-qqa.example​',
      '{http.reverse_proxy.header.X-Authentik-Email}', 'jo{x}@family.example', 'jo`x@family.example', 'jo|x@family.example',
      '.jo@family.example', 'jo.@family.example', 'j..o@family.example', 'jo@-family.example', 'jo@family-.example', 'jo@family..example',
      `jo@${'a'.repeat(64)}.example`, `jo@${'a.'.repeat(9)}example`, `${'a'.repeat(65)}@family.example`,
      `${'a'.repeat(64)}@${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.example`, // over 254
      'jo@family.example\u0000',
    ]) {
      expect(edgeMailAddress(a), JSON.stringify(a)).toBeNull();
    }
  });

  it('is Homeward\'s pattern, character for character (internal/edge/edge.go MailAddress)', () => {
    expect(EDGE_MAIL_ADDRESS.source).toBe(String.raw`^[A-Za-z0-9!#$%&'*+/=?^_~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`);
    expect(EDGE_MAIL_ADDRESS.flags).toBe('');
  });

  it('is read only when the manifest asks for it, and only from the trusted proxy', () => {
    const h = hl('hl-jo', 'Jo', 'adult', 'jo@family.example');
    expect(resolveIdentity(asked(), PROXY, h)).toMatchObject({ externalId: 'hl-jo', email: 'jo@family.example' });
    expect(resolveIdentity(asked(), ELSEWHERE, h)).toBeNull();
    expect(resolveIdentity(v1(), PROXY, h)?.email ?? null).toBeNull();
    expect(resolveIdentity({ mode: 'homerslab', trustedProxy: parseTrustedProxy(PROXY) }, PROXY, h)?.email ?? null).toBeNull();
    expect(resolveIdentity(standalone(), PROXY, h)).toBeNull();
    expect(resolveIdentity(asked(), PROXY, hl('hl-jo', 'Jo', 'adult', 'Jo <jo@family.example>'))).toMatchObject({ email: null });
  });
});

describe('the rule lets in a verified address at its domain, as an adult', () => {
  it('the edge\'s verified address at the domain: an adult at once, keeping the domain and never the address', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    const res = await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') });
    expect(res.statusCode, res.body).toBe(200);
    const p = byExternal(db, 'hl-jo')!;
    expect(p).toMatchObject({ state: 'active', role: RULE_ROLE, ceiling: 'adult', admittedDomain: DOMAIN, admittedLink: null });
    expect(RULE_ROLE).toBe('adult');
    expect(p.handle).not.toBeNull();
    expect(kept(db, p.id)).toBeUndefined();
    expect(everyCell(db)).not.toContain('jo@family.example');
    // Admins see who the rule let in, and by which domain.
    const me = (await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: HL_ALEX })).json();
    expect(me.household.find((x: { id: string }) => x.id === p.id).letInByMailRule).toEqual({ domain: DOMAIN, at: p.arrivedAt });
    expect(me.household.find((x: { id: string }) => x.id === 'p_sam').letInByMailRule).toBeNull();
  });

  it('the domain compares in lower case, and exactly: a subdomain or a look-alike waits', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    expect((await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-up', 'Up', 'adult', 'Up@FAMILY.Example') })).statusCode).toBe(200);
    for (const [id, addr] of [['hl-sub', 'sub@mail.family.example'], ['hl-alike', 'x@family.example.org'], ['hl-pre', 'x@myfamily.example']]) {
      const res = await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl(id!, 'Someone', 'adult', addr) });
      expect(res.statusCode, addr).toBe(403);
      expect(res.json()).toEqual(WAITING_ANSWER);
    }
  });

  it('a match is never an admin, whatever is sent: a Homeward adult is an adult; a waiting Homeward admin, too', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') });
    expect(byExternal(db, 'hl-jo')!.role).toBe('adult');
    // Someone who waits and is then made a Homeward admin (the household has admins): the rule lets them in as an adult.
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-kim', 'Kim', 'adult') });
    expect(byExternal(db, 'hl-kim')!.state).toBe('waiting');
    expect((await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-kim', 'Kim', 'admin', 'kim@family.example') })).statusCode).toBe(200);
    expect(byExternal(db, 'hl-kim')).toMatchObject({ state: 'active', role: 'adult', ceiling: 'admin', admittedDomain: DOMAIN });
    // A kid never arrives, a match or not.
    expect((await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-kid9', 'Kiddo', 'kid', 'kid@family.example') })).statusCode).toBe(403);
    expect(byExternal(db, 'hl-kid9')).toBeUndefined();
    // A role that is not exactly one of HomersLab's: 403, nothing stored.
    expect((await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-odd', 'Odd', 'Admin', 'odd@family.example') })).statusCode).toBe(403);
    expect(byExternal(db, 'hl-odd')).toBeUndefined();
  });

  it('someone who waits is let in once the edge names a verified address at the domain; their request goes', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@elsewhere.example') });
    const p = byExternal(db, 'hl-jo')!;
    expect(kept(db, p.id)?.verifiedAddress).toBe('jo@elsewhere.example');
    expect((await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') })).statusCode).toBe(200);
    expect(byExternal(db, 'hl-jo')).toMatchObject({ state: 'active', role: 'adult', admittedDomain: DOMAIN });
    expect(kept(db, p.id)).toBeUndefined();
    expect(everyCell(db)).not.toMatch(/jo@(elsewhere|family)\.example/);
  });

  it('someone who waits with an address the rule did not cover is let in once an admin sets the rule to its domain', async () => {
    const { app: a, db } = await app();
    rule(db, 'other.example');
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') });
    const p = byExternal(db, 'hl-jo')!;
    expect(kept(db, p.id)?.verifiedAddress).toBe('jo@family.example');
    rule(db, DOMAIN);
    expect((await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') })).statusCode).toBe(200);
    expect(byExternal(db, 'hl-jo')).toMatchObject({ state: 'active', admittedDomain: DOMAIN });
  });

  it('a full waiting list does not hold a match back (it takes no place)', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    for (let i = 0; i < WAITING.max; i++) await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl(`hl-w${i}`, `W${i}`, 'adult') });
    expect((await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') })).statusCode).toBe(200);
  });

  it('the admins are told, by the push of kind join alone', async () => {
    const sent: string[] = [];
    const push: Egress = { ...nowherePush, push: async (url, body, o) => { sent.push(`${String(o?.headers?.topic)} ${body.length}`); return { status: 201, type: '', body: Buffer.alloc(0), url }; } };
    const db = household();
    db.insert(t.pushSubscription).values({ id: 'ps-alex', personId: 'p_alex', endpoint: 'https://fcm.googleapis.com/fcm/send/ps-alex', p256dh: RFC8291_UA_KEY, auth: 'BTBZMqHH6r4Tts7J_aSIgg', createdAt: new Date().toISOString() }).run();
    const { app: a } = await app(asked(), db, push);
    rule(db, DOMAIN);
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: HL_ALEX });
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.map((s) => s.split(' ')[0])).toEqual(['join']);
  });

  it('/auth/session tells the admins too, by the same push', async () => {
    const sent: string[] = [];
    const push: Egress = { ...nowherePush, push: async (url, _b, o) => { sent.push(String(o?.headers?.topic)); return { status: 201, type: '', body: Buffer.alloc(0), url }; } };
    const db = household();
    db.insert(t.pushSubscription).values({ id: 'ps-alex', personId: 'p_alex', endpoint: 'https://fcm.googleapis.com/fcm/send/ps-alex', p256dh: RFC8291_UA_KEY, auth: 'BTBZMqHH6r4Tts7J_aSIgg', createdAt: new Date().toISOString() }).run();
    const { app: a } = await app(asked(), db, push);
    rule(db, DOMAIN);
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: HL_ALEX });
    await a.inject({ url: '/api/auth/session', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual(['join']);
  });

  it('/auth/session lets them in the same way (the first page the app asks)', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    const s = (await a.inject({ url: '/api/auth/session', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') })).json();
    expect(s).toMatchObject({ signedIn: true, person: { name: 'Jo', role: 'adult' } });
    expect(s.waiting).toBeUndefined();
  });
});

describe('without the edge\'s verified address the rule never matches: the person waits', () => {
  it('no header: they wait, and nothing of an address is kept', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    const res = await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult') });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(WAITING_ANSWER);
    const p = byExternal(db, 'hl-jo')!;
    expect(p.state).toBe('waiting');
    expect(kept(db, p.id)).toBeUndefined();
  });

  it('an empty header, or one that is not one plain address, is none: they wait, nothing kept', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    const bad: (string | string[])[] = ['', 'Jo <jo@family.example>', 'jo@family.example, sam@family.example', ['jo@family.example', 'jo@family.example'], '"jo"@family.example', 'jo@[192.0.2.1]'];
    for (const [i, e] of bad.entries()) {
      const res = await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl(`hl-bad${i}`, 'Someone', 'adult', e) });
      expect(res.statusCode, JSON.stringify(e)).toBe(403);
      const p = byExternal(db, `hl-bad${i}`)!;
      expect(p.state).toBe('waiting');
      expect(kept(db, p.id)?.verifiedAddress ?? null, JSON.stringify(e)).toBeNull();
    }
  });

  it('a client-sent X-HomersLab-Email from anywhere but the proxy is ignored: nobody is let in or stored', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    const forged = hl('hl-eve', 'Eve', 'adult', 'eve@family.example');
    for (const url of ['/api/me', '/api/auth/session']) {
      const res = await a.inject({ url, remoteAddress: ELSEWHERE, headers: forged });
      expect(res.statusCode === 401 || res.json().signedIn === false, url).toBe(true);
    }
    // Through a proxy that is not the trusted one, with an X-Forwarded-For naming the trusted proxy: the same.
    expect((await a.inject({ url: '/api/me', remoteAddress: ELSEWHERE, headers: { ...forged, 'x-forwarded-for': PROXY } })).statusCode).toBe(401);
    expect(byExternal(db, 'hl-eve')).toBeUndefined();
    expect(everyCell(db)).not.toContain('eve@family.example');
  });

  it('until the manifest asks for it (homerslab-v1), a header even from the proxy is never read: they wait, nothing kept', async () => {
    const { app: a, db } = await app(v1());
    rule(db, DOMAIN);
    const res = await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') });
    expect(res.statusCode).toBe(403);
    expect(byExternal(db, 'hl-jo')!.state).toBe('waiting');
    expect(everyCell(db)).not.toContain('jo@family.example');
  });

  it('a public mail provider\'s domain, or a stored value that is not a domain, matches no one', async () => {
    for (const d of ['freemail.example', 'FAMILY.example', '@family.example', 'family.example ', 'family', '']) {
      const { app: a, db } = await app();
      rule(db, d);
      const local = d.trim().toLowerCase().replace(/^@/, '') || 'family';
      const res = await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', `jo@${local.includes('.') ? local : 'family.example'}`) });
      expect(res.statusCode, d).toBe(403);
      expect(edgeMailDomain(asked(), db), d).toBeNull();
    }
  });

  it('no rule: a verified address lets no one in, and is not kept', async () => {
    const { app: a, db } = await app();
    const res = await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@family.example') });
    expect(res.statusCode).toBe(403);
    expect(everyCell(db)).not.toContain('jo@family.example');
  });
});

describe('the address is kept as in slice 4a', () => {
  it('a waiting person\'s verified address is on their request for the admins, follows the edge, and goes with the rule', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@elsewhere.example') });
    const p = byExternal(db, 'hl-jo')!;
    const waiting = (await a.inject({ url: '/api/people/waiting', remoteAddress: PROXY, headers: HL_ALEX })).json();
    expect(waiting).toEqual([expect.objectContaining({ id: p.id, via: 'homeward', verifiedAddress: 'jo@elsewhere.example', fromHomeNetwork: null, matchesRules: null, joinLink: null })]);
    // Another address from the edge replaces it; none removes it.
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@other.example') });
    expect(kept(db, p.id)?.verifiedAddress).toBe('jo@other.example');
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult') });
    expect(kept(db, p.id)?.verifiedAddress ?? null).toBeNull();
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@other.example') });
    expect(kept(db, p.id)?.verifiedAddress).toBe('jo@other.example');
    // Removing the rule removes what was kept for it at once, and nothing is kept after.
    expect((await a.inject({ method: 'PUT', url: '/api/people/mail-rule', remoteAddress: PROXY, headers: { ...HL_ALEX, origin: ORIGIN }, payload: { domain: null } })).statusCode).toBe(200);
    expect(kept(db, p.id)?.verifiedAddress ?? null).toBeNull();
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-jo', 'Jo', 'adult', 'jo@other.example') });
    expect(everyCell(db)).not.toContain('jo@other.example');
  });

  it('gone once they are approved, declined or lapse', async () => {
    const db = household();
    rule(db, DOMAIN);
    const cfg = asked();
    const arriveAs = (id: string, now = new Date()) => arriveFromEdge(cfg, db, { externalId: id, name: id, role: 'adult', via: 'homerslab', email: `${id}@elsewhere.example` }, now);
    for (const id of ['ap', 'de', 'la']) arriveAs(id, id === 'la' ? new Date(Date.now() - (WAITING.lapseDays + 1) * 86_400_000) : new Date());
    for (const id of ['ap', 'de', 'la']) expect(kept(db, byExternal(db, id)!.id)?.verifiedAddress, id).toBe(`${id}@elsewhere.example`);
    approve(db, byExternal(db, 'ap')!.id, 'adult');
    decline(db, byExternal(db, 'de')!.id);
    lapseWaiting(db);
    const cells = everyCell(db);
    for (const id of ['ap', 'de', 'la']) expect(cells, id).not.toContain(`${id}@elsewhere.example`);
    expect(byExternal(db, 'ap')).toMatchObject({ state: 'active', admittedDomain: null });
  });

  it('a member\'s address is never kept, rule or not', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-sam', 'Sam', 'adult', 'sam@elsewhere.example') });
    await a.inject({ url: '/api/me', remoteAddress: PROXY, headers: hl('hl-alex', 'Alex', 'admin', 'alex@family.example') });
    expect(everyCell(db)).not.toMatch(/(sam@elsewhere|alex@family)\.example/);
    expect(byExternal(db, 'hl-sam')!.admittedDomain).toBeNull();
  });
});

describe('People → Mail domain (the routes)', () => {
  const as = (h: Record<string, string | string[] | undefined>) => ({ ...h, origin: ORIGIN });

  it('not offered standalone, nor until the manifest asks the edge for the address: 404', async () => {
    const s = await app(standalone());
    const { sessionCookie } = await import('./helpers');
    const cookie = sessionCookie(s.db, 'p_alex');
    expect((await s.app.inject({ url: '/api/people/mail-rule', headers: { cookie } })).statusCode).toBe(404);
    expect((await s.app.inject({ method: 'PUT', url: '/api/people/mail-rule', headers: { cookie, origin: ORIGIN }, payload: { domain: null } })).statusCode).toBe(404);
    const old = await app(v1());
    expect((await old.app.inject({ url: '/api/people/mail-rule', remoteAddress: PROXY, headers: HL_ALEX })).statusCode).toBe(404);
    expect((await old.app.inject({ method: 'PUT', url: '/api/people/mail-rule', remoteAddress: PROXY, headers: as(HL_ALEX), payload: { domain: null } })).statusCode).toBe(404);
  });

  it('admins only', async () => {
    const { app: a } = await app();
    expect((await a.inject({ url: '/api/people/mail-rule', remoteAddress: PROXY, headers: hl('hl-sam', 'Sam', 'adult') })).statusCode).toBe(403);
    expect((await a.inject({ method: 'PUT', url: '/api/people/mail-rule', remoteAddress: PROXY, headers: as(hl('hl-sam', 'Sam', 'adult')), payload: { domain: null } })).statusCode).toBe(403);
    expect((await a.inject({ url: '/api/people/mail-rule', remoteAddress: PROXY, headers: HL_ALEX })).json()).toEqual({ domain: null });
  });

  it('setting a domain needs a fresh sign-in, refused under HomersLab until the edge sends it (homeward#253), whatever headers come', async () => {
    const { app: a, db } = await app();
    const now = String(Math.floor(Date.now() / 1000));
    for (const extra of [{}, { 'x-homerslab-auth-time': now }]) {
      const res = await a.inject({ method: 'PUT', url: '/api/people/mail-rule', remoteAddress: PROXY, headers: as({ ...HL_ALEX, ...extra }), payload: { domain: DOMAIN } });
      expect(res.statusCode).toBe(403);
    }
    expect(edgeMailDomain(asked(), db)).toBeNull();
  });

  it('removing it needs no fresh sign-in (it only narrows), and a bad body is 400', async () => {
    const { app: a, db } = await app();
    rule(db, DOMAIN);
    const put = (payload: unknown) => a.inject({ method: 'PUT', url: '/api/people/mail-rule', remoteAddress: PROXY, headers: as(HL_ALEX), payload: payload as object });
    for (const bad of [{}, { domain: 5 }, { domain: [DOMAIN] }, { domain: null, extra: 1 }, []]) expect((await put(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    expect(edgeMailDomain(asked(), db)).toBe(DOMAIN);
    const res = await put({ domain: null });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ domain: null });
    expect(edgeMailDomain(asked(), db)).toBeNull();
    // A change carries Philobiblos's Origin, as every other.
    expect((await a.inject({ method: 'PUT', url: '/api/people/mail-rule', remoteAddress: PROXY, headers: HL_ALEX, payload: { domain: null } })).statusCode).toBe(403);
  });

  it('a domain is a domain, never a public mail provider\'s', () => {
    const db = household();
    const cfg = asked();
    expect(setEdgeMailDomain(cfg, db, ' @Family.Example ')).toBe(DOMAIN);
    expect(edgeMailDomain(cfg, db)).toBe(DOMAIN);
    for (const bad of ['freemail.example', 'FreeMail.example', 'jo@family.example', 'family', 'fa mily.example', 'family.example,other.example', '', 5, undefined]) {
      expect(() => setEdgeMailDomain(cfg, db, bad), String(bad)).toThrow(EdgeMailError);
    }
    expect(edgeMailDomain(cfg, db)).toBe(DOMAIN);
  });
});
