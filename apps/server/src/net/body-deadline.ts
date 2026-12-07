// The deadline for a request's body (app.ts, gate rounds 2 and 3): its timers, and the share uploads spared it once
// their token or session passed (routes/inbox.ts).

/** How long any request but an authorised share upload may take to send its body. */
export const BODY_DEADLINE_MS = 30_000;

export const BODY_TIMERS = new WeakMap<object, NodeJS.Timeout>();
export const SPARED = new WeakSet<object>();

/** A share's upload whose token or session passed: its body's own limits hold from now on, not BODY_DEADLINE_MS. */
export function bodyDeadlineSpared(req: { raw: object }): void {
  const t = BODY_TIMERS.get(req.raw);
  if (t) clearTimeout(t);
  SPARED.add(req.raw);
}
