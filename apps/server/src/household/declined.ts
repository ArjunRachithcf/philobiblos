// A decline holds against the mail-domain rule (philobiblos#34 slice 4b, review of #93). Under HomersLab a decline
// deletes the waiting row, and the edge sends the person again on their next request: without a record, the
// household's mail-domain rule would let them in as if no admin had said no. So a decline of a person the edge sent
// leaves one row: an HMAC of their Homeward id (never the id, their name or address) and when. The rule skips anyone
// with one; they wait for an admin, who sees "declined before" on the waiting list. It lasts until an admin approves
// that person (no expiry). The HMAC key is derived from the sealing key with HKDF-SHA-256 (info "declined-person"), so
// a copy of the database cannot tell which Homeward ids were declined. Without a readable sealing key nothing can be
// remembered, so the rule never matches (household/edge-mail.ts arriveFromEdge: fail closed).
import { createHmac, hkdfSync } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import { sealingKey } from './sealed';

/** The HMAC key of declines: HKDF-SHA-256 of the sealing key, info "declined-person" (never the sealing key itself). */
export function declinedKey(sealing: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', sealing, Buffer.alloc(0), 'declined-person', 32));
}

const keys = new WeakMap<object, Buffer | null>();
/** The key for this configuration (read once), or null: no sealing key, or one that cannot be read. */
export function declinedKeyOf(cfg: Pick<Config, 'sealingKey'>): Buffer | null {
  if (keys.has(cfg)) return keys.get(cfg)!;
  let k: Buffer | null;
  try { const s = sealingKey(cfg); k = s ? declinedKey(s) : null; } catch { k = null; }
  keys.set(cfg, k);
  return k;
}

const mac = (key: Buffer, externalId: string) => createHmac('sha256', key).update(externalId, 'utf8').digest('hex');

/** Whether an admin declined this Homeward id and has not approved it since. */
export function wasDeclined(db: Db, key: Buffer, externalId: string): boolean {
  return db.select({ m: t.declinedPerson.mac }).from(t.declinedPerson).where(eq(t.declinedPerson.mac, mac(key, externalId))).get() !== undefined;
}

/** Remembers a decline (inside the caller's transaction). */
export function rememberDecline(tx: Db, key: Buffer, externalId: string, now = new Date()): void {
  const m = mac(key, externalId);
  tx.insert(t.declinedPerson).values({ mac: m, declinedAt: now.toISOString() }).onConflictDoUpdate({ target: t.declinedPerson.mac, set: { declinedAt: now.toISOString() } }).run();
}

/** Forgets it: an admin approved the person (inside the caller's transaction). */
export function forgetDecline(tx: Db, key: Buffer, externalId: string): void {
  tx.delete(t.declinedPerson).where(eq(t.declinedPerson.mac, mac(key, externalId))).run();
}
