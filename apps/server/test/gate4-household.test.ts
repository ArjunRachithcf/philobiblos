// The fourth security gate's household findings (~/.cache/gate4-household/poc8.mts as a regression test): an idea kept
// apart from another person's hidden one of the same name carries no mark in its name, so nothing an adult can see or
// search tells whether such a hidden idea exists. docs/security.md "A household adult".
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseQuery } from '@philobiblos/contracts';
import { buildApp } from '../src/app';
import { SESSION_COOKIE, createSession } from '../src/auth/sessions';
import { loadConfig } from '../src/config';
import { openDb } from '../src/db/open';
import * as t from '../src/db/schema';
import { ORIGIN, fakeWebAuthn } from './helpers';

/** What Eve can learn: rename answers, her vocabulary, backlog searches, the names stored for her ideas. */
async function world(samHasGrief: boolean) {
  const base = mkdtempSync(join(tmpdir(), 'gate4-household-'));
  const cfg = loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: base, PHILOBIBLOS_KEYS_DIR: join(base, 'keys'), PHILOBIBLOS_EGRESS: 'off' });
  const db = openDb(join(base, 'db.sqlite'));
  const now = '2026-12-01T00:00:00.000Z'; // the same in both worlds
  db.insert(t.person).values([
    { id: 'p_admin', name: 'Alex', role: 'admin', handle: 'alex', passkeyEnrolled: 1 },
    { id: 'p_sam', name: 'Sam', role: 'adult', handle: 'sam', passkeyEnrolled: 1 },
    { id: 'p_eve', name: 'Eve', role: 'adult', handle: 'eve', passkeyEnrolled: 1 },
  ]).run();
  for (const b of ['b1', 'b2', 'b3']) db.insert(t.book).values({ id: b, title: `Book ${b}`, authorsJson: '[]', audience: 'adult', normKey: b, createdAt: now }).run();
  db.insert(t.idea).values([{ id: 'i_a', name: 'Alpha' }, { id: 'i_b', name: 'Beta' }]).run();
  db.insert(t.bookIdea).values([{ bookId: 'b1', ideaId: 'i_a', layer: 'core', confidence: 1, state: 'confirmed' }, { bookId: 'b2', ideaId: 'i_b', layer: 'core', confidence: 1, state: 'confirmed' }]).run();
  db.insert(t.candidate).values([{ personId: 'p_eve', bookId: 'b1', origin: 'wishlist', addedAt: now, touchedAt: now }, { personId: 'p_eve', bookId: 'b2', origin: 'wishlist', addedAt: now, touchedAt: now }]).run();
  if (samHasGrief) {
    db.insert(t.idea).values({ id: 'i_sam', name: 'Grief' }).run();
    db.insert(t.bookIdea).values({ bookId: 'b3', ideaId: 'i_sam', layer: 'core', confidence: 0.9, state: 'confirmed', privateTo: 'p_sam' }).run();
  }
  const { app } = await buildApp(cfg, db, { webauthn: fakeWebAuthn() });
  const eve = `${SESSION_COOKIE}=${createSession(db, 'p_eve').token}`;
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { origin: ORIGIN, cookie: eve, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.statusCode, body: r.body };
  };
  const out: Record<string, unknown> = {};
  out.rename = (await call('PATCH', '/ideas/i_a', { name: 'Grief' })).status;
  out.neighbour = (await call('PATCH', '/ideas/i_b', { name: 'Grief0' })).status;
  out.ideas = (await call('GET', '/ideas')).body;
  for (const q of ['idea:grief', 'idea:f2', 'idea:"grief⁣2"', 'idea:grief sort:title']) out[q] = (await call('GET', `/backlog?q=${encodeURIComponent(q)}`)).body;
  out.storedName = db.select().from(t.idea).all().find((i) => i.id === 'i_a')!.name;
  await app.close();
  return out;
}

describe('gate round 4 (household 1): a name kept apart from a hidden one carries no mark', () => {
  it('everything Eve sees, searches and stores is the same whether Sam has a hidden "Grief" or not', async () => {
    const [withSam, without] = [await world(true), await world(false)];
    expect(withSam.storedName).toBe('Grief');
    expect(withSam).toEqual(without);
    expect(JSON.stringify(Object.values(withSam))).not.toMatch(/\\u2063|\u2063/); // the keys are our own queries
  });
  it('a search term with an invisible character is refused, never searched for', () => {
    for (const q of ['idea:grief⁣2', 'grief​', 'author:⁠x']) {
      const p = parseQuery(q);
      expect(p.terms).toEqual([]);
      expect(p.errors).toHaveLength(1);
    }
  });
});
