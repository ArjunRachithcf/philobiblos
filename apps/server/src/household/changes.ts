// Changes to the household's people (gate round 2): each is logged for the admins (GET /people/changes) and told to
// the other admins and to the person (push/push.ts peopleNotifier). The log copies the name: a removed person's rows
// stay, their id set to null. Round 3: paged (before=), filtered by person and kind, and its first page always holds
// the latest role changes, removals and recovery links, however many other changes came after them.
import { and, desc, eq, inArray, lt, or, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { ulid } from 'ulid';
import type { Db } from '../db/open';
import * as t from '../db/schema';

/** What happened to a person, as the log files it. */
export const CHANGE_KINDS = ['added', 'approved', 'declined', 'role', 'name', 'handle', 'removed', 'recovery'] as const;
export type PersonChangeKind = (typeof CHANGE_KINDS)[number];
/** The kinds the first page always holds (CHANGES_PAGE.always of them). */
export const WEIGHTY: readonly PersonChangeKind[] = ['role', 'removed', 'recovery'];
export const CHANGES_PAGE = { size: 100, always: 50 } as const;

export function recordChange(db: Db, o: { personId: string; name: string; kind: PersonChangeKind; change: string; by: string | null; now?: Date }): void {
  // A removed person is gone by now: the row keeps their name only.
  const there = (id: string | null) => (id && db.select({ id: t.person.id }).from(t.person).where(eq(t.person.id, id)).get() ? id : null);
  db.insert(t.personChange).values({ id: ulid(), personId: there(o.personId), name: o.name, kind: o.kind, change: o.change.slice(0, 300), byId: there(o.by), at: (o.now ?? new Date()).toISOString() }).run();
}

export interface ChangeRow { id: string; personId: string | null; name: string; kind: string; change: string; by: string | null; at: string }

/**
 * A page of the log, newest first: CHANGES_PAGE.size changes older than `before` (an id from the last page's `next`),
 * of one person and kind when asked. The first page (no `before`) also holds the latest weighty changes of that filter.
 */
export function listChanges(db: Db, q: { before?: string; personId?: string; kind?: PersonChangeKind } = {}): { changes: ChangeRow[]; next: string | null } {
  const who = alias(t.person, 'who');
  const filter: SQL[] = [];
  if (q.personId) filter.push(eq(t.personChange.personId, q.personId));
  if (q.kind) filter.push(eq(t.personChange.kind, q.kind));
  const after = q.before ? db.select().from(t.personChange).where(eq(t.personChange.id, q.before)).get() : undefined;
  if (q.before && !after) return { changes: [], next: null };
  const older = after ? or(lt(t.personChange.at, after.at), and(eq(t.personChange.at, after.at), lt(t.personChange.id, after.id))) : undefined;
  const page = (extra: (SQL | undefined)[], n: number) => db.select({ c: t.personChange, by: who.name }).from(t.personChange)
    .leftJoin(who, eq(who.id, t.personChange.byId)).where(and(...filter, ...extra))
    .orderBy(desc(t.personChange.at), desc(t.personChange.id)).limit(n).all();
  const rows = page([older], CHANGES_PAGE.size + 1);
  const more = rows.length > CHANGES_PAGE.size;
  const shown = rows.slice(0, CHANGES_PAGE.size);
  const all = after ? shown : [...shown, ...page([inArray(t.personChange.kind, [...WEIGHTY])], CHANGES_PAGE.always).filter((r) => !shown.some((s) => s.c.id === r.c.id))];
  all.sort((a, b) => (a.c.at === b.c.at ? (a.c.id < b.c.id ? 1 : -1) : a.c.at < b.c.at ? 1 : -1));
  return {
    changes: all.map(({ c, by }) => ({ id: c.id, personId: c.personId, name: c.name, kind: c.kind, change: c.change, by: by ?? null, at: c.at })),
    next: more ? shown[shown.length - 1]!.c.id : null,
  };
}
