// A CSV a person imports (an order or invoice, orders/entries.ts; a list of books read, books/import-file.ts): RFC 4180
// read in one pass over the text, so its time is linear in its length whatever it holds, and bounded before anything is
// read (characters, rows, columns, a cell). Fields may be quoted ("…", a quote inside written twice) and hold the
// delimiter or a line break; the delimiter is the header line's own (a comma, a semicolon or a tab, the one it holds
// most of outside quotes). A byte order mark is left out, and lines that hold nothing (no text, or only empty cells) are
// skipped. Anything it cannot read whole (an unclosed quote, text after a closing quote) is refused, never guessed at.
//
// `read` (an import's): which columns, by the header, are read at all. The others' cells are walked through and
// checked for their quoting like any, but never kept (they come back empty) and never held to the cell limit, only to
// the file's: a long review in an export's column Philobiblos does not read neither stops the import nor stays in memory.
export const CSV_LIMITS = { chars: 64 * 1024, rows: 101, columns: 20, cell: 1000 } as const;
/** Characters in all, records (the header counted), columns a record, characters a cell. */
export interface CsvLimits { chars: number; rows: number; columns: number; cell: number }
export interface CsvOptions {
  limits?: CsvLimits;
  /** Given the header record: for each column, whether its cells are read (a column past them is not). */
  read?: (header: string[]) => boolean[];
}

export class CsvError extends Error {}

const DELIMITERS = [',', ';', '\t'] as const;

/** The header line's delimiter: the one it holds most of outside quotes (a comma when it holds none). */
function delimiterOf(text: string): string {
  const n = new Map<string, number>(DELIMITERS.map((d) => [d, 0]));
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) break;
    else if (!quoted && n.has(c)) n.set(c, n.get(c)! + 1);
  }
  let best = ',';
  for (const d of DELIMITERS) if (n.get(d)! > n.get(best)!) best = d;
  return best;
}

/** The records of `text`, the header first; refused (CsvError) past a limit or for anything not read whole. */
export function parseCsv(input: string, o: CsvOptions = {}): string[][] {
  const lim = o.limits ?? CSV_LIMITS;
  if (input.length > lim.chars) throw new CsvError(`at most ${lim.chars} characters`);
  const text = input.startsWith('\ufeff') ? input.slice(1) : input;
  const delim = delimiterOf(text);
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let started = false; // the cell holds something, kept or not
  let quoted = false; // inside a quoted field
  let closed = false; // after a quoted field's closing quote
  let line = 1;
  let reads: boolean[] | null = null; // after the header: the columns read
  let keep = true; // the current cell's column is read
  const tooLong = () => new CsvError(`line ${line}: a cell of more than ${lim.cell} characters`);
  const push = () => {
    row.push(cell); // a kept cell is held to the limit as it grows (add)
    if (row.length > lim.columns) throw new CsvError(`line ${line}: more than ${lim.columns} columns`);
    cell = ''; closed = false; started = false;
    keep = !reads || reads[row.length] === true;
  };
  const end = () => {
    push();
    // A line of empty cells (`;;;`, as spreadsheets end their exports) holds nothing either.
    if (row.some((c) => c !== '')) {
      out.push(row);
      if (out.length > lim.rows) throw new CsvError(`more than ${lim.rows - 1} rows`);
      if (out.length === 1 && o.read) reads = o.read(row);
    }
    row = [];
    keep = !reads || reads[0] === true;
  };
  const add = (c: string) => {
    started = true;
    if (!keep) return;
    cell += c;
    if (cell.length > lim.cell) throw tooLong();
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { add('"'); i++; } else { quoted = false; closed = true; }
      } else {
        if (c === '\n') line++;
        add(c);
      }
      continue;
    }
    if (c === delim) { push(); continue; }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      end(); line++;
      continue;
    }
    if (closed) throw new CsvError(`line ${line}: text after a closing quote`);
    if (c === '"') {
      if (started) throw new CsvError(`line ${line}: a quote inside a cell that does not start with one`);
      quoted = true;
      started = true;
      continue;
    }
    add(c);
  }
  if (quoted) throw new CsvError(`line ${line}: a quote that is never closed`);
  if (started || row.length || closed) end();
  return out;
}
