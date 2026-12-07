// One-time links to enrol a passkey (ADR 0010): the first admin's setup link, and invites for adults. The token
// travels in the link's #fragment (never in a request line or a log) and the database keeps only its hash.
import { closeSync, constants, fchmodSync, openSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { ulid } from 'ulid';
import type { Config } from '../config';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import { setupNeeded } from '../household/people';
import { hashToken, looksLikeToken, newToken } from './tokens';

export type Invite = typeof t.invite.$inferSelect;
const HOUR = 3_600_000;
export const SETUP_HOURS = 24;
export const INVITE_DAYS = 7;
export const SETUP_FILE = 'setup-link.txt';

export const SELF_HOURS = 24;
export const RECOVERY_HOURS = 24;
export type InviteKind = Invite['kind'];
const HOURS: Record<InviteKind, number> = { setup: SETUP_HOURS, admin: INVITE_DAYS * 24, self: SELF_HOURS, recovery: RECOVERY_HOURS };

/**
 * A new one-time link: 'setup', the first admin's (24 h); 'admin', an admin's invite for someone without a passkey
 * (7 days); 'self', your own for another device (24 h); 'recovery', `philobiblos recover`'s for an admin (24 h).
 */
export function createInvite(db: Db, cfg: Pick<Config, 'origin'>, o: { kind: InviteKind; personId?: string; createdBy?: string; now?: Date }) {
  const now = o.now ?? new Date();
  const token = newToken();
  const expiresAt = new Date(now.getTime() + HOURS[o.kind] * HOUR);
  db.insert(t.invite).values({
    id: ulid(), kind: o.kind, personId: o.personId ?? null, tokenHash: hashToken(token),
    createdBy: o.createdBy ?? null, createdAt: now.toISOString(), expiresAt: expiresAt.toISOString(),
  }).run();
  return { url: `${cfg.origin}/${o.kind === 'setup' ? 'setup' : 'enrol'}#${token}`, token, expiresAt };
}

/** The open invite a token belongs to (unused, unexpired), or null. */
export function findInvite(db: Db, token: unknown, now = new Date()): Invite | null {
  if (!looksLikeToken(token)) return null;
  return db.select().from(t.invite)
    .where(and(eq(t.invite.tokenHash, hashToken(token)), isNull(t.invite.usedAt), gt(t.invite.expiresAt, now.toISOString()))).get() ?? null;
}

/** Ends every open link of a person (after they enrol a passkey: one enrolment spends them all). */
export function spendInvites(db: Db, personId: string, now = new Date()): void {
  db.update(t.invite).set({ usedAt: now.toISOString() }).where(and(eq(t.invite.personId, personId), isNull(t.invite.usedAt))).run();
}

/** Marks an invite used; false if someone else used it first or it has expired. */
export function useInvite(db: Db, id: string, now = new Date()): boolean {
  return db.update(t.invite).set({ usedAt: now.toISOString() })
    .where(and(eq(t.invite.id, id), isNull(t.invite.usedAt), gt(t.invite.expiresAt, now.toISOString()))).run().changes === 1;
}

/** An open recovery link (`philobiblos recover`). */
export function openRecovery(db: Db, now = new Date()): boolean {
  return Boolean(db.select({ id: t.invite.id }).from(t.invite)
    .where(and(eq(t.invite.kind, 'recovery'), isNull(t.invite.usedAt), gt(t.invite.expiresAt, now.toISOString()))).get());
}

/**
 * Standalone start-up: while no admin can sign in, a fresh setup link (older ones stop working) is written to
 * PHILOBIBLOS_DATA_DIR/setup-link.txt, readable by Philobiblos's user only. The log says where the file is, never the link.
 * Once an admin can sign in, the file goes, unless it holds an open recovery link.
 */
export function ensureSetupLink(db: Db, cfg: Pick<Config, 'mode' | 'origin' | 'dataDir'>): string | null {
  if (cfg.mode !== 'standalone' || !setupNeeded(db)) {
    if (!openRecovery(db)) removeSetupLink(cfg);
    return null;
  }
  db.delete(t.invite).where(eq(t.invite.kind, 'setup')).run();
  const { url } = createInvite(db, cfg, { kind: 'setup' });
  return writeLinkFile(cfg, url);
}

/**
 * `philobiblos recover <handle>`: a one-time link (24 hours) for a member who lost their passkeys (an admin, or an adult
 * who once signed in: an admin's invite is never for them again) to enrol a new one, written to the same file as the
 * setup link. For the person who runs Philobiblos's container (they hold the data folder anyway). Never for a kid.
 */
export function createRecoveryLink(db: Db, cfg: Pick<Config, 'mode' | 'origin' | 'dataDir'>, handle: string, o: { force?: boolean } = {}): { file: string; personId: string; name: string } {
  if (cfg.mode !== 'standalone') throw new Error('in homerslab mode, Homeward signs people in');
  const p = db.select().from(t.person).where(and(eq(t.person.handle, handle), eq(t.person.state, 'active'))).get();
  if (!p || p.role === 'kid') throw new Error(`no admin or adult with the handle ${handle}`);
  // For someone who lost every passkey: one who still has one adds another from their own device (gate round 2). With
  // --force, when a passkey is listed but gone (a lost phone they cannot remove it from).
  const has = db.select({ id: t.passkey.id }).from(t.passkey).where(eq(t.passkey.personId, p.id)).get();
  if (has && !o.force) throw new Error(`${handle} still has a passkey: they add another from a device they sign in on (Settings, Passkeys). If it is lost, run recover ${handle} --force`);
  const { url } = createInvite(db, cfg, { kind: 'recovery', personId: p.id });
  return { file: writeLinkFile(cfg, url), personId: p.id, name: p.name };
}

/**
 * Writes the link file without following a link someone put there: the old name is removed (rm removes a symlink,
 * not its target), then the file is created anew, exclusively, 0600.
 */
function writeLinkFile(cfg: Pick<Config, 'dataDir'>, url: string): string {
  const file = join(cfg.dataDir, SETUP_FILE);
  rmSync(file, { force: true });
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, `${url}\n`);
  } finally {
    closeSync(fd);
  }
  return file;
}

export function removeSetupLink(cfg: Pick<Config, 'dataDir'>): void {
  rmSync(join(cfg.dataDir, SETUP_FILE), { force: true });
}
