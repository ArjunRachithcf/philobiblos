// A book a person names by hand (the Backlog's "add", the first visit's read books): the household's book with that
// ISBN, or with that title and first author (books/keys.ts: letters and digits of every script), or a new one. Books
// are the household's (spec §3): no one owns the row.
//
// Matching reads every book's title and authors, never the stored norm_key: rows from before philobiblos#34 slice 6
// carry the seed's key (a-z and 0-9 only), under which titles in other scripts collided ("|", or their digits alone).
// They no longer match anything by it. Two books merged under such a key before cannot be told apart again
// automatically; nothing merges them further.
import { eq } from 'drizzle-orm';
import { ulid } from 'ulid';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import { bookKey, textKey, titleKey } from './keys';

export { titleKey };

export interface NamedBook { title: string; author: string | null; isbn: string | null }

/** The book's id, found or added (`audience`: a new book's). Call it inside the transaction that uses the book. */
export function findOrAddBook(db: Db, b: NamedBook, audience: 'adult' | 'kids', now = new Date()): { id: string; added: boolean } {
  const tk = titleKey(b.title);
  const ak = textKey(b.author ?? '');
  const found = (b.isbn ? db.select({ id: t.book.id }).from(t.book).where(eq(t.book.isbn13, b.isbn)).get()?.id : undefined)
    ?? db.select({ id: t.book.id, title: t.book.title, authorsJson: t.book.authorsJson }).from(t.book).all()
      .find((r) => titleKey(r.title) === tk && textKey((JSON.parse(r.authorsJson) as string[])[0] ?? '') === ak)?.id;
  if (found) return { id: found, added: false };
  const id = ulid();
  db.insert(t.book).values({
    id, title: b.title, authorsJson: JSON.stringify(b.author ? [b.author] : []), isbn13: b.isbn, audience, normKey: bookKey(b.title, b.author), createdAt: now.toISOString(),
  }).run();
  return { id, added: true };
}
