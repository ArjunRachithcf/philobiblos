// The first security gate's household findings (an insider: an admin, or an adult of the household), each the
// attack as it was shown, now refused. docs/security.md "A household adult" and "A kid".
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createInvite, createRecoveryLink } from '../src/auth/invites';
import { createSession } from '../src/auth/sessions';
import { loadConfig, type Config } from '../src/config';
import { openDb, type Db } from '../src/db/open';
import * as t from '../src/db/schema';
import { ORIGIN, fakeWebAuthn } from './helpers';

const now = () => new Date().toISOString();
let base: string;
let cfg: Config;
let db: Db;
let app: Awaited<ReturnType<typeof buildApp>>['app'];

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'gate-household-'));
  cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: base, PHILOBIBLOS_KEYS_DIR: join(base, 'keys'), PHILOBIBLOS_EGRESS: 'off' });
  db = openDb(join(base, 'db.sqlite'));
  db.insert(t.person).values([
    { id: 'p_admin', name: 'Alex', role: 'admin', handle: 'alex', passkeyEnrolled: 1 },
    { id: 'p_admin2', name: 'Jo', role: 'admin', handle: 'jo', passkeyEnrolled: 1 },
    { id: 'p_sam', name: 'Sam', role: 'adult', handle: 'sam', passkeyEnrolled: 1 },
    { id: 'p_kid', name: 'Kim', role: 'kid', handle: 'kim', birthYear: 2015 },
  ]).run();
  for (const [id, p] of [['pk_a', 'p_admin'], ['pk_j', 'p_admin2'], ['pk_s', 'p_sam']] as const) {
    db.insert(t.passkey).values({ id, personId: p, publicKey: Buffer.from([1]), label: id, createdAt: now() }).run();
  }
  db.insert(t.book).values({ id: 'b1', title: 'A Book', authorsJson: '[]', audience: 'adult', normKey: 'abook', createdAt: now() }).run();
  app = (await buildApp(cfg, db, { webauthn: fakeWebAuthn() })).app;
});
afterEach(() => app.close());

const cookie = (personId: string, at?: Date) => `__Host-philobiblos_session=${createSession(db, personId, null, at).token}`;
const stale = (personId: string) => cookie(personId, new Date(Date.now() - 2 * 3_600_000));
async function call(method: string, url: string, c: string | undefined, body?: unknown, extra: Record<string, string> = {}) {
  const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { origin: ORIGIN, ...(c ? { cookie: c } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extra }, payload: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.statusCode, body: r.body, json: () => r.json() };
}
async function enrol(token: string, credId: string) {
  const o = (await call('POST', '/auth/enrol/options', undefined, { token })).json();
  return call('POST', '/auth/enrol/verify', undefined, { challengeId: o.challengeId, response: { id: credId, challenge: o.options?.challenge }, label: 'x' });
}

describe('gate (household #1): an admin cannot take over another adult by a round trip as a kid', () => {
  it('adult → kid → adult: no admin invite is ever made for them again, and none made before enrols them', async () => {
    const admin = cookie('p_admin');
    expect((await call('POST', '/people/p_sam/invites', admin)).status).toBe(409);
    // An invite made by hand while they had none (an imported household, say) is refused at the enrolment too.
    const early = createInvite(db, cfg, { kind: 'admin', personId: 'p_sam', createdBy: 'p_admin' }).token;
    expect((await call('PATCH', '/people/p_sam', admin, { role: 'kid', birthYear: 2015 })).status).toBe(200);
    expect(db.select().from(t.passkey).where(eq(t.passkey.personId, 'p_sam')).all()).toEqual([]);
    expect((await call('PATCH', '/people/p_sam', admin, { role: 'adult' })).status).toBe(200);
    const inv = await call('POST', '/people/p_sam/invites', admin);
    expect(inv.status).toBe(409);
    expect(inv.json().error).toMatch(/recover/);
    expect((await enrol(early, 'admins-own-key')).status).toBe(401);
    expect(db.select().from(t.passkey).where(eq(t.passkey.personId, 'p_sam')).all()).toEqual([]);
  });

  it('a recovery link from the server (philobiblos recover) is the way back for them', async () => {
    await call('PATCH', '/people/p_sam', cookie('p_admin'), { role: 'kid', birthYear: 2015 });
    await call('PATCH', '/people/p_sam', cookie('p_admin'), { role: 'adult' });
    createRecoveryLink(db, cfg, 'sam');
    const token = readFileSync(join(base, 'setup-link.txt'), 'utf8').trim().split('#')[1]!;
    const r = await enrol(token, 'sams-new-key');
    expect(r.status).toBe(200);
    expect(r.json().person.name).toBe('Sam');
  });

  it('someone who never had a passkey still gets an admin invite, and enrolling marks them for good', async () => {
    db.insert(t.person).values({ id: 'p_new', name: 'Pat', role: 'adult', handle: 'pat' }).run();
    const inv = await call('POST', '/people/p_new/invites', cookie('p_admin'));
    expect(inv.status).toBe(201);
    expect((await enrol(inv.json().url.split('#')[1], 'pats-key')).status).toBe(200);
    expect(db.select({ e: t.person.passkeyEnrolled }).from(t.person).where(eq(t.person.id, 'p_new')).get()?.e).toBe(1);
  });
});

describe('gate (household #2): adding, changing and removing people need a fresh sign-in', () => {
  it('a stale admin session cannot make someone an admin, a kid (wiping their passkeys), add or remove anyone', async () => {
    const old = stale('p_admin');
    expect((await call('PATCH', '/people/p_sam', old, { role: 'admin' })).status).toBe(403);
    expect((await call('PATCH', '/people/p_admin2', old, { role: 'kid', birthYear: 2015 })).status).toBe(403);
    expect(db.select().from(t.passkey).where(eq(t.passkey.personId, 'p_admin2')).all()).toHaveLength(1);
    expect((await call('POST', '/people', old, { name: 'Mallory', role: 'admin' })).status).toBe(403);
    expect((await call('DELETE', '/people/p_sam', old)).status).toBe(403);
    expect(db.select().from(t.person).all().map((p) => p.role).sort()).toEqual(['admin', 'admin', 'adult', 'kid']);
  });
});

describe('gate (household #3): share tokens do not come back with a kid who is an adult again', () => {
  it('becoming a kid revokes them; becoming an adult brings none back', async () => {
    const tok = (await call('POST', '/share-tokens', cookie('p_sam'), { label: 'phone' })).json().token as string;
    await call('PATCH', '/people/p_sam', cookie('p_admin'), { role: 'kid', birthYear: 2015 });
    await call('PATCH', '/people/p_sam', cookie('p_admin'), { role: 'adult' });
    expect(db.select().from(t.shareToken).where(eq(t.shareToken.personId, 'p_sam')).all().every((r) => r.revokedAt !== null)).toBe(true);
    const mp = ['--b', 'Content-Disposition: form-data; name="text"', '', 'revived', '--b--', ''].join('\r\n');
    const r = await app.inject({ method: 'POST', url: '/api/shares', headers: { authorization: `Bearer ${tok}`, 'content-type': 'multipart/form-data; boundary=b' }, payload: mp });
    expect(r.statusCode).toBe(401);
  });
});

describe('gate (household #4): an import for a kid stops writing once they are an adult', () => {
  it('its unmatched rows are no longer offered, and adding one is refused', async () => {
    const sam = cookie('p_sam');
    const imp = await call('POST', '/people/p_kid/imports', sam, { pasted: 'Some Unknown Title Nobody Has\n' });
    expect(imp.status).toBeLessThan(300);
    const id = imp.json().id as string;
    const before = (await call('GET', '/inbox?filter=imports', sam)).json().items;
    expect(before).toHaveLength(1);
    expect((await call('PATCH', '/people/p_kid', cookie('p_admin'), { role: 'adult' })).status).toBe(200);
    expect((await call('GET', '/inbox?filter=imports', sam)).json().items).toEqual([]);
    const add = await call('POST', `/inbox/i_${id}/books/${before[0].found[0].index}`, sam, { action: 'add' });
    expect(add.status).toBe(404);
    expect(db.select().from(t.reading).where(eq(t.reading.personId, 'p_kid')).all()).toEqual([]);
  });
});

describe('gate (household #5): names others read are one plain line', () => {
  it('an admin-set name refuses bidi, control and invisible characters', async () => {
    for (const name of ['Sam‮redneS', 'Sam\nAdmin', 'Sa​m']) {
      expect((await call('PATCH', '/people/p_sam', cookie('p_admin'), { name })).status).toBe(400);
      expect((await call('POST', '/people', cookie('p_admin'), { name, role: 'adult' })).status).toBe(400);
    }
    expect((await call('PATCH', '/people/p_sam', cookie('p_admin'), { name: '  Samira  ' })).json().name).toBe('Samira');
  });
  it('an idea rename too, and it is logged like a merge (who, when, from what)', async () => {
    db.insert(t.idea).values({ id: 'i1', name: 'Markets' }).run();
    const sam = cookie('p_sam');
    for (const name of ['Mar‮kets', 'Mar‍kets', 'Mar\nkets']) expect((await call('PATCH', '/ideas/i1', sam, { name })).status).toBe(400);
    expect((await call('PATCH', '/ideas/i1', sam, { name: 'Money  and\tvalue' })).json()).toEqual({ id: 'i1', name: 'Money and value' });
    expect((await call('GET', '/ideas/renames', cookie('p_admin'))).json()).toEqual([
      { id: expect.any(String), idea: { id: 'i1' }, from: 'Markets', to: 'Money and value', renamedBy: 'Sam', renamedAt: expect.any(String) },
    ]);
  });
});

describe('gate (household #6): an adult with shares and order lines can be removed', () => {
  it('their shares (and kept files) go with them; the household\'s orders stay, their lines the remover\'s, a private why dropped', async () => {
    const shareId = '01JC0000000000000000000099';
    db.insert(t.share).values({ id: shareId, personId: 'p_sam', url: 'https://example.org/p/1', status: 'done', createdAt: now() }).run();
    db.insert(t.candidate).values({ personId: 'p_admin', bookId: 'b1', origin: 'share', shareId, addedAt: now(), touchedAt: now() }).run();
    db.insert(t.order).values({ id: 'o1', month: '2026-01', status: 'closed', createdAt: now() }).run();
    db.insert(t.orderLine).values({ orderId: 'o1', bookId: 'b1', forPerson: 'p_sam', estimateC: 3000, state: 'delivered', why: 'from your takeaway about grief', whyAudience: 'p_sam' }).run();
    const kept = join(base, 'shares', shareId);
    mkdirSync(kept, { recursive: true });
    writeFileSync(join(kept, '00.jpg'), 'x');
    expect((await call('DELETE', '/people/p_sam', cookie('p_admin'))).status).toBe(204);
    expect(db.select().from(t.person).where(eq(t.person.id, 'p_sam')).get()).toBeUndefined();
    expect(db.select().from(t.share).all()).toEqual([]);
    expect(existsSync(kept)).toBe(false);
    expect(db.select().from(t.candidate).where(eq(t.candidate.personId, 'p_admin')).get()?.shareId).toBeNull();
    expect(db.select().from(t.orderLine).get()).toMatchObject({ forPerson: 'p_admin', why: null, whyAudience: null, state: 'delivered' });
  });
});

describe('gate (outside): a setup link enrols no one once the household has an admin', () => {
  it('a setup invite made before (or left in the file) is refused at the enrolment', async () => {
    const token = createInvite(db, cfg, { kind: 'setup' }).token;
    const o = (await call('POST', '/auth/enrol/options', undefined, { token, name: 'Mallory' })).json();
    const r = await call('POST', '/auth/enrol/verify', undefined, { challengeId: o.challengeId, response: { id: 'mallorys-key', challenge: o.options.challenge } });
    expect(r.status).toBe(401);
    expect(db.select().from(t.person).where(eq(t.person.name, 'Mallory')).get()).toBeUndefined();
  });
});

describe('gate (suspected): book ideas private to someone count in nobody else\'s views', () => {
  it('an idea Sam confirmed from their import shows in Sam\'s library and brain, never in Alex\'s view of them', async () => {
    db.insert(t.idea).values({ id: 'i_priv', name: 'Very private subject' }).run();
    db.insert(t.bookIdea).values({ bookId: 'b1', ideaId: 'i_priv', layer: 'core', confidence: 0.5, state: 'confirmed', privateTo: 'p_sam' }).run();
    db.insert(t.reading).values({ personId: 'p_sam', bookId: 'b1', status: 'read', updatedAt: now() }).run();
    expect((await call('GET', '/people/p_sam/library', cookie('p_sam'))).body).toContain('Very private subject');
    expect((await call('GET', '/people/p_sam/brain', cookie('p_sam'))).body).toContain('Very private subject');
    expect((await call('GET', '/people/p_sam/library', cookie('p_admin'))).body).not.toContain('Very private subject');
    expect((await call('GET', '/people/p_sam/brain', cookie('p_admin'))).body).not.toContain('Very private subject');
  });
});
