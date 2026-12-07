// A person's own words about books (their takeaways) when their role changes (gate round 2): set aside while they are a
// kid (a kid has none, and adults act for kids), never deleted; theirs again as an adult. One of the few modules that
// may touch the takeaway column (test/library.test.ts, the takeaway boundary).
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/open';
import * as t from '../db/schema';

export function setAsideWords(db: Db, personId: string): void {
  db.update(t.reading).set({ hiddenTakeaway: t.reading.takeaway, takeaway: null }).where(and(eq(t.reading.personId, personId), isNotNull(t.reading.takeaway))).run();
}

export function restoreWords(db: Db, personId: string): void {
  db.update(t.reading).set({ takeaway: t.reading.hiddenTakeaway, hiddenTakeaway: null }).where(and(eq(t.reading.personId, personId), isNotNull(t.reading.hiddenTakeaway))).run();
}
