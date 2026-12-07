// Changes to the household's people (gate round 2): each is logged for the admins (GET /people/changes) and told to
// the other admins and to the person (push/push.ts peopleNotifier). The log copies the name: a removed person's rows
// stay, their id set to null.
import { desc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { ulid } from 'ulid';
import type { Db } from '../db/open';
import * as t from '../db/schema';

/** What happened to a person, as the log says it. */
export type PersonChangeKind = 'added' | 'approved' | 'declined' | 'role' | 'name' | 'handle' | 'removed' | 'recovery';

export function recordChange(db: Db, o: { personId: string; name: string; change: string; by: string | null; now?: Date }): void {
  // A removed person is gone by now: the row keeps their name only.
  const there = (id: string | null) => (id && db.select({ id: t.person.id }).from(t.person).where(eq(t.person.id, id)).get() ? id : null);
  db.insert(t.personChange).values({ id: ulid(), personId: there(o.personId), name: o.name, change: o.change.slice(0, 300), byId: there(o.by), at: (o.now ?? new Date()).toISOString() }).run();
}

/** The latest 200 changes, newest first, for the admins. */
export function listChanges(db: Db): { id: string; personId: string | null; name: string; change: string; by: string | null; at: string }[] {
  const who = alias(t.person, 'who');
  return db.select({ c: t.personChange, by: who.name }).from(t.personChange).leftJoin(who, eq(who.id, t.personChange.byId))
    .orderBy(desc(t.personChange.at), desc(t.personChange.id)).limit(200).all()
    .map(({ c, by }) => ({ id: c.id, personId: c.personId, name: c.name, change: c.change, by: by ?? null, at: c.at }));
}
