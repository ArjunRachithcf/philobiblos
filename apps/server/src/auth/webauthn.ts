// Passkeys (ADR 0010) with @simplewebauthn/server: discoverable credentials, user verification required at enrolment
// and at every sign-in, no attestation. Challenges live in memory for 5 minutes, are used once, and are capped per
// client and per store (Challenges), never evicted.
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Config } from '../config';

export interface NewCredential { id: string; publicKey: Uint8Array; counter: number; transports: string[]; backedUp: boolean }
export interface StoredCredential { id: string; publicKey: Uint8Array; counter: number; transports: string[] }

/** The WebAuthn operations Philobiblos needs; tests swap in a fake, production uses @simplewebauthn/server. */
export interface WebAuthn {
  registrationOptions(i: { userId: string; userName: string; exclude: StoredCredential[] }): Promise<{ challenge: string; options: object }>;
  verifyRegistration(i: { response: unknown; challenge: string }): Promise<NewCredential | null>;
  authenticationOptions(): Promise<{ challenge: string; options: object }>;
  /** The credential id the response claims, before any verification (to look the passkey up). */
  credentialId(response: unknown): string | null;
  verifyAuthentication(i: { response: unknown; challenge: string; credential: StoredCredential }): Promise<{ newCounter: number } | null>;
}

const transports = (t: string[]) => t as AuthenticatorTransport[];

/**
 * The name a passkey prompt shows (it was "Shelf" before philobiblos#30). Only the name: the RP ID stays the origin's
 * host (config.ts rpId), which is what a passkey is bound to, so the passkeys made under the old name keep signing in.
 */
export const RP_NAME = 'Philobiblos';

export function simpleWebAuthn(cfg: Pick<Config, 'origin' | 'rpId'>): WebAuthn {
  return {
    async registrationOptions({ userId, userName, exclude }) {
      const options = await generateRegistrationOptions({
        rpName: RP_NAME, rpID: cfg.rpId, userName, userDisplayName: userName,
        userID: new TextEncoder().encode(userId),
        attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: exclude.map((c) => ({ id: c.id, transports: transports(c.transports) })),
      });
      return { challenge: options.challenge, options };
    },
    async verifyRegistration({ response, challenge }) {
      try {
        const r = await verifyRegistrationResponse({
          response: response as RegistrationResponseJSON, expectedChallenge: challenge,
          expectedOrigin: cfg.origin, expectedRPID: cfg.rpId, requireUserVerification: true,
        });
        if (!r.verified) return null;
        const c = r.registrationInfo.credential;
        return { id: c.id, publicKey: c.publicKey, counter: c.counter, transports: c.transports ?? [], backedUp: r.registrationInfo.credentialBackedUp };
      } catch {
        return null;
      }
    },
    async authenticationOptions() {
      const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: 'required' });
      return { challenge: options.challenge, options };
    },
    credentialId(response) {
      const id = (response as { id?: unknown } | null)?.id;
      return typeof id === 'string' && /^[A-Za-z0-9_-]{16,1400}$/.test(id) ? id : null;
    },
    async verifyAuthentication({ response, challenge, credential }) {
      try {
        const r = await verifyAuthenticationResponse({
          response: response as AuthenticationResponseJSON, expectedChallenge: challenge,
          expectedOrigin: cfg.origin, expectedRPID: cfg.rpId, requireUserVerification: true,
          credential: { id: credential.id, publicKey: new Uint8Array(credential.publicKey), counter: credential.counter, transports: transports(credential.transports) },
        });
        return r.verified ? { newCounter: r.authenticationInfo.newCounter } : null;
      } catch {
        return null;
      }
    },
  };
}

/** A passkey's label as a person gives it: trimmed, at most 40 characters, 'Passkey' when empty. */
export const passkeyLabel = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 40) : 'Passkey');

/** The passkey row of a verified enrolment (auth.ts's links, join.ts's join links). */
export const passkeyRow = (cred: NewCredential, personId: string, label: string, createdAt: string, invitedBy: string | null = null) => ({
  id: cred.id, personId, publicKey: Buffer.from(cred.publicKey), counter: cred.counter,
  transportsJson: JSON.stringify(cred.transports), backedUp: cred.backedUp ? 1 : 0, label, createdAt, invitedBy,
});

export interface Pending {
  challenge: string; kind: 'enrol' | 'sign-in' | 'join'; inviteId?: string; name?: string; expires: number;
  /** 'join' (household/join-links.ts): the link, the presented token's hash (its rate limit) and the person to be. */
  joinLinkId?: string; tokenHash?: string; personId?: string;
  /** 'join' with the mail-domain rule (household/join-code.ts): the hash of the request whose code was right. */
  codeRequest?: string;
}

/** How many sign-in steps may wait at once: in all, per store, and per client (an address, an IPv6 /64). */
export const CHALLENGE_LIMITS = { max: 1000, perClient: 20 } as const;

/**
 * One-time challenges, 5 minutes, for enrolments (invites, join links): 'enrol' with 'join'. Sign-ins no longer wait
 * here (SignInSteps, below: stateless); the 'sign-in' store is kept for the kind's tests. Each holds at most `max` waiting, and each client (`put`'s `client`,
 * routes key it by net/proxy.ts addressKey) at most `perClient`; past either, `put` refuses (null: the route answers 429)
 * and nothing waiting is ever dropped for a newcomer, so a flood from many addresses cannot evict someone's step.
 */
export class Challenges {
  private readonly stores = { signIn: new Map<string, Pending & { client: string }>(), enrol: new Map<string, Pending & { client: string }>() };
  constructor(private readonly ttlMs = 5 * 60_000, private readonly max: number = CHALLENGE_LIMITS.max, private readonly perClient: number = CHALLENGE_LIMITS.perClient) {}
  private storeOf(kind: Pending['kind']) { return kind === 'sign-in' ? this.stores.signIn : this.stores.enrol; }
  /** A new step's id, or null when its store or this client has too many waiting. */
  put(p: Omit<Pending, 'expires'>, now = Date.now(), client = ''): string | null {
    const m = this.storeOf(p.kind);
    for (const [k, v] of m) if (v.expires <= now) m.delete(k);
    if (m.size >= this.max) return null;
    let mine = 0;
    for (const v of m.values()) if (v.client === client && ++mine >= this.perClient) return null;
    const id = randomBytes(18).toString('base64url');
    m.set(id, { ...p, client, expires: now + this.ttlMs });
    return id;
  }
  private find(id: string): { m: Map<string, Pending & { client: string }>; p: Pending } | null {
    for (const m of [this.stores.signIn, this.stores.enrol]) { const p = m.get(id); if (p) return { m, p }; }
    return null;
  }
  /** The step, left in place (a rate limit reads its link before deciding whether to take it). */
  peek(id: unknown, kind: Pending['kind'], now = Date.now()): Pending | null {
    if (typeof id !== 'string') return null;
    const f = this.find(id);
    return f && f.p.kind === kind && f.p.expires > now ? f.p : null;
  }
  /** The step, used once: taken whatever its kind (a wrong kind spends it too). */
  take(id: unknown, kind: Pending['kind'], now = Date.now()): Pending | null {
    if (typeof id !== 'string') return null;
    const f = this.find(id);
    if (!f) return null;
    f.m.delete(id);
    return f.p.kind === kind && f.p.expires > now ? f.p : null;
  }
}

/** How long a sign-in step lasts: the WebAuthn ceremony's own timeout, with room for a slow authenticator. */
export const SIGN_IN_STEP_MS = 120_000;
/** The most redeemed steps remembered (until they expire, for replay): past it, a redemption is refused, never forgotten. */
export const SIGN_IN_USED_MAX = 50_000;

/**
 * Sign-in steps without server state (gate round 2): a store of waiting steps, however capped, let anyone fill it and
 * keep the household from signing in. The step id carries its challenge and expiry, with an HMAC over both and the
 * client's key (net/proxy.ts clientKey) under a secret made at start; only redeemed ids are remembered, until they
 * expire, so each works once. A restart forgets the secret: steps under way start again.
 */
export class SignInSteps {
  private readonly secret = randomBytes(32);
  private readonly used = new Map<string, number>();
  constructor(private readonly ttlMs = SIGN_IN_STEP_MS, private readonly usedMax = SIGN_IN_USED_MAX) {}
  private mac(body: string, client: string) { return createHmac('sha256', this.secret).update(`${body}\n${client}`).digest('base64url'); }
  issue(challenge: string, client: string, now = Date.now()): string {
    const body = Buffer.from(JSON.stringify({ c: challenge, e: now + this.ttlMs })).toString('base64url');
    return `${body}.${this.mac(body, client)}`;
  }
  /** The step's challenge, once, for the client it was issued to and before it expires; else null ('full' when too many were redeemed lately). */
  redeem(id: unknown, client: string, now = Date.now()): string | null | 'full' {
    if (typeof id !== 'string' || id.length > 1024) return null;
    const [body, mac, extra] = id.split('.');
    if (!body || !mac || extra !== undefined) return null;
    const want = Buffer.from(this.mac(body, client));
    const got = Buffer.from(mac);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    let step: { c?: unknown; e?: unknown };
    try { step = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as typeof step; } catch { return null; }
    if (typeof step.c !== 'string' || typeof step.e !== 'number' || step.e <= now || step.e > now + this.ttlMs) return null;
    for (const [k, e] of this.used) if (e <= now) this.used.delete(k);
    if (this.used.has(body)) return null;
    if (this.used.size >= this.usedMax) return 'full';
    this.used.set(body, step.e);
    return step.c;
  }
}