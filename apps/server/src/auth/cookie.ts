// The session cookie on a request and its reply (ADR 0010), with the cookie's old names (sessions.ts
// LEGACY_SESSION_COOKIES) read until 0.2.0 and moved to the new one the first time they come.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import { LEGACY_SESSION_COOKIES, SESSION_COOKIE, SESSION_DAYS, cookieOptions, createSession, endSession, liveSession, sessionToken, type Session } from './sessions';

/**
 * The live session the request's cookie names, or null. A request that brought only the old cookie gets the new one
 * (the same token, for what is left of the session); the old one is cleared whenever it comes, alive or not, alone or not.
 */
export function requestSession(db: Db, req: FastifyRequest, reply: FastifyReply, now = new Date()): Session | null {
  const { token, legacy } = sessionToken(req.cookies);
  let s = liveSession(db, token, now);
  // an old name is cleared whenever it comes, also next to a newer one (which is then the one read)
  clearLegacy(req, reply);
  if (legacy) {
    // Only a session made before the cutover (migration 0034 marked every one that existed) comes under an old name,
    // and only once: moved to the new name, it never comes under an old one again (gate round 2: a token planted under
    // an old name, which another site on the same host could set, became a __Host- cookie).
    if (s && !s.legacyCookie) return null;
    const left = s ? Math.floor((new Date(s.expiresAt).getTime() - now.getTime()) / 1000) : 0;
    if (s && token && left > 0) {
      void reply.setCookie(SESSION_COOKIE, token, cookieOptions(left));
      db.update(t.session).set({ legacyCookie: 0 }).where(eq(t.session.id, s.id)).run();
      s = { ...s, legacyCookie: 0 };
    }
  }
  return s;
}

/** Clears the old names a request brought. */
function clearLegacy(req: FastifyRequest, reply: FastifyReply): void {
  for (const name of LEGACY_SESSION_COOKIES) if (req.cookies?.[name] !== undefined) void reply.clearCookie(name, { path: '/' });
}

/** Ends the sessions of every cookie a request may carry (sign-in replaces them, sign-out ends them). */
export function endRequestSessions(db: Db, req: FastifyRequest): void {
  for (const name of [SESSION_COOKIE, ...LEGACY_SESSION_COOKIES]) endSession(db, req.cookies?.[name]);
}

/** Clears every name. The new one's clearing keeps its __Host- attributes (Secure, Path=/), or the browser ignores it. */
export function clearSessionCookies(reply: FastifyReply): FastifyReply {
  let r = reply.clearCookie(SESSION_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'strict' });
  for (const name of LEGACY_SESSION_COOKIES) r = r.clearCookie(name, { path: '/' });
  return r;
}

/**
 * Signs a person in on this browser (an enrolment or a sign-in): its earlier session ends, a new one starts with the
 * passkey that made it (removing the passkey ends it), and the old cookie names are cleared.
 */
export function startSession(db: Db, req: FastifyRequest, reply: FastifyReply, personId: string, passkeyId: string): void {
  endRequestSessions(db, req);
  const { token } = createSession(db, personId, passkeyId);
  void reply.setCookie(SESSION_COOKIE, token, cookieOptions(SESSION_DAYS * 86_400));
  clearLegacy(req, reply);
}
