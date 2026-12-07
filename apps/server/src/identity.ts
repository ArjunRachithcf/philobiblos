// The HomersLab forwarded identity (ADR 0001, ADR 0009). The headers count only when the request comes straight from
// the configured proxy (PHILOBIBLOS_TRUSTED_PROXY, net/proxy.ts); from anywhere else they are ignored.
//
// X-HomersLab-Email (philobiblos#34 slice 4b, ArjunRachithcf/homeward#248): the person's mail address, which the edge
// sets only once their sign-in verified it, after deleting a client's copy, and only for an app whose manifest asks
// (`identity: {edge: homerslab-v2, email: true}`). Read only when Philobiblos's does (cfg.edgeEmail), only with the
// rest of the identity (from the trusted proxy), and only as one plain address (edgeMailAddress); anything else is no
// address. Never one a person types: no route takes an address under HomersLab.
import type { Config } from './config';
import { edgeAddress, isTrustedProxy } from './net/proxy';
import { plainAddress } from './net/smtp';

export const PERSON_HEADER = 'x-homerslab-person';
export const NAME_HEADER = 'x-homerslab-name';
export const ROLE_HEADER = 'x-homerslab-role';
export const EMAIL_HEADER = 'x-homerslab-email';

export type Role = 'admin' | 'adult' | 'kid';
/** `email`: the address the edge verified (slice 4b); null or absent: none (not asked, not verified, not one plain address). */
export interface Identity { externalId: string; name: string | null; role: Role | null; via: 'homerslab'; email?: string | null }

/**
 * The shape of an address the edge passes on: Homeward's edge.MailAddress (ArjunRachithcf/homeward#248), the same
 * pattern. One plain ASCII address: a dot-atom local part without braces, backtick or bar; a domain of two to nine
 * labels of letters, digits and dashes (none at a label's ends, at most 63), the last starting with a letter. No
 * display name, quotes, space, comma or line break, so a header sent twice (joined by a comma) is none.
 */
export const EDGE_MAIL_ADDRESS = /^[A-Za-z0-9!#$%&'*+/=?^_~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/**
 * The edge's address as Philobiblos keeps it, or null: exactly EDGE_MAIL_ADDRESS (no trimming, no case folding of the
 * whole), and also slice 4a's one plain address (net/smtp.ts plainAddress: at most 254 characters, a local part of at
 * most 64), whose form it takes (the domain in lower case). A repeated header (an array) is none.
 */
export function edgeMailAddress(v: unknown): string | null {
  if (typeof v !== 'string' || !EDGE_MAIL_ADDRESS.test(v)) return null;
  return plainAddress(v);
}

type Headers = Record<string, string | string[] | undefined>;

function one(headers: Headers, name: string): string | null {
  const v = headers[name];
  if (Array.isArray(v)) return null; // a repeated header is refused, not merged
  const t = v?.trim();
  return t ? t : null;
}

export function resolveIdentity(cfg: Pick<Config, 'mode' | 'trustedProxy'> & Partial<Pick<Config, 'edgeEmail'>>, remoteAddress: string | undefined, headers: Headers): Identity | null {
  // The edge's one address only (config.ts refuses a range or a list in homerslab mode; checked here again).
  if (cfg.mode !== 'homerslab' || !edgeAddress(cfg.trustedProxy) || !isTrustedProxy(cfg.trustedProxy, remoteAddress)) return null;
  const id = one(headers, PERSON_HEADER);
  if (!id || id.length > 200) return null;
  // The role exactly as HomersLab sends it: no case folding, no trimming.
  const rawRole = headers[ROLE_HEADER];
  const role = typeof rawRole === 'string' ? rawRole : null;
  const name = one(headers, NAME_HEADER);
  return {
    externalId: id,
    name: name ? name.slice(0, 60) : null,
    role: role === 'admin' || role === 'adult' || role === 'kid' ? role : null,
    via: 'homerslab',
    // Only when the manifest asks for it (and the edge's contract carries it); never trimmed or merged.
    ...(cfg.edgeEmail === true ? { email: edgeMailAddress(headers[EMAIL_HEADER]) } : {}),
  };
}
