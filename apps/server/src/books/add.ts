// A book a person names by hand (the Backlog's "add", the first visit's read books): the household's book with that
// ISBN, or with that title and author, or a new one. Books are the household's (spec §3): no one owns the row.
import { eq } from 'drizzle-orm';
import { ulid } from 'ulid';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import { norm } from '../seed/import';

/**
 * A title as matching compares it: `norm`'s (lower case, Latin letters and digits only), or, for a title that has none
 * of those (one in another script, which `norm` leaves empty), the title itself in lower case, so two such titles are
 * never taken for one.
 */
export const titleKey = (title: string): string => norm(title) || `=${title.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()}`;

export interface NamedBook { title: string; author: string | null; isbn: string | null }

/** The book's id, found or added (`audience`: a new book's). Call it inside the transaction that uses the book. */
export function findOrAddBook(db: Db, b: NamedBook, audience: 'adult' | 'kids', now = new Date()): { id: string; added: boolean } {
  const normKey = `${norm(b.title)}|${norm(b.author ?? '')}`;
  const found = (b.isbn ? db.select({ id: t.book.id }).from(t.book).where(eq(t.book.isbn13, b.isbn)).get()?.id : undefined)
    ?? db.select({ id: t.book.id }).from(t.book).where(eq(t.book.normKey, normKey)).get()?.id;
  if (found) return { id: found, added: false };
  const id = ulid();
  db.insert(t.book).values({
    id, title: b.title, authorsJson: JSON.stringify(b.author ? [b.author] : []), isbn13: b.isbn, audience, normKey, createdAt: now.toISOString(),
  }).run();
  return { id, added: true };
}
