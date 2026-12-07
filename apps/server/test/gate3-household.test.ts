// The third security gate's household findings (~/.cache/gate3-household/poc7.mts as regression tests): 0034's
// backfill counts every trace of a person acting as themselves, private-only ideas live in their own person's
// namespace (no join, no collision, no rename or merge log seen by anyone else), the people log pages and keeps its
// weighty changes on the first page, and people notices waiting past the hourly limit outlive a restart.
// docs/security.md "A household adult".
import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { SESSION_COOKIE, createSession } from '../src/auth/sessions';
import { loadConfig, type Config } from '../src/config';
import { openDb, type Db } from '../src/db/open';
import * as t from '../src/db/schema';
import { CHANGES_PAGE, recordChange } from '../src/household/changes';
import { PEOPLE_PUSH, peopleNotifier } from '../src/push/push';
import { ORIGIN, fakeWebAuthn } from './helpers';

const now = () => new Date().toISOString();
let base: string;
let cfg: Config;
let db: Db;
let app: Awaited<ReturnType<typeof buildApp>>['app'];

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'gate3-household-'));
  cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: base, PHILOBIBLOS_KEYS_DIR: join(base, 'keys'), PHILOBIBLOS_EGRESS: 'off' });
  db = openDb(join(base, 'db.sqlite'));
  db.insert(t.person).values([
    { id: 'p_admin', name: 'Alex', role: 'admin', handle: 'alex', passkeyEnrolled: 1 },
    { id: 'p_jo', name: 'Jo', role: 'admin', handle: 'jo', passkeyEnrolled: 1 },
    { id: 'p_sam', name: 'Sam', role: 'adult', handle: 'sam', passkeyEnrolled: 1 },
    { id: 'p_eve', name: 'Eve', role: 'adult', handle: 'eve', passkeyEnrolled: 1 },
  ]).run();
  for (const [id, p] of [['pk_a', 'p_admin'], ['pk_j', 'p_jo'], ['pk_s', 'p_sam'], ['pk_e', 'p_eve']] as const) {
    db.insert(t.passkey).values({ id, personId: p, publicKey: Buffer.from([1]), label: id, createdAt: now() }).run();
  }
  db.insert(t.book).values([
    { id: 'b1', title: 'A Book', authorsJson: '[]', audience: 'adult', normKey: 'abook', createdAt: now() },
    { id: 'b2', title: 'B Book', authorsJson: '[]', audience: 'adult', normKey: 'bbook', createdAt: now() },
  ]).run();
  app = (await buildApp(cfg, db, { webauthn: fakeWebAuthn() })).app;
});
afterEach(() => app.close());

const cookie = (personId: string) => `${SESSION_COOKIE}=${createSession(db, personId, `pk_${personId.slice(2, 3)}`).token}`;
async function call(method: string, url: string, c: string | undefined, body?: unknown) {
  const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { origin: ORIGIN, ...(c ? { cookie: c } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.statusCode, body: r.body, json: () => r.json() };
}
const settle = () => new Promise((r) => setTimeout(r, 50));
const keys = () => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') };
};

describe('gate round 3 (household 1): 0034 counts every trace of a person acting as themselves', () => {
  it('takeaways (also set aside), imports, devices, inbox decisions, AI runs of their takeaways, filters, networks', () => {
    const traces: [string, () => void][] = [
      ['takeaway', () => db.insert(t.reading).values({ personId: 'p_x0', bookId: 'b1', status: 'read', takeaway: 'mine', updatedAt: now() }).run()],
      ['hidden', () => db.insert(t.reading).values({ personId: 'p_x1', bookId: 'b1', status: 'read', hiddenTakeaway: 'mine', updatedAt: now() }).run()],
      ['import', () => db.insert(t.bookImport).values({ id: 'imp', personId: 'p_x2', importedBy: 'p_x2', format: 'pasted', state: 'done', createdAt: now() }).run()],
      ['device', () => db.insert(t.pushSubscription).values({ id: 'ps', personId: 'p_x3', endpoint: 'https://push.example.org/x', p256dh: 'k', auth: 'a', createdAt: now() }).run()],
      ['decision', () => db.insert(t.inboxDecision).values({ personId: 'p_x4', item: 'i', idx: 0, decision: 'added', decidedAt: now() }).run()],
      ['ai run', () => db.insert(t.aiRun).values({ id: 'r', job: 'proposeLinks', provider: 'ollama', model: 'm', promptVersion: '1', inputHash: 'h', startedAt: now(), takeawaysOf: 'p_x5' }).run()],
      ['filter', () => db.insert(t.savedFilter).values({ id: 'sf', personId: 'p_x6', name: 'f', q: 'x', createdAt: now() }).run()],
      ['network', () => db.insert(t.homeNetwork).values({ cidr: '192.168.1.0/24', addedBy: 'p_x7', addedAt: now() }).run()],
    ];
    db.insert(t.person).values([...traces.keys(), traces.length].map((i) => ({ id: `p_x${i}`, name: `X${i}`, role: 'adult' as const, handle: `x${i}` }))).run();
    for (const [, make] of traces) make();
    db.update(t.person).set({ passkeyEnrolled: 0 }).run();
    const sql = readFileSync(new URL('../drizzle/0034_gate_round2.sql', import.meta.url), 'utf8');
    db.$client.exec(sql.split('--> statement-breakpoint').map((x) => x.trim()).find((x) => x.startsWith('UPDATE `person`'))!);
    const flags = [...traces.keys(), traces.length].map((i) => db.select().from(t.person).where(eq(t.person.id, `p_x${i}`)).get()!.passkeyEnrolled);
    expect(flags).toEqual([...traces.map(() => 1), 0]); // the last one never acted as themselves
  });
  it('a first visit is no trace (round 4): people an admin added or imported have one too', () => {
    db.insert(t.person).values({ id: 'p_added', name: 'Added', role: 'adult', handle: 'added', firstVisitAt: now() }).run();
    const sql = readFileSync(new URL('../drizzle/0034_gate_round2.sql', import.meta.url), 'utf8');
    db.$client.exec(sql.split('--> statement-breakpoint').map((x) => x.trim()).find((x) => x.startsWith('UPDATE `person`'))!);
    expect(db.select().from(t.person).where(eq(t.person.id, 'p_added')).get()!.passkeyEnrolled).toBe(0);
  });
});

function privateIdea(id: string, bookId: string, name: string, owner: string) {
  db.insert(t.ideaProposal).values({ id, bookId, name, layer: 'core', confidence: 0.9, state: 'proposed', privateTo: owner }).run();
}

describe('gate round 3 (household 2, 3): a private-only idea lives in its own person\'s namespace', () => {
  it('a rename to a hidden idea\'s exact name is no 409: nothing answers whether it exists', async () => {
    privateIdea('ip1', 'b1', 'Grief after my divorce', 'p_sam');
    expect((await call('PUT', '/idea-proposals/ip1', cookie('p_sam'), { state: 'confirmed' })).status).toBe(200);
    db.insert(t.idea).values({ id: 'i_pub', name: 'Markets' }).run();
    const right = await call('PATCH', '/ideas/i_pub', cookie('p_eve'), { name: 'Grief after my divorce' });
    // Both kept, each under its clean name: Sam's untouched, Eve's apart by name_dup (round 4).
    expect(db.select().from(t.idea).all().filter((i) => i.name === 'Grief after my divorce').map((i) => i.nameDup).sort()).toEqual([0, 1]);
    const wrong = await call('PATCH', '/ideas/i_pub', cookie('p_eve'), { name: 'Grief after my wedding' });
    expect([right.status, wrong.status]).toEqual([200, 200]);
    expect(right.body).toContain('"Grief after my divorce"');
        // A visible idea's name is still refused.
    db.insert(t.idea).values({ id: 'i_pub2', name: 'Economics' }).run();
    expect((await call('PATCH', '/ideas/i_pub2', cookie('p_eve'), { name: 'Grief after my wedding' })).status).toBe(409);
  });
  it('another person\'s private confirmation of the same name makes a new idea; neither sees the other\'s rename log', async () => {
    privateIdea('ip1', 'b1', 'Grief after my divorce', 'p_sam');
    expect((await call('PUT', '/idea-proposals/ip1', cookie('p_sam'), { state: 'confirmed' })).status).toBe(200);
    const sams = db.select().from(t.idea).all().find((i) => i.name.includes('divorce'))!;
    expect((await call('PATCH', `/ideas/${sams.id}`, cookie('p_sam'), { name: 'Grief' })).status).toBe(200);
    privateIdea('ip2', 'b2', 'grief', 'p_eve');
    const eves = await call('PUT', '/idea-proposals/ip2', cookie('p_eve'), { state: 'confirmed' });
    expect(eves.status).toBe(200);
    const links = db.select().from(t.bookIdea).all();
    const ideaOf = (b: string) => links.find((l) => l.bookId === b)!.ideaId;
    expect(ideaOf('b2')).not.toBe(ideaOf('b1'));
    expect((await call('GET', '/ideas/renames', cookie('p_eve'))).body).not.toContain('divorce');
    expect((await call('GET', '/ideas/renames', cookie('p_admin'))).body).not.toContain('divorce');
    expect((await call('GET', '/ideas/renames', cookie('p_sam'))).body).toContain('divorce');
    // Eve's own idea answers its name, never the mark.
    const mine = await call('GET', '/ideas', cookie('p_eve'));
    expect(mine.body).toContain('grief');
    expect(mine.body).not.toContain('Grief"');
  });
});

describe('gate round 3 (household 4): the people log pages, filters, and keeps the weighty changes first', () => {
  it('200 renames after a role change: the first page still holds it; paging reaches every row once', async () => {
    expect((await call('PATCH', '/people/p_sam', cookie('p_admin'), { role: 'admin' })).status).toBe(200);
    const t0 = Date.now();
    for (let i = 0; i < 200; i++) recordChange(db, { personId: 'p_eve', name: 'Eve', kind: 'name', change: `name ${i}`, by: 'p_admin', now: new Date(t0 + 1000 + i) });
    const first = (await call('GET', '/people/changes', cookie('p_jo'))).json();
    expect(first.changes.some((c: { kind: string; change: string }) => c.kind === 'role' && c.change === 'role adult → admin')).toBe(true);
    expect(first.next).toBeTypeOf('string');
    const seen = new Set<string>(first.changes.filter((c: { kind: string }) => c.kind === 'name').map((c: { id: string }) => c.id));
    let next = first.next;
    while (next) {
      const page = (await call('GET', `/people/changes?before=${next}`, cookie('p_jo'))).json();
      expect(page.changes.length).toBeLessThanOrEqual(CHANGES_PAGE.size);
      for (const c of page.changes) { expect(seen.has(c.id)).toBe(false); seen.add(c.id); }
      next = page.next;
    }
    expect(seen.size).toBe(201);
    const roles = (await call('GET', '/people/changes?kind=role', cookie('p_jo'))).json();
    expect(roles.changes.map((c: { change: string }) => c.change)).toEqual(['role adult → admin']);
    const sam = (await call('GET', '/people/changes?person=p_sam', cookie('p_jo'))).json();
    expect(sam.changes.every((c: { personId: string }) => c.personId === 'p_sam')).toBe(true);
    expect((await call('GET', '/people/changes?kind=nonsense', cookie('p_jo'))).status).toBe(400);
  });
  it('a change of role and name is filed as two rows, each with its kind', async () => {
    expect((await call('PATCH', '/people/p_eve', cookie('p_admin'), { role: 'admin', name: 'Evie' })).status).toBe(200);
    const log = (await call('GET', '/people/changes?person=p_eve', cookie('p_admin'))).json().changes;
    expect(log.map((c: { kind: string }) => c.kind).sort()).toEqual(['name', 'role']);
  });
});

describe('gate round 3 (household, suspected): people notices waiting past the limit outlive a restart', () => {
  it('a new notifier (the next start) sends what the last one left, later', async () => {
    db.insert(t.pushSubscription).values({ id: 'ps_jo', personId: 'p_jo', endpoint: 'https://push.example.org/jo', ...keys(), createdAt: now() }).run();
    const pushed: string[] = [];
    const egress = { push: async (url: string) => { pushed.push(url); } } as never;
    const first = peopleNotifier(db, cfg, egress, { setTimer: () => undefined }); // its timer never fires: the restart
    for (let i = 0; i < PEOPLE_PUSH.max + 2; i++) first({ personId: 'p_sam', by: 'p_admin' });
    await settle();
    expect(db.select().from(t.pendingNotice).all().map((r) => r.id).sort()).toEqual(['p:p_jo', 'p:p_sam']);
    pushed.length = 0;
    let flush: (() => void) | undefined;
    peopleNotifier(db, cfg, egress, { setTimer: (f) => { flush = f; } });
    expect(flush).toBeTypeOf('function');
    flush!();
    await settle();
    expect(db.select().from(t.pendingNotice).all()).toEqual([]);
    expect(pushed).toEqual(['https://push.example.org/jo']); // Sam has no device
  });
  it('a device of a person removed while notices wait is kept as a copy and told', async () => {
    const pushed: string[] = [];
    const egress = { push: async (url: string) => { pushed.push(url); } } as never;
    let flush: (() => void) | undefined;
    const n = peopleNotifier(db, cfg, egress, { setTimer: (f) => { flush = f; } });
    for (let i = 0; i < PEOPLE_PUSH.max; i++) n({ personId: 'p_sam', by: 'p_admin' });
    const dev = { id: 'ps_eve', personId: 'p_eve', endpoint: 'https://push.example.org/eve', ...keys(), createdAt: now(), lastSentAt: null };
    n({ personId: 'p_eve', by: 'p_admin', devices: [dev] });
    db.delete(t.person).where(eq(t.person.id, 'p_eve')).run();
    expect(db.select().from(t.pendingNotice).where(eq(t.pendingNotice.id, 'd:ps_eve')).get()).toMatchObject({ endpoint: 'https://push.example.org/eve', personId: null });
    pushed.length = 0;
    flush!();
    await settle();
    expect(pushed).toEqual(['https://push.example.org/eve']);
  });
});
