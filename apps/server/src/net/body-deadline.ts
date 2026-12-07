// The deadline for a request's body (app.ts, gate rounds 2 and 3): its timers, and the share uploads spared it once
// their token or session passed (routes/inbox.ts).

/** How long any request but an authorised share upload may take to send its body. */
export const BODY_DEADLINE_MS = 30_000;

/**
 * How long a connection may go without a byte either way (gate round 4: a client that stopped reading held its
 * connection, and the file being sent to it, for as long as it liked). Longer than a share upload's own idle limit
 * (shares.ts SHARE_UPLOADS.idleMs), so it never cuts one that is still within it.
 */
export const SOCKET_IDLE_MS = 60_000;

export const BODY_TIMERS = new WeakMap<object, NodeJS.Timeout>();
export const SPARED = new WeakSet<object>();

/** A share's upload whose token or session passed: its body's own limits hold from now on, not BODY_DEADLINE_MS. */
export function bodyDeadlineSpared(req: { raw: object }): void {
  const t = BODY_TIMERS.get(req.raw);
  if (t) clearTimeout(t);
  SPARED.add(req.raw);
}
