// The first visit's import (ADR 0011, philobiblos#34 slice 6): a Goodreads or StoryGraph export, a CSV of title, author
// and ISBN, or pasted ISBNs and titles, for yourself or for a kid. Choosing a file only reads it in this browser (UTF-8
// or nothing: csvfile.ts); nothing is sent until "Import". Afterwards: what it did, while Open Library is still asked a
// line that says so, rows it could not tell waiting in the Inbox, and the ideas from the books' data, which count
// nowhere until accepted (each book's, or all). Everything shown is the server's data, as text.
import { useEffect, useId, useRef, useState } from 'react';
import { api, message, type BookImport } from '../api';
import { IMPORT_MAX, IMPORT_TOO_LONG, decodeCsv } from '../csvfile';
import { Choice, Notice } from '../ui';

const FORMAT: Record<BookImport['format'], string> = { goodreads: 'Goodreads export', storygraph: 'StoryGraph export', generic: 'CSV', pasted: 'Pasted lines' };
const HOW: [string, string][] = [['file', 'A file'], ['paste', 'Paste']];

export function ImportBooks({ who, kid, name, go }: { who: string; kid: boolean; name: string; go: (to: string) => void }) {
  const id = useId();
  const [how, setHow] = useState('file');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [pasted, setPasted] = useState('');
  const [owned, setOwned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<(BookImport & { ignoredColumns?: string[] }) | null>(null);
  const [said, setSaid] = useState('');
  const result = useRef<HTMLDivElement>(null);

  const readFile = async (f: File | undefined) => {
    setError(null); setFile(null);
    if (!f) return;
    const r = decodeCsv(new Uint8Array(await f.arrayBuffer()), IMPORT_MAX, IMPORT_TOO_LONG);
    if ('error' in r) return setError(r.error);
    setFile({ name: f.name, text: r.text });
  };
  const load = async (importId: string) => {
    const v = await api<BookImport>(`/imports/${encodeURIComponent(importId)}`);
    setDone((d) => ({ ...v, ignoredColumns: d?.ignoredColumns }));
    return v;
  };
  // While Open Library is asked: the import again every few seconds, until it is done.
  useEffect(() => {
    if (!done || done.state !== 'resolving') return;
    const timer = setTimeout(() => { load(done.id).catch((e) => setError(message(e))); }, 2000);
    return () => clearTimeout(timer);
  }, [done]);

  const send = async () => {
    setError(null);
    const body = how === 'file' ? (file ? { csv: file.text } : null) : (pasted.trim() ? { pasted } : null);
    if (!body) return setError(how === 'file' ? 'Choose a file first.' : 'Paste ISBNs or titles first, one a line.');
    setBusy(true);
    try {
      const r = await api<BookImport & { ignoredColumns: string[] }>(`/people/${encodeURIComponent(who)}/imports`, { method: 'POST', body: { ...body, owned } });
      setDone(r.state === 'done' ? { ...(await api<BookImport>(`/imports/${encodeURIComponent(r.id)}`)), ignoredColumns: r.ignoredColumns } : r);
      setSaid(`Imported: ${r.books} book${r.books === 1 ? '' : 's'}.`);
      setFile(null); setPasted('');
      requestAnimationFrame(() => result.current?.focus());
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };
  const accept = async (bookId?: string) => {
    if (!done) return;
    setError(null);
    try {
      const r = await api<{ confirmed: number }>(`/imports/${encodeURIComponent(done.id)}/accept`, { method: 'POST', body: bookId ? { bookId } : {} });
      await load(done.id);
      setSaid(`${r.confirmed} idea${r.confirmed === 1 ? '' : 's'} accepted.`);
    } catch (e) { setError(message(e)); }
  };

  return (
    <section className="card stack" aria-labelledby={`${id}-h`}>
      <div>
        <h2 className="card-title" id={`${id}-h`}>Import {kid ? `${name}’s` : 'your'} books</h2>
        <p className="footnote">
          A Goodreads or StoryGraph export, a CSV with title, author and ISBN columns, or ISBNs and titles pasted one a line. Books
          marked read are read; to-read and currently-reading keep their status. Only the columns Philobiblos needs are read.
        </p>
      </div>
      <p className="sr-only" role="status">{said}</p>
      <Choice label="Import from" value={how} options={HOW} onChange={(v) => { setHow(v); setError(null); }} />
      {how === 'file' ? (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-f`}>The export or CSV file</label>
          <input className="input" id={`${id}-f`} type="file" accept=".csv,text/csv,text/plain" onInput={(e) => void readFile(e.currentTarget.files?.[0])} aria-describedby={`${id}-fh`} />
          <span className="hint" id={`${id}-fh`}>{file ? `${file.name}: ready to import.` : 'Goodreads: My Books → Import and export → Export library. StoryGraph: Manage account → Export.'}</span>
        </div>
      ) : (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-p`}>ISBNs or titles, one a line</label>
          <textarea className="input textarea" id={`${id}-p`} spellCheck={false} value={pasted} maxLength={200_000} onChange={(e) => setPasted(e.target.value)} />
        </div>
      )}
      <label className="row"><input type="checkbox" checked={owned} onChange={(e) => setOwned(e.target.checked)} aria-describedby={`${id}-oh`} /> I own these</label>
      <span className="hint" id={`${id}-oh`}>Ticked, the household owns every book of it (but one the export says is not owned). Not ticked, they are only {kid ? 'their' : 'your'} reading.</span>
      <div className="btn-row"><button type="button" className="btn btn-primary" aria-disabled={busy || undefined} onClick={() => { if (!busy) void send(); }}>Import</button></div>
      {error && <Notice kind="error">{error}</Notice>}
      {done && (
        <div className="stack" tabIndex={-1} ref={result} aria-label="What the import did">
          <Notice kind="ok" title={`${FORMAT[done.format]}: ${done.books} book${done.books === 1 ? '' : 's'} in ${kid ? `${name}’s` : 'your'} library`}>
            {[
              done.added ? `${done.added} new to the household` : null,
              done.owned ? 'owned' : null,
              done.pending ? `${done.pending} still being looked up on Open Library` : null,
              done.skippedCount ? `${done.skippedCount} row${done.skippedCount === 1 ? '' : 's'} skipped` : null,
            ].filter(Boolean).join(' · ') || 'Nothing else to do.'}
          </Notice>
          {!done.lookups && <p className="footnote">Open Library is off on this server, so only books the household has were matched.</p>}
          {done.unmatched > 0 && (
            <p className="footnote">
              {done.unmatched} row{done.unmatched === 1 ? '' : 's'} named no book Philobiblos could tell. They wait in your{' '}
              <a href="/inbox" onClick={(e) => { e.preventDefault(); go('/inbox'); }}>Inbox</a>, to add as written or skip.
            </p>
          )}
          {done.skipped.length > 0 && (
            <ul className="footnote" aria-label="Skipped rows">{done.skipped.map((s) => <li key={s.row}>Row {s.row}: {s.reason}</li>)}</ul>
          )}
          {done.ignoredColumns && done.ignoredColumns.length > 0 && <p className="footnote">Not read, and not kept: {done.ignoredColumns.join(', ')}.</p>}
          {done.proposals > 0 && (
            <div className="stack">
              <div>
                <h3 className="card-title">Ideas from these books</h3>
                <p className="footnote">From the books’ subjects. Only you see them, and none counts in {kid ? 'a' : 'your'} brain or the picks until you accept it.</p>
              </div>
              <div className="btn-row"><button type="button" className="btn" onClick={() => void accept()}>Accept all {done.proposals}</button></div>
              <ul className="group" role="list" aria-label="Books with ideas">
                {(done.withProposals ?? []).map((b) => (
                  <li key={b.book.id} className="row">
                    <span className="row-main">
                      <span className="row-title wrap">{b.book.title}</span>
                      <span className="row-sub wrap">{b.ideas.map((i) => (i.new ? `${i.idea} (new)` : i.idea)).join(' · ')}</span>
                    </span>
                    <span className="row-trail"><button type="button" className="btn btn-sm" aria-label={`Accept the ideas of ${b.book.title}`} onClick={() => void accept(b.book.id)}>Accept</button></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
