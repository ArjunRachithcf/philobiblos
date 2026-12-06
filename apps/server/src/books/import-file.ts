// What an import reads from a file or a paste (ADR 0011 "The first visit", philobiblos#34 slice 6): a Goodreads export, a
// StoryGraph export, a plain CSV (title, author, ISBN; a status if it has one) or pasted lines (an ISBN or a title
// each). Pure: no database, no clock but the `today` it is given.
//
// - The CSV is read by orders/csv.ts in one linear pass, bounded before anything is read: IMPORT_LIMITS' characters,
//   rows, columns and cells. Only the columns below are read; every other column (a review, private notes, tags) is
//   walked through and never kept, and its names come back in `ignoredColumns`.
// - Every cell is text and stays text: a title that starts like a formula (`=`, `+`, `-`, `@`) is kept as it was written,
//   never run or read as anything else, and a spreadsheet meets it again only through orders/list.ts, which guards it. A
//   cell Philobiblos's own list guarded reads back without its guard (orders/list.ts unguardCell). Goodreads writes its
//   ISBNs as `="0441172717"` (so a spreadsheet keeps the zero): only an ISBN column is read through that wrapping, and
//   only to its digits.
// - A text Philobiblos keeps is NFKC, without invisible format characters, one line, no control or default-ignorable
//   character, no U+FFFD (a file not in UTF-8 is refused whole: its words would match no book) and no run of 12 digits
//   (a card or account number has no place in a title; ADR 0009). A row that fails is skipped and named back by its
//   number and Philobiblos's reason, never its text.
// - Statuses: only rows the export marks read are read; currently-reading and to-read keep theirs, a book not finished
//   (did-not-finish, dnf, abandoned) is abandoned, a paused one reading, any other shelf to-read. A plain CSV without a
//   status column, and a paste, are books read (the first visit asks for those).
import { bookIsbn } from './isbn';
import { CsvError, parseCsv } from '../orders/csv';
import { unguardCell } from '../orders/list';
import { safeField } from '../mail/read';
import { plainName } from '../household/names';

export type ImportFormat = 'goodreads' | 'storygraph' | 'generic' | 'pasted';
export type ImportStatus = 'to_read' | 'reading' | 'read' | 'abandoned';

/**
 * A CSV of at most 4,000,000 characters, 5,000 rows below its header, 60 columns and 2,000 characters in a cell it
 * reads; a paste of at most 200,000 characters and 1,000 lines. A title 300 characters at most, an author 200.
 */
export const IMPORT_LIMITS = { chars: 4_000_000, rows: 5000, columns: 60, cell: 2000, pastedChars: 200_000, pastedLines: 1000, title: 300, author: 200 } as const;
/** At most this many skipped rows are named back one by one (the rest are counted). */
export const SKIPPED_SHOWN = 50;

export class ImportFileError extends Error {}

export interface ImportRow {
  /** Its row in the file (the header is row 1) or its line in the paste. */
  row: number;
  title: string | null;
  author: string | null;
  isbn13: string | null;
  status: ImportStatus;
  /** When it was finished (YYYY-MM-DD), only for a row read whose export says so. */
  finishedAt: string | null;
  /** Whether the file says it is owned: null when it has no such column. */
  owned: boolean | null;
}
export interface Skipped { row: number; reason: string }
export interface ParsedImport { format: ImportFormat; rows: ImportRow[]; skipped: Skipped[]; skippedCount: number; ignoredColumns: string[] }

type Field = 'title' | 'author' | 'isbn' | 'isbn13' | 'status' | 'finished' | 'owned';

/** The columns each export names (its own header, lower case) and what they are; every other column is not read. */
const FORMATS: Record<Exclude<ImportFormat, 'pasted'>, { needs: string[]; columns: Record<string, Field> }> = {
  goodreads: {
    needs: ['book id', 'title', 'author', 'exclusive shelf'],
    columns: { title: 'title', author: 'author', isbn: 'isbn', isbn13: 'isbn13', 'exclusive shelf': 'status', 'date read': 'finished', 'owned copies': 'owned' },
  },
  storygraph: {
    needs: ['title', 'authors', 'isbn/uid', 'read status'],
    columns: { title: 'title', authors: 'author', 'isbn/uid': 'isbn', 'read status': 'status', 'last date read': 'finished', 'owned?': 'owned' },
  },
  generic: {
    needs: [],
    columns: { title: 'title', author: 'author', authors: 'author', isbn: 'isbn', isbn13: 'isbn13', ean: 'isbn', status: 'status', shelf: 'status' },
  },
};

/** A status as the exports and a plain CSV write it; anything else on a shelf is to-read (only read is read). */
const STATUS: Record<string, ImportStatus> = {
  read: 'read', 'currently-reading': 'reading', 'currently reading': 'reading', reading: 'reading', paused: 'reading',
  'to-read': 'to_read', 'to read': 'to_read', to_read: 'to_read', 'want to read': 'to_read',
  'did-not-finish': 'abandoned', 'did not finish': 'abandoned', dnf: 'abandoned', abandoned: 'abandoned',
};

const headerName = (h: string) => h.normalize('NFKC').replace(/\p{Cf}/gu, '').trim().toLowerCase();

/** The export this header is: Goodreads, StoryGraph, or a plain CSV with a title or ISBN column; else refused. */
export function formatOf(header: string[]): Exclude<ImportFormat, 'pasted'> {
  const names = new Set(header.map(headerName));
  for (const f of ['goodreads', 'storygraph'] as const) if (FORMATS[f].needs.every((n) => names.has(n))) return f;
  if (['title', 'isbn', 'isbn13', 'ean'].some((n) => names.has(n))) return 'generic';
  throw new ImportFileError('csv: not an export Philobiblos reads: a Goodreads or StoryGraph export, or a CSV with a title or isbn column');
}

class RowError extends Error {}

/**
 * A text cell as Philobiblos keeps it, or null when empty. RowError (the row is skipped) for one it will not keep;
 * ImportFileError (the file is refused) for one that shows the file is not UTF-8.
 */
export function cleanText(raw: string, max: number, what: string, csv = true): string | null {
  const s = (csv ? unguardCell(raw) : raw).normalize('NFKC').replace(/\p{Cf}/gu, '').trim();
  if (!s) return null;
  if (s.includes('\ufffd')) throw new ImportFileError('it holds a character that could not be read: save the file as UTF-8 (in a spreadsheet: CSV UTF-8)');
  if (s.length > max) throw new RowError(`its ${what} is longer than ${max} characters`);
  if (plainName(s, max) !== s) throw new RowError(`its ${what} holds a line break or a character that cannot be shown`);
  if (safeField(s, []) === null) throw new RowError(`its ${what} holds a run of 12 or more digits, which Philobiblos never keeps`);
  return s;
}

/** An ISBN cell: Goodreads' `="…"` wrapping read through, then an ISBN-13 or ISBN-10 with its check digit; else none. */
export function isbnCell(raw: string): string | null {
  const wrapped = /^="([^"]{0,40})"$/.exec(raw.trim());
  const v = (wrapped ? wrapped[1]! : raw).trim();
  return v ? bookIsbn(v) : null;
}

/** A day an export says a book was finished (YYYY/MM/DD or YYYY-MM-DD), one that has come; else none. */
export function finishedDay(raw: string, today: string): string | null {
  const m = /^(\d{4})[/-](\d{2})[/-](\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day && day >= '1900-01-01' && day <= today ? day : null;
}

const ownedCell = (format: ImportFormat, raw: string): boolean | null => {
  const v = raw.trim().toLowerCase();
  if (format === 'goodreads') return /^\d{1,4}$/.test(v) ? Number(v) > 0 : null;
  return v === 'yes' || v === 'true' ? true : v === 'no' || v === 'false' ? false : null;
};

function note(out: ParsedImport, row: number, reason: string) {
  out.skippedCount++;
  if (out.skipped.length < SKIPPED_SHOWN) out.skipped.push({ row, reason });
}

/** A CSV export or a plain CSV, read; refused whole (ImportFileError) when it cannot be read as one. */
export function parseImportCsv(text: string, today: string): ParsedImport {
  // Set by the header, in parseCsv's `read` (an object: a closure's assignments are not narrowed away).
  const got: { format: Exclude<ImportFormat, 'pasted'> | null; fields: (Field | null)[] } = { format: null, fields: [] };
  const ignored: string[] = [];
  let records: string[][];
  try {
    records = parseCsv(text, {
      limits: { chars: IMPORT_LIMITS.chars, rows: IMPORT_LIMITS.rows + 1, columns: IMPORT_LIMITS.columns, cell: IMPORT_LIMITS.cell },
      // The header decides which columns are read at all; the others' cells are never kept.
      read: (header) => {
        const format = got.format = formatOf(header);
        const cols = FORMATS[format].columns;
        const seen = new Set<Field>();
        const fields = got.fields = header.map((h) => {
          const name = headerName(h);
          const f = cols[name];
          if (f && !seen.has(f)) { seen.add(f); return f; }
          // A column it does not read: named back (bounded, printable), its cells never read.
          const shown = name.replace(/[\p{Cc}\p{Default_Ignorable_Code_Point}]/gu, '').slice(0, 40);
          if (shown && !ignored.includes(shown) && ignored.length < IMPORT_LIMITS.columns) ignored.push(shown);
          return null;
        });
        return fields.map((f) => f !== null);
      },
    });
  } catch (e) {
    if (e instanceof ImportFileError) throw e;
    throw new ImportFileError(e instanceof CsvError ? `csv: ${e.message}` : 'csv: unreadable');
  }
  const { format: fmt, fields } = got;
  if (!fmt || records.length < 2) throw new ImportFileError('csv: no rows below its header');
  const out: ParsedImport = { format: fmt, rows: [], skipped: [], skippedCount: 0, ignoredColumns: ignored };
  const hasStatus = fields.includes('status');
  for (let r = 1; r < records.length; r++) {
    const cells = records[r]!;
    const row = r + 1;
    const cell = (f: Field) => { const i = fields.indexOf(f); return i >= 0 ? cells[i] ?? '' : ''; };
    try {
      const title = cleanText(cell('title'), IMPORT_LIMITS.title, 'title');
      // StoryGraph lists every author in one cell ("A, B"): the first is the one matching compares.
      const authorCell = fmt === 'storygraph' ? cell('author').split(',')[0] ?? '' : cell('author');
      const author = cleanText(authorCell, IMPORT_LIMITS.author, 'author');
      const isbn13 = isbnCell(cell('isbn13')) ?? isbnCell(cell('isbn'));
      if (!title && !isbn13) throw new RowError('it has no title and no ISBN');
      const shelf = cell('status').normalize('NFKC').trim().toLowerCase();
      // Only what the export marks read is read; a plain CSV without a status is a list of books read.
      const status: ImportStatus = !hasStatus || (fmt === 'generic' && !shelf) ? 'read' : STATUS[shelf] ?? 'to_read';
      const finishedAt = status === 'read' ? finishedDay(cell('finished'), today) : null;
      out.rows.push({ row, title, author, isbn13, status, finishedAt, owned: fields.includes('owned') ? ownedCell(fmt, cell('owned')) : null });
    } catch (e) {
      if (!(e instanceof RowError)) throw e;
      note(out, row, e.message);
    }
  }
  return out;
}

/** Pasted lines: each an ISBN (with its check digit) or a title, all books read. Blank lines are left out. */
export function parsePasted(text: string): ParsedImport {
  if (text.length > IMPORT_LIMITS.pastedChars) throw new ImportFileError(`pasted: at most ${IMPORT_LIMITS.pastedChars} characters`);
  const out: ParsedImport = { format: 'pasted', rows: [], skipped: [], skippedCount: 0, ignoredColumns: [] };
  const lines = text.split(/\r\n|\r|\n/);
  let n = 0;
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    if (++n > IMPORT_LIMITS.pastedLines) throw new ImportFileError(`pasted: at most ${IMPORT_LIMITS.pastedLines} lines`);
    const row = i + 1;
    const isbn13 = /^[\d\s-]{10,17}[\dXx]?$/.test(line.trim()) ? bookIsbn(line.trim()) : null;
    try {
      if (isbn13) { out.rows.push({ row, title: null, author: null, isbn13, status: 'read', finishedAt: null, owned: null }); continue; }
      if (/^[\d\s-]+[Xx]?$/.test(line.trim())) throw new RowError('it looks like an ISBN, but its check digit does not hold');
      const title = cleanText(line, IMPORT_LIMITS.title, 'title', false);
      out.rows.push({ row, title, author: null, isbn13: null, status: 'read', finishedAt: null, owned: null });
    } catch (e) {
      if (!(e instanceof RowError)) throw e;
      note(out, row, e.message);
    }
  }
  if (!out.rows.length && !out.skippedCount) throw new ImportFileError('pasted: no ISBNs or titles');
  return out;
}
