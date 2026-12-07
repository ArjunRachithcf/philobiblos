// The mail-domain rule under HomersLab (ADR 0011 "Rules that accept automatically", philobiblos#34 slice 4b).
//
// - The household's one rule there (Homeward has no join links): a domain an admin sets on People. Whoever the edge
//   sends with a verified address at exactly that domain (identity.ts, X-HomersLab-Email, ArjunRachithcf/homeward#248)
//   is let in at once, as an adult (RULE_ROLE), never an admin; everyone else waits for an admin, as before.
// - Offered only when the manifest asks the edge for the address (cfg.edgeEmail); otherwise the routes answer 404 and a
//   stored domain matches no one. Never a public mail provider's domain (cfg.publicMailDomains): 400 when set, and one
//   stored matches no one. Without the header the rule never matches: the person waits.
// - Never an address a person types: the only address is the edge's.
// - The address is kept as in slice 4a: on a waiting person's request (join_request.verified_address) while a rule asks
//   for it, shown to admins, and gone when they are decided or lapse; someone the rule let in keeps only the domain
//   (person.admitted_domain).
// - A decline holds against it (household/declined.ts): whom an admin declined waits again, until an admin approves them.
// - Setting a domain lets people in, so it needs a fresh sign-in (auth/hook.ts requireFreshSignIn: refused under HomersLab
//   until homeward#253); removing it only narrows, so an admin may do that at once.
import { eq, isNull } from 'drizzle-orm';
import type { Config } from '../config';
import { isPublicMailDomain } from '../config';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import type { Identity, Role } from '../identity';
import { mailDomain } from './join-code';
import { arrive, type Arrival } from './waiting';
import { declinedKeyOf, wasDeclined } from './declined';

type MailCfg = Pick<Config, 'mode' | 'edgeEmail' | 'publicMailDomains'>;

/** Whether the rule is offered: under HomersLab, when the manifest asks the edge for the verified address. */
export const edgeMailOffered = (cfg: MailCfg) => cfg.mode === 'homerslab' && cfg.edgeEmail === true;

/** The domain as stored (null: no rule), whether or not it may match. */
export function storedEdgeMailDomain(db: Db): string | null {
  return db.select({ d: t.householdSettings.edgeMailDomain }).from(t.householdSettings).where(eq(t.householdSettings.id, 1)).get()?.d ?? null;
}

/**
 * The domain a verified address must be at to be let in, or null: no rule, the rule not offered, a public provider's
 * domain, or a stored value that is not a domain (fail closed).
 */
export function edgeMailDomain(cfg: MailCfg, db: Db): string | null {
  if (!edgeMailOffered(cfg)) return null;
  const d = storedEdgeMailDomain(db);
  return d !== null && mailDomain(d) === d && !isPublicMailDomain(cfg.publicMailDomains, d) ? d : null;
}

export class EdgeMailError extends Error {
  constructor(readonly status: 400, message: string) { super(message); }
}

/**
 * Sets the rule (a domain) or removes it (null). The caller checks the admin, the mode and, for a domain, the fresh
 * sign-in. Removing it also drops the addresses kept for it: nothing asks for them any more.
 */
export function setEdgeMailDomain(cfg: MailCfg, db: Db, given: unknown): string | null {
  if (given === null) {
    db.transaction((tx) => {
      tx.insert(t.householdSettings).values({ id: 1 }).onConflictDoNothing().run();
      tx.update(t.householdSettings).set({ edgeMailDomain: null }).where(eq(t.householdSettings.id, 1)).run();
      tx.update(t.joinRequest).set({ verifiedAddress: null }).where(isNull(t.joinRequest.joinLinkId)).run();
    }, { behavior: 'immediate' });
    return null;
  }
  const d = mailDomain(given);
  if (!d) throw new EdgeMailError(400, 'domain: a domain such as example.org');
  if (isPublicMailDomain(cfg.publicMailDomains, d)) throw new EdgeMailError(400, `domain: anyone can have an address at ${d} (a public mail provider), so it cannot let anyone in`);
  db.insert(t.householdSettings).values({ id: 1 }).onConflictDoNothing().run();
  db.update(t.householdSettings).set({ edgeMailDomain: d }).where(eq(t.householdSettings.id, 1)).run();
  return d;
}

/**
 * A person the edge sends, with the household's mail-domain rule (the auth hook and /auth/session). A decline holds
 * against the rule (household/declined.ts); without a key to remember declines by, the rule matches no one.
 */
export function arriveFromEdge(cfg: MailCfg & Pick<Config, 'sealingKey'>, db: Db, id: Identity & { role: Role }, now = new Date()): Arrival {
  return arrive(db, id, now, {
    domain: () => (declinedKeyOf(cfg) ? edgeMailDomain(cfg, db) : null),
    declined: (externalId) => { const k = declinedKeyOf(cfg); return k === null || wasDeclined(db, k, externalId); },
  });
}
