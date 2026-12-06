// Book data (ADR 0011 "The first visit", spec §4 Settings and §9, philobiblos#34 slice 6): whether Philobiblos asks Open
// Library about books, and what leaves when it does. An admin's switch (household_settings.open_library, on by default):
// off, openlibrary.org and covers.openlibrary.org leave the egress allowlist (net/egress.ts egressRules), so no job and
// no import can reach them, and an import matches against the household's own books only. PHILOBIBLOS_EGRESS=off turns
// it off for the whole server, whatever the switch says.
import { eq } from 'drizzle-orm';
import type { Db } from '../db/open';
import * as t from '../db/schema';

export class BookDataError extends Error {}

/** The switch as stored (the settings row is made at the first start: jobs/schedule.ts initHousehold). */
export function openLibraryOn(db: Db): boolean {
  return (db.select({ on: t.householdSettings.openLibrary }).from(t.householdSettings).where(eq(t.householdSettings.id, 1)).get()?.on ?? 1) === 1;
}

/**
 * What leaves for book data while it is on (Settings' "what leaves"): each line names the host and the fields, as
 * books/openlibrary.ts and jobs/books.ts send them. Nothing about a person, an author or the household.
 */
export const OPEN_LIBRARY_LEAVES = [
  'To openlibrary.org: a book’s ISBN, and its title when it has none or Open Library does not know the ISBN (never its author, a person or anything of the household), to find its subjects, description and cover',
  'To covers.openlibrary.org, and the Internet Archive’s hosts it sends covers from: the number of a cover Open Library named',
] as const;

export interface BookDataView { openLibrary: boolean; egress: boolean; leaves: string[] }

/** Settings.bookData: the switch, whether the server lets anything leave at all, and what leaves now. */
export function bookDataView(db: Db, cfg: { egress: boolean }): BookDataView {
  const on = openLibraryOn(db);
  return { openLibrary: on, egress: cfg.egress, leaves: on && cfg.egress ? [...OPEN_LIBRARY_LEAVES] : [] };
}

/** PATCH /settings `bookData` (admins): `{ openLibrary: boolean }`, checked before anything is written. */
export function checkBookData(body: unknown): (db: Db) => void {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BookDataError('bookData: a JSON object is needed');
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (k !== 'openLibrary') throw new BookDataError(`bookData: unknown field ${k.slice(0, 40)}`);
  if (typeof b.openLibrary !== 'boolean') throw new BookDataError('bookData.openLibrary: true or false');
  const on = b.openLibrary ? 1 : 0;
  return (db) => { db.update(t.householdSettings).set({ openLibrary: on }).where(eq(t.householdSettings.id, 1)).run(); };
}
