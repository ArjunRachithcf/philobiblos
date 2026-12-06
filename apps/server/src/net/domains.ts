// Domain names, shared by the mail checks (mail/verify.ts) and the connector loader (connectors/load.ts), so the loader
// needs nothing of the mail verifier's. The public suffix list is tldts' own copy, in the package (no network at run
// time); tldts is pinned exactly and Dependabot keeps it current (philobiblos#72). Nothing of mailauth's is loaded here.
import { domainToASCII, domainToUnicode } from 'node:url';
import { getDomain } from 'tldts';

// What a domain compares as, once in A-labels: labels of letters, digits, "-" and "_", none empty. Anything else (the
// URL delimiters "/", "?", "#", "@", ":", a "%" escape, a space) is not a host name and never aligns.
const HOST = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const ASCII_LABEL = /^[a-z0-9_-]+$/;
const NON_ASCII = /[^\x00-\x7f]/;
const PSL = { allowIcannDomains: true, allowPrivateDomains: true, extractHostname: false } as const;

/**
 * One label in A-labels (RFC 5890), or null. A label with characters outside ASCII is converted after NFC and lower
 * case, and only when that is all IDNA changes in it: a fullwidth letter or any other UTS #46 mapping is refused, so two
 * names that only look alike never become one. A label with an ASCII character outside [a-z0-9-] is refused before any
 * conversion (the URL host parser would decode a "%41").
 */
const aLabel = (label: string): string | null => {
  if (!NON_ASCII.test(label)) return ASCII_LABEL.test(label) ? label : null;
  if (/[\x00-\x7f]/.test(label.replace(/[a-z0-9-]/g, ''))) return null;
  const u = label.normalize('NFC').toLowerCase();
  const a = domainToASCII(u);
  return a && !a.includes('.') && ASCII_LABEL.test(a) && domainToUnicode(a) === u ? a : null;
};

/** A domain as alignment compares it: lower case, A-labels, no root dot; null for anything that is not a host name. */
export const asciiDomain = (domain: string): string | null => {
  const d = domain.trim().toLowerCase().replace(/\.$/, '');
  if (!d) return null;
  const labels = d.split('.').map(aLabel);
  if (labels.some((l) => l === null)) return null;
  const out = labels.join('.');
  return HOST.test(out) ? out : null;
};

/** The organizational domain (RFC 7489 section 3.2): the public suffix list's registrable domain, or the name itself. */
export const orgDomain = (domain: string): string | null => {
  const d = asciiDomain(domain);
  return d === null ? null : getDomain(d, PSL) ?? d;
};

/**
 * Relaxed alignment (RFC 7489 section 3.1.1): the two domains have the same organizational domain. A signing domain
 * counts for a From only so: a connector may list `mail.shop.example` as a signer of `shop.example`, never another
 * organization's domain (a shared sending service's would let any of its customers sign as the shop). The DKIM check
 * and the ARC check use it alike, and connectors/load.ts refuses a signing domain that is aligned with none of its
 * connector's mail domains.
 */
export const relaxedAligned = (a: string, b: string): boolean => {
  const x = orgDomain(a);
  return x !== null && x === orgDomain(b);
};
