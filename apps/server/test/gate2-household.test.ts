// The second security gate's household findings (~/.cache/gate2-household's PoCs as regression tests): an adult writing
// for a kid gets no takeaway back, private-only ideas are their owner's alone, a removal never fails on the AI's runs
// or leaves a share's files, every change to people is logged and told (never dropped), 0034's backfill, the recover
// command. docs/security.md "A household adult".
import { createECDH, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createRecoveryLink } from '../src/auth/invites';
import { SESSION_COOKIE, createSession } from '../src/auth/sessions';
import { loadConfig, type Config } from '../src/config';
import { openDb, type Db } from '../src/db/open';
import * as t from '../src/db/schema';
import { removePerson } from '../src/household/people';
import { PEOPLE_PUSH, peopleNotifier } from '../src/push/push';
import { ShareProcessor } from '../src/shares/shares';
import { ORIGIN, fakeWebAuthn } from './helpers';

const now = () => new Date().toISOString();
let base: string;
let cfg: Config;
let db: Db;
let app: Awaited<ReturnType<typeof buildApp>>['app'];

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'gate2-household-'));
  cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: base, PHILOBIBLOS_KEYS_DIR: join(base, 'keys'), PHILOBIBLOS_EGRESS: 'off' });
  db = openDb(join(base, 'db.sqlite'));
  db.insert(t.person).values([
    { id: 'p_admin', name: 'Alex', role: 'admin', handle: 'alex', passkeyEnrolled: 1 },
    { id: 'p_sam', name: 'Sam', role: 'adult', handle: 'sam', passkeyEnrolled: 1 },
    { id: 'p_eve', name: 'Eve', role: 'adult', handle: 'eve', passkeyEnrolled: 1 },
  ]).run();
  for (const [id, p] of [['pk_a', 'p_admin'], ['pk_s', 'p_sam'], ['pk_e', 'p_eve']] as const) {
    db.insert(t.passkey).values({ id, personId: p, publicKey: Buffer.from([1]), label: id, createdAt: now() }).run();
  }
  db.insert(t.book).values({ id: 'b1', title: 'A Book', authorsJson: '[]', audience: 'adult', normKey: 'abook', createdAt: now() }).run();
  app = (await buildApp(cfg, db, { webauthn: fakeWebAuthn() })).app;
});
afterEach(() => app.close());

const cookie = (personId: string) => `${SESSION_COOKIE}=${createSession(db, personId).token}`;
async function call(method: string, url: string, c: string | undefined, body?: unknown) {
  const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { origin: ORIGIN, ...(c ? { cookie: c } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.statusCode, body: r.body, json: () => r.json() };
}

describe('gate round 2 (household 1): a takeaway goes back to its own person only', () => {
  it('made a kid, Sam\'s takeaway is set aside: no write for them answers it, and it is theirs again as an adult', async () => {
    expect((await call('PUT', '/people/p_sam/reading/b1', cookie('p_sam'), { status: 'read', takeaway: 'SAM-PRIVATE-TAKEAWAY' })).status).toBe(200);
    expect((await call('PATCH', '/people/p_sam', cookie('p_admin'), { role: 'kid', birthYear: 2016 })).status).toBe(200);
    expect(db.select().from(t.reading).where(eq(t.reading.personId, 'p_sam')).get()).toMatchObject({ takeaway: null, hiddenTakeaway: 'SAM-PRIVATE-TAKEAWAY' });
    // Every write an adult makes for the kid, and every read: never the takeaway.
    const answers = [
      await call('PUT', '/people/p_sam/reading/b1', cookie('p_eve'), { status: 'reading' }),
      await call('PUT', '/people/p_sam/reading/b1', cookie('p_eve'), { feedback: 'loved' }),
      await call('POST', '/people/p_sam/read-books', cookie('p_eve'), { title: 'A Book' }),
      await call('GET', '/people/p_sam/library', cookie('p_eve')),
    ];
    for (const a of answers) { expect(a.status).toBeLessThan(300); expect(a.body).not.toContain('SAM-PRIVATE'); }
    expect((await call('PATCH', '/people/p_sam', cookie('p_admin'), { role: 'adult' })).status).toBe(200);
    expect(db.select().from(t.reading).where(eq(t.reading.personId, 'p_sam')).get()).toMatchObject({ takeaway: 'SAM-PRIVATE-TAKEAWAY', hiddenTakeaway: null });
    expect((await call('GET', '/people/p_sam/library', cookie('p_sam'))).body).toContain('SAM-PRIVATE-TAKEAWAY');
  });
  it('an adult\'s write for a kid who has a takeaway on the row (written before round 2) still gets none back', async () => {
    db.insert(t.person).values({ id: 'p_kid', name: 'Kim', role: 'kid', handle: 'kim', birthYear: 2014 }).run();
    db.insert(t.reading).values({ personId: 'p_kid', bookId: 'b1', status: 'read', takeaway: 'KIM-OLD-WORDS', updatedAt: now() }).run();
    const r = await call('PUT', '/people/p_kid/reading/b1', cookie('p_eve'), { feedback: 'meh' });
    expect(r.status).toBe(200);
    expect(r.json().takeaway).toBeNull();
  });
});

describe('gate round 2 (household 2): an idea only Sam\'s private rows use is Sam\'s alone', () => {
  beforeEach(() => {
    db.insert(t.idea).values([{ id: 'i_priv', name: 'Grief after my divorce' }, { id: 'i_shared', name: 'Gardens' }]).run();
    db.insert(t.bookIdea).values([
      { bookId: 'b1', ideaId: 'i_priv', layer: 'core', confidence: 0.5, state: 'confirmed', privateTo: 'p_sam' },
      { bookId: 'b1', ideaId: 'i_shared', layer: 'core', confidence: 0.5, state: 'confirmed' },
    ]).run();
  });
  it('not in Eve\'s vocabulary, rename log or merge log; she can neither rename nor merge it (404)', async () => {
    expect((await call('GET', '/ideas', cookie('p_sam'))).body).toContain('divorce');
    expect((await call('GET', '/ideas', cookie('p_eve'))).body).not.toContain('divorce');
    expect((await call('PATCH', '/ideas/i_priv', cookie('p_sam'), { name: 'Grief' })).status).toBe(200);
    expect((await call('GET', '/ideas/renames', cookie('p_sam'))).body).toContain('divorce');
    expect((await call('GET', '/ideas/renames', cookie('p_eve'))).body).not.toContain('divorce');
    expect((await call('PATCH', '/ideas/i_priv', cookie('p_eve'), { name: 'Eve was here' })).status).toBe(404);
    expect((await call('PATCH', '/ideas/i_priv', cookie('p_eve'), { mergeInto: 'i_shared' })).status).toBe(404);
    expect((await call('PATCH', '/ideas/i_shared', cookie('p_eve'), { mergeInto: 'i_priv' })).status).toBe(404);
    expect((await call('PATCH', '/ideas/i_priv', cookie('p_sam'), { mergeInto: 'i_shared' })).status).toBe(200);
    expect((await call('GET', '/ideas/merges', cookie('p_eve'))).body).not.toContain('Grief');
    expect((await call('GET', '/ideas/merges', cookie('p_sam'))).body).toContain('Grief');
  });
  it('removing Sam removes the idea and its log rows', async () => {
    await call('PATCH', '/ideas/i_priv', cookie('p_sam'), { name: 'Grief' });
    removePerson(db, 'p_sam', 'p_admin');
    expect(db.select().from(t.idea).where(eq(t.idea.id, 'i_priv')).get()).toBeUndefined();
    expect(db.select().from(t.ideaRename).all()).toEqual([]);
    expect(db.select().from(t.idea).where(eq(t.idea.id, 'i_shared')).get()).toBeDefined();
  });
});

describe('gate round 2 (household 3, 6): a removal never fails on the AI\'s runs, and leaves no share file', () => {
  it('an adult with an AI run whose links and ideas remain is removed (204), the rows kept without the run', async () => {
    db.insert(t.book).values({ id: 'b2', title: 'B Book', authorsJson: '[]', audience: 'adult', normKey: 'bbook', createdAt: now() }).run();
    db.insert(t.aiRun).values({ id: 'run1', job: 'proposeLinks', provider: 'ollama', model: 'm', promptVersion: '1', inputHash: 'h', startedAt: now(), personId: 'p_eve' }).run();
    db.insert(t.bookLink).values({ fromBook: 'b1', toBook: 'b2', reason: 'r', confidence: 0.5, state: 'confirmed', aiRunId: 'run1' }).run();
    const r = await call('DELETE', '/people/p_eve', cookie('p_admin'));
    expect(r.status).toBe(204);
    expect(db.select().from(t.aiRun).all()).toEqual([]);
    expect(db.select().from(t.bookLink).get()).toMatchObject({ aiRunId: null });
  });
  it('a share removed while the worker read it keeps no file; an orphan kept folder is swept', async () => {
    const shareId = '01J0000000000000000000SAM1';
    mkdirSync(join(base, 'incoming', shareId), { recursive: true });
    writeFileSync(join(base, 'incoming', shareId, '00.bin'), 'x');
    db.insert(t.share).values({ id: shareId, personId: 'p_sam', status: 'received', createdAt: now(), mediaTotal: 1 }).run();
    const media = async () => {
      removePerson(db, 'p_sam', 'p_admin'); // the admin removes Sam while the worker reads the photo
      return { id: 'x', ok: true as const, kind: 'image.reencode' as const, width: 1, height: 1, format: 'jpeg' as const, bytes: 3, image: Buffer.from('jpg') };
    };
    await new ShareProcessor(db, { dataDir: base, workDir: base, media: media as never }).kick();
    expect(existsSync(join(base, 'shares', shareId))).toBe(false);
    const orphan = join(base, 'shares', '01J0000000000000000000ORPH');
    mkdirSync(orphan, { recursive: true });
    writeFileSync(join(orphan, '00.jpg'), 'x');
    await new ShareProcessor(db, { dataDir: base, workDir: base }).kick();
    expect(existsSync(orphan)).toBe(false);
  });
});

describe('gate round 2 (household 4): every change to people is logged and told, never dropped', () => {
  it('adding, approving, renaming and removing are logged for the admins, not for anyone else', async () => {
    expect((await call('POST', '/people', cookie('p_admin'), { name: 'Robin', role: 'adult' })).status).toBe(201);
    expect((await call('PATCH', '/people/p_eve', cookie('p_admin'), { handle: 'evie' })).status).toBe(200);
    expect((await call('DELETE', '/people/p_eve', cookie('p_admin'))).status).toBe(204);
    expect((await call('GET', '/people/changes', cookie('p_sam'))).status).toBe(403);
    const log = (await call('GET', '/people/changes', cookie('p_admin'))).json().changes;
    expect(log.map((c: { name: string; change: string; by: string; personId: string | null }) => [c.name, c.change, c.by, c.personId === null])).toEqual([
      // Eve's rows keep her name; her id goes with her.
      ['Eve', 'removed', 'Alex', true], ['Eve', 'handle eve → evie', 'Alex', true], ['Robin', 'added as adult', 'Alex', false],
    ]);
  });
  it('past the hourly limit, the rest are gathered and told once, later', async () => {
    device('p_sam', 'sam');
    let flush: (() => void) | undefined;
    const pushed: string[] = [];
    const notify = peopleNotifier(db, cfg, { push: async (url: string) => { pushed.push(url); } } as never, { setTimer: (f) => { flush = f; } });
    for (let i = 0; i < PEOPLE_PUSH.max; i++) notify({ personId: 'p_sam', by: 'p_admin' });
    await settle();
    expect(pushed).toHaveLength(PEOPLE_PUSH.max);
    expect(flush).toBeUndefined();
    notify({ personId: 'p_sam', by: 'p_admin' });
    notify({ personId: 'p_sam', by: 'p_admin' });
    await settle();
    expect(pushed).toHaveLength(PEOPLE_PUSH.max); // over the limit: nothing now…
    expect(flush).toBeTypeOf('function');
    flush!();
    await settle();
    expect(pushed).toHaveLength(PEOPLE_PUSH.max + 1); // …and one notice for both, later: never dropped
  });
  it('a person made a kid is told once, on the devices they had (taken before they were removed)', async () => {
    device('p_sam', 'sam');
    const pushed: string[] = [];
    const a2 = (await buildApp(cfg, db, { webauthn: fakeWebAuthn(), push: { push: async (url: string) => { pushed.push(url); } } as never })).app;
    const r = await a2.inject({ method: 'PATCH', url: '/api/people/p_sam', headers: { origin: ORIGIN, cookie: cookie('p_admin'), 'content-type': 'application/json' }, payload: JSON.stringify({ role: 'kid', birthYear: 2016 }) });
    expect(r.statusCode).toBe(200);
    await settle();
    expect(pushed).toEqual(['https://push.example.org/sam']);
    expect(db.select().from(t.pushSubscription).all()).toEqual([]);
    await a2.close();
  });
});

/** A device of `personId` (keys a browser would make). */
function device(personId: string, n: string) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  db.insert(t.pushSubscription).values({ id: `sub_${n}`, personId, endpoint: `https://push.example.org/${n}`, p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url'), createdAt: now() }).run();
}
const settle = () => new Promise((r) => setTimeout(r, 50));

describe('gate round 2 (household 5): 0034 counts everyone who ever acted as themselves as enrolled', () => {
  it('a kid, someone with a session, words of their own, themes they picked, shares or tokens: flag 1; nobody else', () => {
    db.insert(t.person).values([
      { id: 'p_k', name: 'K', role: 'kid', handle: 'k', birthYear: 2014 },
      { id: 'p_w', name: 'W', role: 'adult', handle: 'w' },
      { id: 'p_n', name: 'N', role: 'adult', handle: 'n' },
      { id: 'p_s', name: 'S', role: 'adult', handle: 's' },
    ]).run();
    db.insert(t.sentence).values({ id: 'sen1', personId: 'p_w', text: 'mine', writtenBy: 'p_w', createdAt: now() } as never).run();
    createSession(db, 'p_s');
    db.update(t.person).set({ passkeyEnrolled: 0 }).run();
    const sql = readFileSync(new URL('../drizzle/0034_gate_round2.sql', import.meta.url), 'utf8');
    const backfill = sql.split('--> statement-breakpoint').map((x) => x.trim()).find((x) => x.startsWith('UPDATE `person`'))!;
    db.$client.exec(backfill);
    const flag = (id: string) => db.select().from(t.person).where(eq(t.person.id, id)).get()!.passkeyEnrolled;
    expect([flag('p_k'), flag('p_w'), flag('p_s'), flag('p_n')]).toEqual([1, 1, 1, 0]);
    // Every session that exists at the upgrade may still come under an old cookie name; none made after.
    const legacy = sql.split('--> statement-breakpoint').map((x) => x.trim()).find((x) => x.startsWith('UPDATE `session`'))!;
    expect(legacy).toBe('UPDATE `session` SET `legacy_cookie` = 1;');
  });
});

describe('gate round 2 (household, recover): the server\'s recovery link', () => {
  it('is refused while the person still has a passkey, unless it is lost (--force)', () => {
    expect(() => createRecoveryLink(db, cfg, 'sam')).toThrow(/still has a passkey/);
    expect(createRecoveryLink(db, cfg, 'sam', { force: true })).toMatchObject({ personId: 'p_sam', name: 'Sam' });
  });
});
