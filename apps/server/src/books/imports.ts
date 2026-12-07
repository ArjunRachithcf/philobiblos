// Imports (ADR 0011 "The first visit", spec §4 and §9, philobiblos#34 slice 6): a person's books from a Goodreads or
// StoryGraph export, a plain CSV or pasted ISBNs and titles (books/import-file.ts reads them), into their library.
//
// - Whose: an import is its importer's own, for themselves or for a kid (adults act for kids; a kid never signs in).
//   Anyone else gets 404 for it, its Inbox item and its proposals, the answer an unknown id gets; another adult's books
//   cannot be imported (404, as their themes).
// - What it changes: each row's book (the household's of that ISBN, or title and author; else a new one, when the row
//   says enough to name it) and the person's reading of it: read rows read (with the export's finished day), currently-
//   reading and to-read kept so, and never a status lowered (a book read already stays read). Nothing is owned unless
//   "I own these" is ticked (`owned`), and then not a row the file itself says is not owned. A row that names no book
//   Philobiblos can tell (an ISBN alone, a title alone or one several books have) is asked of Open Library, if an admin
//   leaves it on (books/book-data.ts), by its ISBN or its title alone; one it cannot tell either waits in the
//   importer's Inbox (inbox/inbox.ts), to be added as written or skipped.
// - What counts: the reading statuses, at once (they are what the person says they read). Ideas from the imported books
//   are proposals (ADR 0004, ADR 0005): from the book data's subjects alone (ideas of the household's vocabulary they
//   name, and new names by name only), private to the importer and marked with the import, so they count in no brain
//   or score until the importer accepts them: each, every one of a book, or every one of the import. A kid's import
//   proposes none (a kid has an emotional map, not a brain).
// - What is kept: the books it named and the rows that wait (their title, author, ISBN and status); never the file,
//   its other columns or a skipped row's text. Open Library is asked in the background, one request at a time with a
//   pause (ImportLookups), at most IMPORT_LOOKUPS rows and IMPORT_META books an import.
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { ulid } from 'ulid';
import type { components } from '@philobiblos/contracts/openapi';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import { getPerson, view, type Person } from '../household/people';
import { plainName } from '../household/names';
import { EgressError, type Egress } from '../net/egress';
import { confirmIdeaProposal, knownIdea, proposeFromImport } from '../knowledge/from-run';
import { bookRef, importReading } from '../library/library';
import { bookKey, sameAuthor, titleKey } from './keys';
import { ImportFileError, parseImportCsv, parsePasted, type ImportRow, type ImportStatus, type ParsedImport, type Skipped } from './import-file';
import { identify, lookup, type Identified } from './openlibrary';

type S = components['schemas'];
export type BookImportView = S['BookImport'];
type ImportRec = typeof t.bookImport.$inferSelect;

export class ImportError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) { super(message); }
}

/** Rows of one import asked of Open Library at most, and books whose data it looks up for proposals. */
export const IMPORT_LOOKUPS = 500;
export const IMPORT_META = 100;
/** The pause between two requests to Open Library (the metadata job's). */
export const LOOKUP_PAUSE_MS = 1000;
/** Ideas proposed for one book at most, and the confidence an import's proposal carries (below every bar; never counted). */
export const PROPOSALS_PER_BOOK = 3;
export const IMPORT_CONFIDENCE = 0.5;
/** The books with open proposals one import's view lists at most (the rest are counted). */
export const VIEW_BOOKS = 200;

const NOT_FOUND = 'no such import';

/** The person whose books these are: yourself, or a kid; anyone else is no one here (404, the same words). */
export function importTarget(db: Db, viewerId: string, personId: string): Person {
  const viewer = getPerson(db, viewerId);
  const p = getPerson(db, personId);
  if (!viewer || viewer.role === 'kid' || !p || (p.id !== viewer.id && p.role !== 'kid')) throw new ImportError(404, 'no such person');
  return p;
}

/**
 * Whether an import may still write its person's library: its importer is still an adult member who acts for them (it
 * is their own, or the person is still a kid). An import an adult made for a kid stops writing when the kid becomes an
 * adult (or the importer a kid), checked at every write, as importTarget is at the start.
 */
export function importWritable(db: Db, imp: Pick<ImportRec, 'personId' | 'importedBy'>): boolean {
  const by = getPerson(db, imp.importedBy);
  const p = getPerson(db, imp.personId);
  return Boolean(by && by.role !== 'kid' && p && (p.id === by.id || p.role === 'kid'));
}

// Matching -----------------------------------------------------------------

interface Known { id: string; authors: string[]; isbn13: string | null }
/** The household's books by ISBN and by title (titleKey), read once for a whole import. */
interface Index { isbn: Map<string, string>; title: Map<string, Known[]>; top: string }

/**
 * The books table's newest row, as its rowid and its id (one step down its b-tree): every insert makes a new newest row
 * (rowid max + 1) with an id never used before (a ULID), so the marker changes with each book added, even one that took
 * a removed book's rowid (philobiblos#86 review). A removed book alone leaves it or not; matching re-checks a book it names.
 */
const newest = (db: Db) => {
  const r = db.select({ rowid: sql<number>`rowid`, id: t.book.id }).from(t.book).orderBy(sql`rowid desc`).limit(1).get();
  return r ? `${r.rowid}:${r.id}` : '';
};

function index(db: Db): Index {
  const ix: Index = { isbn: new Map(), title: new Map(), top: newest(db) };
  for (const b of db.select({ id: t.book.id, title: t.book.title, authorsJson: t.book.authorsJson, isbn13: t.book.isbn13 }).from(t.book).all()) {
    remember(ix, b.id, b.title, JSON.parse(b.authorsJson) as string[], b.isbn13);
  }
  return ix;
}

function remember(ix: Index, id: string, title: string, authors: string[], isbn13: string | null) {
  if (isbn13) ix.isbn.set(isbn13, id);
  const k = titleKey(title);
  ix.title.set(k, [...(ix.title.get(k) ?? []), { id, authors, isbn13 }]);
}

/**
 * The household's one book a row names: by ISBN, then by title (and author, when it has one); never a book with another
 * ISBN than the row's. 'none' when no book has that title; 'several' when more than one does and the row cannot tell
 * them apart (never a guess).
 */
export function matchRow(ix: Index, r: { title: string | null; author: string | null; isbn13: string | null }): string | 'none' | 'several' {
  if (r.isbn13) {
    const hit = ix.isbn.get(r.isbn13);
    if (hit) return hit;
  }
  if (!r.title) return 'none';
  const same = (ix.title.get(titleKey(r.title)) ?? []).filter((b) => !(r.isbn13 && b.isbn13 && b.isbn13 !== r.isbn13));
  const hits = r.author ? same.filter((b) => b.authors.some((a) => sameAuthor(a, r.author!))) : same;
  return hits.length === 1 ? hits[0]!.id : hits.length ? 'several' : 'none';
}

function addBook(db: Db, ix: Index, b: { title: string; author: string | null; isbn13: string | null }, audience: 'adult' | 'kids', iso: string): string {
  const id = ulid();
  // An ISBN another book has already (another row named it by title): the new book goes without it.
  const isbn13 = b.isbn13 && !ix.isbn.has(b.isbn13) ? b.isbn13 : null;
  db.insert(t.book).values({ id, title: b.title, authorsJson: JSON.stringify(b.author ? [b.author] : []), isbn13, audience, normKey: bookKey(b.title, b.author), createdAt: iso }).run();
  remember(ix, id, b.title, b.author ? [b.author] : [], isbn13);
  ix.top = newest(db);
  return id;
}

// What an import changes ---------------------------------------------------

/** "I own these": one copy, unless the household owns the book already. */
function own(db: Db, bookId: string, iso: string) {
  if (db.select({ id: t.copy.id }).from(t.copy).where(eq(t.copy.bookId, bookId)).get()) return;
  db.insert(t.copy).values({ id: ulid(), bookId, source: 'manual', acquiredAt: iso }).run();
}

interface Placed { status: ImportStatus; finishedAt: string | null; owned: boolean }

/** A row's book, now known: the reading, the copy if owned, and the book on the import's list. */
function place(db: Db, imp: ImportRec, bookId: string, added: boolean, r: Placed, iso: string) {
  if (!importWritable(db, imp)) throw new ImportError(404, 'no such person');
  importReading(db, imp.personId, bookId, r.status, r.finishedAt, iso);
  if (r.owned) own(db, bookId, iso);
  db.insert(t.importBook).values({ importId: imp.id, bookId, added: added ? 1 : 0 })
    .onConflictDoUpdate({ target: [t.importBook.importId, t.importBook.bookId], set: added ? { added: 1 } : { bookId } }).run();
}

// Proposals from the book data ------------------------------------------------

/** Open Library's housekeeping subjects (a library's, a format's, a list's), which say nothing a book is about. */
const HOUSEKEEPING = new Set([
  'accessible book', 'protected daisy', 'in library', 'lending library', 'large type books', 'internet archive wishlist', 'overdrive',
  'fiction', 'nonfiction', 'non-fiction', 'general', 'juvenile literature', 'juvenile fiction', 'open library staff picks',
  'translations into english', 'english language', 'textbooks', 'popular works', 'readers', 'large print books', 'electronic books',
]);

/** Subjects worth proposing as ideas: a heading's first part, one plain line of at most 60, not housekeeping, no codes. */
export function usefulSubjects(subjects: readonly string[]): string[] {
  const out: string[] = [];
  for (const s of subjects) {
    const head = plainName(s.split(' -- ')[0]!.replace(/\s+/g, ' ').trim(), 60);
    if (!head || /[:=<>{}[\]\\/|#]/.test(head) || /^\d/.test(head) || HOUSEKEEPING.has(head.toLowerCase())) continue;
    if (!out.some((o) => o.toLowerCase() === head.toLowerCase())) out.push(head);
  }
  return out;
}

/**
 * The book's proposals from its subjects, for an adult's import: up to PROPOSALS_PER_BOOK, the household's ideas they
 * name first, then new names (by name only: knowledge/from-run.ts). Marks the book as read for proposals either way.
 */
function propose(db: Db, imp: ImportRec, bookId: string, subjects: readonly string[]): number {
  const known: { ideaId: string; layer: 'core'; confidence: number }[] = [];
  const fresh: { name: string; layer: 'core'; confidence: number }[] = [];
  const useful = usefulSubjects(subjects);
  for (const name of useful) {
    if (known.length >= PROPOSALS_PER_BOOK) break;
    const ideaId = knownIdea(db, name, imp.importedBy);
    if (ideaId && !known.some((k) => k.ideaId === ideaId)) known.push({ ideaId, layer: 'core', confidence: IMPORT_CONFIDENCE });
  }
  for (const name of useful) {
    if (known.length + fresh.length >= PROPOSALS_PER_BOOK) break;
    if (!knownIdea(db, name, imp.importedBy)) fresh.push({ name, layer: 'core', confidence: IMPORT_CONFIDENCE });
  }
  const n = proposeFromImport(db, imp, bookId, known, fresh);
  db.update(t.importBook).set({ proposed: 1 }).where(and(eq(t.importBook.importId, imp.id), eq(t.importBook.bookId, bookId))).run();
  return n;
}

const subjectsOf = (json: string): string[] => { try { const v = JSON.parse(json) as unknown; return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []; } catch { return []; } };

/**
 * The metadata job found a book's data (jobs/books.ts refreshMetadata): the proposals of the adults' imports that named
 * it and have not read its data yet.
 */
export function proposeForImports(db: Db, bookId: string, subjects: readonly string[]): void {
  const waiting = db.select({ imp: t.bookImport }).from(t.importBook).innerJoin(t.bookImport, eq(t.bookImport.id, t.importBook.importId))
    .where(and(eq(t.importBook.bookId, bookId), eq(t.importBook.proposed, 0))).all();
  for (const { imp } of waiting) propose(db, imp, bookId, subjects);
}

// The import itself -------------------------------------------------------------

interface Summary { rows: number; skipped: Skipped[]; skippedCount: number; lookups: boolean }
const summaryOf = (imp: ImportRec): Summary => {
  try { return { rows: 0, skipped: [], skippedCount: 0, lookups: false, ...(JSON.parse(imp.summaryJson) as Partial<Summary>) }; } catch { return { rows: 0, skipped: [], skippedCount: 0, lookups: false }; }
};

function parseBody(body: unknown, today: string): { parsed: ParsedImport; owned: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ImportError(400, 'a JSON object is needed');
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['csv', 'pasted', 'owned'].includes(k)) throw new ImportError(400, `unknown field ${k.slice(0, 40)}`);
  if ((b.csv === undefined) === (b.pasted === undefined)) throw new ImportError(400, 'either csv (a file\'s text) or pasted (ISBNs or titles, one a line)');
  if (b.owned !== undefined && typeof b.owned !== 'boolean') throw new ImportError(400, 'owned: true or false');
  const text = b.csv ?? b.pasted;
  if (typeof text !== 'string') throw new ImportError(400, b.csv !== undefined ? 'csv: the file\'s text' : 'pasted: text');
  try {
    return { parsed: b.csv !== undefined ? parseImportCsv(text, today) : parsePasted(text), owned: b.owned === true };
  } catch (e) {
    if (e instanceof ImportFileError) throw new ImportError(400, e.message);
    throw e;
  }
}

/**
 * POST /people/{id}/imports: reads the file or the paste, then in one transaction places every row it can tell, keeps
 * the rest for Open Library (`lookups`: it is on) or the Inbox, and proposes ideas from the data the household has for
 * the books already. Open Library is asked afterwards (ImportLookups.kick).
 */
export function importBooks(db: Db, viewerId: string, personId: string, body: unknown, o: { lookups: boolean; now?: Date }): BookImportView & { ignoredColumns: string[] } {
  const p = importTarget(db, viewerId, personId);
  const now = o.now ?? new Date();
  const iso = now.toISOString();
  const { parsed, owned } = parseBody(body, iso.slice(0, 10));
  const kid = p.role === 'kid';
  const audience = kid ? 'kids' : 'adult';
  const imp = db.transaction((tx0) => {
    const tx = tx0 as unknown as Db;
    const summary: Summary = { rows: parsed.rows.length + parsed.skippedCount, skipped: parsed.skipped, skippedCount: parsed.skippedCount, lookups: o.lookups };
    const rec: ImportRec = { id: ulid(), personId: p.id, importedBy: viewerId, format: parsed.format, owned: owned ? 1 : 0, state: 'done', summaryJson: JSON.stringify(summary), createdAt: iso };
    tx.insert(t.bookImport).values(rec).run();
    const ix = index(tx);
    let waiting = 0;
    for (const r of parsed.rows) {
      const placed: Placed = { status: r.status, finishedAt: r.finishedAt, owned: owned && r.owned !== false };
      const m = matchRow(ix, r);
      if (m !== 'none' && m !== 'several') { place(tx, rec, m, false, placed, iso); continue; }
      // A title with an author or an ISBN names a book well enough to add it as the file has it.
      if (m === 'none' && r.title && (r.author || r.isbn13)) { place(tx, rec, addBook(tx, ix, { title: r.title, author: r.author, isbn13: r.isbn13 }, audience, iso), true, placed, iso); continue; }
      keepRow(tx, rec.id, r, placed, o.lookups ? 'pending' : 'unmatched');
      if (o.lookups) waiting++;
    }
    // A kid's import proposes nothing; an adult's, from the data the household has for its books already.
    if (kid) tx.update(t.importBook).set({ proposed: 1 }).where(eq(t.importBook.importId, rec.id)).run();
    else {
      const metas = tx.select({ bookId: t.bookMeta.bookId, subjects: t.bookMeta.subjectsJson, status: t.bookMeta.status }).from(t.importBook)
        .innerJoin(t.bookMeta, eq(t.bookMeta.bookId, t.importBook.bookId)).where(eq(t.importBook.importId, rec.id)).all();
      for (const m of metas) propose(tx, rec, m.bookId, m.status === 'found' ? subjectsOf(m.subjects) : []);
    }
    const unread = tx.select({ n: count() }).from(t.importBook).where(and(eq(t.importBook.importId, rec.id), eq(t.importBook.proposed, 0))).get()!.n;
    const state = o.lookups && (waiting > 0 || unread > 0) ? 'resolving' as const : 'done' as const;
    tx.update(t.bookImport).set({ state }).where(eq(t.bookImport.id, rec.id)).run();
    return { ...rec, state };
  });
  return { ...importView(db, imp, false), ignoredColumns: parsed.ignoredColumns };
}

function keepRow(db: Db, importId: string, r: ImportRow, placed: Placed, state: 'pending' | 'unmatched') {
  db.insert(t.importRow).values({ importId, idx: r.row, title: r.title, author: r.author, isbn13: r.isbn13, status: placed.status, finishedAt: placed.finishedAt, owned: placed.owned ? 1 : 0, state }).run();
}

// Open Library, in the background -----------------------------------------------

const refused = (e: unknown) => e instanceof EgressError && (e.reason === 'off' || e.reason === 'not-allowed' || (e.reason === 'status' && (e.status === 403 || e.status === 429)));

/**
 * Asks Open Library about imports' rows and books, one import at a time (the oldest resolving first), one request at a
 * time with a pause. Each step checks the switch again: off (or refused by Open Library), the import's rows still
 * waiting go to the Inbox and its books keep the proposals they have. Picks up after a restart (kick on start).
 */
export class ImportLookups {
  private running: Promise<void> | null = null;
  private closed = false;
  constructor(private readonly db: Db, private readonly egress: Egress, private readonly o: { on: () => boolean; sleep?: (ms: number) => Promise<void>; pauseMs?: number; now?: () => Date }) {}

  /** Starts working through the waiting imports unless it is already (the same promise then). */
  kick(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.running ??= this.run().finally(() => { this.running = null; });
    return this.running;
  }
  /** Resolves when nothing is being looked up (tests). */
  idle(): Promise<void> { return this.running ?? Promise.resolve(); }
  close(): Promise<void> { this.closed = true; return this.idle(); }

  private async run() {
    for (;;) {
      if (this.closed) return;
      const imp = this.db.select().from(t.bookImport).where(eq(t.bookImport.state, 'resolving')).orderBy(asc(t.bookImport.createdAt), asc(t.bookImport.id)).get();
      if (!imp) return;
      try { await this.one(imp); } catch {
        // Something unexpected (the database, say): the import is done with what it has; its rows go to the Inbox.
      }
      if (this.closed) return;
      this.finish(imp.id);
    }
  }

  /** Every row still pending goes to the Inbox, and the import is done. */
  private finish(importId: string) {
    this.db.transaction((tx) => {
      tx.update(t.importRow).set({ state: 'unmatched' }).where(and(eq(t.importRow.importId, importId), eq(t.importRow.state, 'pending'))).run();
      tx.update(t.bookImport).set({ state: 'done' }).where(eq(t.bookImport.id, importId)).run();
    });
  }

  private async one(imp: ImportRec) {
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const now = this.o.now ?? (() => new Date());
    let asked = 0;
    let stopped = false;
    const ask = async <T>(f: () => Promise<T>): Promise<T | null> => {
      if (stopped || this.closed || !this.o.on()) { stopped = true; return null; }
      if (asked++ > 0) await sleep(this.o.pauseMs ?? LOOKUP_PAUSE_MS);
      try { return await f(); } catch (e) {
        if (refused(e)) stopped = true;
        return null;
      }
    };
    const rows = this.db.select().from(t.importRow).where(and(eq(t.importRow.importId, imp.id), eq(t.importRow.state, 'pending'))).orderBy(asc(t.importRow.idx)).limit(IMPORT_LOOKUPS).all();
    let ix: Index | null = null;
    let stale = false;
    for (const r of rows) {
      if (stale) return;
      let found: Identified | null | 'ambiguous' = null;
      if (r.isbn13) { const isbn13 = r.isbn13; found = await ask(() => identify(this.egress, { isbn13 })); }
      if (found === null && r.title) { const title = r.title; found = await ask(() => identify(this.egress, { title, author: r.author })); }
      if (stopped || this.closed) return;
      const hit = found !== null && found !== 'ambiguous' ? found : null;
      // The household's books, read once for the import and again only when someone else added or removed one meanwhile
      // (one look at its newest row, never a full read a row: philobiblos#86 review).
      if (!ix || newest(this.db) !== ix.top) ix = index(this.db);
      const current = ix;
      this.db.transaction((tx0) => {
        const tx = tx0 as unknown as Db;
        // The import or the row may have gone meanwhile (its person removed, say).
        if (!tx.select({ x: t.importRow.idx }).from(t.importRow).where(and(eq(t.importRow.importId, imp.id), eq(t.importRow.idx, r.idx), eq(t.importRow.state, 'pending'))).get()) return;
        // No longer theirs to write (the kid it was for is an adult now): the row waits, and nothing is placed.
        if (!importWritable(tx, imp)) { stale = true; return; }
        if (!hit) { tx.update(t.importRow).set({ state: 'unmatched' }).where(and(eq(t.importRow.importId, imp.id), eq(t.importRow.idx, r.idx))).run(); return; }
        const iso = now().toISOString();
        const kid = getPerson(tx, imp.personId)?.role === 'kid';
        const ix = current;
        const named = { title: hit.title, author: hit.authors[0] ?? null, isbn13: r.isbn13 };
        let m = matchRow(ix, named);
        // A book removed since the index was read: read it again (rare; a removed book is never matched).
        if (m !== 'none' && m !== 'several' && !tx.select({ id: t.book.id }).from(t.book).where(eq(t.book.id, m)).get()) m = matchRow(index(tx), named);
        // Open Library's title and author name several of the household's books: still not one Philobiblos can tell.
        if (m === 'several') { tx.update(t.importRow).set({ state: 'unmatched' }).where(and(eq(t.importRow.importId, imp.id), eq(t.importRow.idx, r.idx))).run(); return; }
        const bookId = m !== 'none' ? m : addBook(tx, ix, named, kid ? 'kids' : 'adult', iso);
        place(tx, imp, bookId, m === 'none', { status: r.status, finishedAt: r.finishedAt, owned: r.owned === 1 }, iso);
        tx.delete(t.importRow).where(and(eq(t.importRow.importId, imp.id), eq(t.importRow.idx, r.idx))).run();
        if (kid) tx.update(t.importBook).set({ proposed: 1 }).where(and(eq(t.importBook.importId, imp.id), eq(t.importBook.bookId, bookId))).run();
        else if (!tx.select({ x: t.importBook.proposed }).from(t.importBook).where(and(eq(t.importBook.importId, imp.id), eq(t.importBook.bookId, bookId), eq(t.importBook.proposed, 1))).get()) propose(tx, imp, bookId, hit.subjects);
      });
    }
    // The import's books whose data it has not read yet: looked up as the metadata job does (and kept for it), then proposed from.
    if (stale || !importWritable(this.db, imp)) return;
    const books = this.db.select({ book: t.book }).from(t.importBook).innerJoin(t.book, eq(t.book.id, t.importBook.bookId))
      .where(and(eq(t.importBook.importId, imp.id), eq(t.importBook.proposed, 0))).orderBy(asc(t.book.id)).limit(IMPORT_META).all();
    for (const { book: b } of books) {
      // Its data came meanwhile (the metadata job): proposed from, with no request.
      const had = this.db.select().from(t.bookMeta).where(eq(t.bookMeta.bookId, b.id)).get();
      if (had) { this.db.transaction((tx) => { propose(tx as unknown as Db, imp, b.id, had.status === 'found' ? subjectsOf(had.subjectsJson) : []); }); continue; }
      const meta = await ask(() => lookup(this.egress, { title: b.title, authors: JSON.parse(b.authorsJson) as string[], isbn13: b.isbn13 }));
      if (stopped || this.closed) return;
      const iso = now().toISOString();
      this.db.transaction((tx0) => {
        const tx = tx0 as unknown as Db;
        if (!tx.select({ x: t.bookImport.id }).from(t.bookImport).where(eq(t.bookImport.id, imp.id)).get()) return;
        const row = meta
          ? { source: 'openlibrary', externalId: meta.externalId, description: meta.description, subjectsJson: JSON.stringify(meta.subjects), coverId: meta.coverId, status: 'found' as const, fetchedAt: iso }
          : { source: 'openlibrary', externalId: null, description: null, subjectsJson: '[]', coverId: null, status: 'not_found' as const, fetchedAt: iso };
        tx.insert(t.bookMeta).values({ bookId: b.id, ...row }).onConflictDoUpdate({ target: t.bookMeta.bookId, set: row }).run();
        propose(tx, imp, b.id, meta?.subjects ?? []);
      });
    }
  }
}

// What the importer sees --------------------------------------------------------

/** An import, for its importer only; anyone else: 404, the words an unknown id gets. */
export function ownImport(db: Db, viewerId: string, importId: string): ImportRec {
  const imp = typeof importId === 'string' && importId.length <= 40 ? db.select().from(t.bookImport).where(and(eq(t.bookImport.id, importId), eq(t.bookImport.importedBy, viewerId))).get() : undefined;
  if (!imp) throw new ImportError(404, NOT_FOUND);
  return imp;
}

/** The import's open proposals (the importer's to decide), optionally of one book. */
function openProposals(db: Db, imp: ImportRec, bookId?: string) {
  const ideaWhere = and(eq(t.bookIdea.importId, imp.id), eq(t.bookIdea.state, 'proposed'), eq(t.bookIdea.privateTo, imp.importedBy), bookId ? eq(t.bookIdea.bookId, bookId) : undefined);
  const newWhere = and(eq(t.ideaProposal.importId, imp.id), eq(t.ideaProposal.state, 'proposed'), eq(t.ideaProposal.privateTo, imp.importedBy), bookId ? eq(t.ideaProposal.bookId, bookId) : undefined);
  return { ideaWhere, newWhere };
}

export function importView(db: Db, imp: ImportRec, withBooks: boolean): BookImportView {
  const s = summaryOf(imp);
  const n = (q: { n: number } | undefined) => q?.n ?? 0;
  const rows = (state: 'pending' | 'unmatched') => n(db.select({ n: count() }).from(t.importRow).where(and(eq(t.importRow.importId, imp.id), eq(t.importRow.state, state))).get());
  const { ideaWhere, newWhere } = openProposals(db, imp);
  const p = getPerson(db, imp.personId);
  const out: BookImportView = {
    id: imp.id, format: imp.format, owned: imp.owned === 1, state: imp.state, createdAt: imp.createdAt,
    ...(p ? { person: view(db, p) } : {}),
    rows: s.rows,
    books: n(db.select({ n: count() }).from(t.importBook).where(eq(t.importBook.importId, imp.id)).get()),
    added: n(db.select({ n: count() }).from(t.importBook).where(and(eq(t.importBook.importId, imp.id), eq(t.importBook.added, 1))).get()),
    pending: rows('pending'), unmatched: rows('unmatched'),
    skipped: s.skipped, skippedCount: s.skippedCount, lookups: s.lookups,
    proposals: n(db.select({ n: count() }).from(t.bookIdea).where(ideaWhere).get()) + n(db.select({ n: count() }).from(t.ideaProposal).where(newWhere).get()),
  };
  if (!withBooks) return out;
  // The books with something to accept, each with its proposals (names only: ideas of the vocabulary, or new names).
  const by = new Map<string, { idea: string; new: boolean }[]>();
  for (const r of db.select({ bookId: t.bookIdea.bookId, name: t.idea.name }).from(t.bookIdea).innerJoin(t.idea, eq(t.idea.id, t.bookIdea.ideaId)).where(ideaWhere).all()) by.set(r.bookId, [...(by.get(r.bookId) ?? []), { idea: r.name, new: false }]);
  for (const r of db.select({ bookId: t.ideaProposal.bookId, name: t.ideaProposal.name }).from(t.ideaProposal).where(newWhere).all()) by.set(r.bookId, [...(by.get(r.bookId) ?? []), { idea: r.name, new: true }]);
  const ids = [...by.keys()];
  const books = ids.length ? db.select().from(t.book).where(inArray(t.book.id, ids)).all().sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)) : [];
  // The household's ideas first, then new names, each by name.
  out.withProposals = books.slice(0, VIEW_BOOKS).map((b) => ({ book: bookRef(b), ideas: by.get(b.id)!.sort((x, y) => Number(x.new) - Number(y.new) || x.idea.localeCompare(y.idea)) }));
  return out;
}

/** GET /imports: the caller's own imports (for themselves and for kids), newest first; at most 20. */
export function listImports(db: Db, viewerId: string): BookImportView[] {
  return db.select().from(t.bookImport).where(eq(t.bookImport.importedBy, viewerId)).orderBy(desc(t.bookImport.createdAt), desc(t.bookImport.id)).limit(20).all().map((i) => importView(db, i, false));
}

/**
 * POST /imports/{id}/accept: every open proposal of the import, or of one of its books (`bookId`), confirmed by its
 * importer (the same as confirming each: a new name becomes an idea, knowledge/from-run.ts). Returns how many.
 */
export function acceptImport(db: Db, viewerId: string, importId: string, body: unknown, now = new Date()): { confirmed: number } {
  const imp = ownImport(db, viewerId, importId);
  if (body !== undefined && body !== null && (typeof body !== 'object' || Array.isArray(body))) throw new ImportError(400, 'a JSON object is needed');
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (k !== 'bookId') throw new ImportError(400, `unknown field ${k.slice(0, 40)}`);
  if (b.bookId !== undefined && (typeof b.bookId !== 'string' || b.bookId.length > 40)) throw new ImportError(400, 'bookId: a book of the import');
  const bookId = b.bookId as string | undefined;
  if (bookId && !db.select({ x: t.importBook.bookId }).from(t.importBook).where(and(eq(t.importBook.importId, imp.id), eq(t.importBook.bookId, bookId))).get()) throw new ImportError(404, 'no such book in this import');
  const { ideaWhere, newWhere } = openProposals(db, imp, bookId);
  const at = now.toISOString();
  return db.transaction((tx0) => {
    const tx = tx0 as unknown as Db;
    let confirmed = tx.update(t.bookIdea).set({ state: 'confirmed', reviewedBy: viewerId, reviewedAt: at }).where(ideaWhere).run().changes;
    for (const p of tx.select().from(t.ideaProposal).where(newWhere).all()) { confirmIdeaProposal(tx, p, p.layer, viewerId, now); confirmed++; }
    return { confirmed };
  });
}

// The Inbox: an import's rows that name no book --------------------------------------

export const importItemId = (id: string) => `i_${id}`;

/** The rows of the import still waiting for its importer (unmatched, not decided). */
export function unmatchedRows(db: Db, importId: string, decided: ReadonlyMap<number, string> | undefined) {
  return db.select().from(t.importRow).where(and(eq(t.importRow.importId, importId), eq(t.importRow.state, 'unmatched'))).orderBy(asc(t.importRow.idx)).all()
    .filter((r) => !decided?.has(r.idx));
}

/** The import's Inbox item, or null when nothing of it waits. */
export function importItem(db: Db, imp: ImportRec, decided: ReadonlyMap<number, string> | undefined): S['InboxItem'] | null {
  // An import that may no longer write its person's library (household/people: they are an adult now) has nothing to add.
  if (!importWritable(db, imp)) return null;
  const rows = unmatchedRows(db, imp.id, decided);
  if (!rows.length) return null;
  const p = getPerson(db, imp.personId);
  return {
    id: importItemId(imp.id), kind: 'import_unmatched', createdAt: imp.createdAt,
    title: `${rows.length} book${rows.length === 1 ? '' : 's'} from your import${p && p.id !== imp.importedBy ? ` for ${p.name}` : ''} not matched`,
    import: { id: imp.id, format: imp.format, ...(p ? { person: view(db, p) } : {}) },
    found: rows.map((r) => ({ index: r.idx, title: r.title, author: r.author, ean: r.isbn13, decided: null })),
  };
}

/** One row as the Inbox decides it: added as written (for the import's person, with its status), or nothing to add by. */
export function addImportRow(db: Db, imp: ImportRec, idx: number, iso: string): string {
  const r = db.select().from(t.importRow).where(and(eq(t.importRow.importId, imp.id), eq(t.importRow.idx, idx), eq(t.importRow.state, 'unmatched'))).get();
  if (!r) throw new ImportError(404, 'no such book in this item');
  if (!r.title) throw new ImportError(400, 'no title to add it by: skip it, and add the book by hand');
  const p = getPerson(db, imp.personId);
  if (!p) throw new ImportError(404, 'no such book in this item');
  const ix = index(db);
  const m = matchRow(ix, r);
  // Several books of that title: the row cannot say which; the one added is the row as written, a book of its own.
  const bookId = m !== 'none' && m !== 'several' ? m : addBook(db, ix, { title: r.title, author: r.author, isbn13: r.isbn13 }, p.role === 'kid' ? 'kids' : 'adult', iso);
  place(db, imp, bookId, m === 'none' || m === 'several', { status: r.status, finishedAt: r.finishedAt, owned: r.owned === 1 }, iso);
  if (p.role === 'kid') db.update(t.importBook).set({ proposed: 1 }).where(and(eq(t.importBook.importId, imp.id), eq(t.importBook.bookId, bookId))).run();
  return bookId;
}

export { ImportFileError };
