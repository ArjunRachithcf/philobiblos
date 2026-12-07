// The HomersLab forwarded identity (ADR 0001, ADR 0009). The headers count only when the request comes straight from
// the configured proxy (PHILOBIBLOS_TRUSTED_PROXY, net/proxy.ts); from anywhere else they are ignored. Each must come
// once: a request with any of them twice (read from the raw header list, since Node joins repeats with ", ") has no
// identity. X-HomersLab-Name is percent-encoded UTF-8 (edgeName), one plain line.
//
// X-HomersLab-Email (philobiblos#34 slice 4b, ArjunRachithcf/homeward#248): the person's mail address, which the edge
// sets only once their sign-in verified it, after deleting a client's copy, and only for an app whose manifest asks
// (`identity: {edge: homerslab-v2, email: true}`). Read only when Philobiblos's does (cfg.edgeEmail), only with the
// rest of the identity (from the trusted proxy), and only as one plain address (edgeMailAddress); anything else is no
// address. Never one a person types: no route takes an address under HomersLab.
import type { Config } from './config';
import { edgeAddress, isTrustedProxy } from './net/proxy';
import { plainAddress } from './net/smtp';
import { plainName } from './household/names';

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

/** The identity headers: each must come once. */
const IDENTITY_HEADERS = [PERSON_HEADER, NAME_HEADER, ROLE_HEADER, EMAIL_HEADER, 'x-homerslab-auth-time'];

/**
 * Whether any identity header came more than once. Node joins a repeated header it does not know with ", " into one
 * string (an array only for a few, set-cookie among them), so the joined value cannot tell; the raw header list can.
 */
export function repeatedIdentityHeader(rawHeaders: readonly string[] | undefined): boolean {
  if (!rawHeaders) return false;
  const seen = new Set<string>();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const n = rawHeaders[i]!.toLowerCase();
    if (!IDENTITY_HEADERS.includes(n)) continue;
    if (seen.has(n)) return true;
    seen.add(n);
  }
  return false;
}

/** The longest name kept, in code points (a surrogate pair is never cut in two). */
export const NAME_MAX = 60;

/**
 * X-HomersLab-Name as Philobiblos keeps it, or null (the person is then called by the name they had, or "Someone"). The
 * contract: UTF-8, percent-encoded (RFC 3986), since a header carries bytes Node reads as Latin-1; plain printable ASCII
 * is taken as it is. A malformed escape, invalid UTF-8, or a raw byte outside ASCII is no name. Then cut to NAME_MAX code
 * points and one plain line (household/names.ts plainName: no control, bidi or invisible characters).
 */
export function edgeName(raw: string | null): string | null {
  if (raw === null || raw.length > 4096) return null;
  if (/[^\x20-\x7e]/.test(raw)) return null;
  let decoded: string;
  try { decoded = raw.includes('%') ? decodeURIComponent(raw) : raw; } catch { return null; }
  return plainName(Array.from(decoded.trim()).slice(0, NAME_MAX).join(''), NAME_MAX * 2);
}

export function resolveIdentity(cfg: Pick<Config, 'mode' | 'trustedProxy'> & Partial<Pick<Config, 'edgeEmail'>>, remoteAddress: string | undefined, headers: Headers, rawHeaders?: readonly string[]): Identity | null {
  // The edge's one address only (config.ts refuses a range or a list in homerslab mode; checked here again).
  if (cfg.mode !== 'homerslab' || !edgeAddress(cfg.trustedProxy) || !isTrustedProxy(cfg.trustedProxy, remoteAddress)) return null;
  // An identity header sent twice is no identity at all: the edge sets each once, so a second is not the edge's.
  if (repeatedIdentityHeader(rawHeaders)) return null;
  const id = one(headers, PERSON_HEADER);
  // A comma is what a repeated header becomes when joined: never part of an id.
  if (!id || id.length > 200 || id.includes(',')) return null;
  // The role exactly as HomersLab sends it: no case folding, no trimming.
  const rawRole = headers[ROLE_HEADER];
  const role = typeof rawRole === 'string' ? rawRole : null;
  return {
    externalId: id,
    name: edgeName(one(headers, NAME_HEADER)),
    role: role === 'admin' || role === 'adult' || role === 'kid' ? role : null,
    via: 'homerslab',
    // Only when the manifest asks for it (and the edge's contract carries it); never trimmed or merged.
    ...(cfg.edgeEmail === true ? { email: edgeMailAddress(headers[EMAIL_HEADER]) } : {}),
  };
}
