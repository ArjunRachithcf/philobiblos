// Settings, "Book data and what leaves" (ADR 0011, spec §4, philobiblos#34 slice 6): Open Library, which finds books an
// import names and their subjects and covers, and exactly what it is sent. An admin turns it off; then imports match the
// household's own books only, and neither openlibrary.org nor its covers' host is reached at all. Everyone sees the list.
import { useEffect, useId, useState } from 'react';
import { api, message, type Settings as S } from '../api';
import { Notice } from '../ui';

type BookData = NonNullable<S['bookData']>;

export function BookData({ admin }: { admin: boolean }) {
  const id = useId();
  const [data, setData] = useState<BookData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');

  const load = () => api<S>('/settings').then((s) => setData(s.bookData ?? null), (e) => setError(message(e)));
  useEffect(() => { void load(); }, []);
  const flip = async () => {
    if (!data) return;
    setError(null);
    try {
      await api('/settings', { method: 'PATCH', body: { bookData: { openLibrary: !data.openLibrary } } });
      await load();
      setSaid(data.openLibrary ? 'Open Library is off: matching is local only.' : 'Open Library is on.');
    } catch (e) { setError(message(e)); }
  };

  return (
    <section className="group-block" aria-labelledby={`${id}-h`}>
      <div className="group-head"><h2 id={`${id}-h`}>Book data and what leaves</h2></div>
      <p className="sr-only" role="status">{said}</p>
      {!data ? (error ? <Notice kind="error">{error}</Notice> : <p className="sr-only" role="status">Loading</p>) : (
        <>
          <ul className="group" role="list">
            <li className="row">
              <span className="row-main">
                {admin ? <label className="row-title" htmlFor={id}>Look books up on Open Library</label> : <span className="row-title">Open Library: {data.openLibrary ? 'on' : 'off'}</span>}
                <span className="row-sub wrap" id={`${id}-d`}>
                  It finds the books an import names, their subjects (for the ideas you accept) and covers. Off: imports match the household’s own books only, and nothing is sent to it.
                </span>
              </span>
              {admin && <span className="row-trail"><input type="checkbox" role="switch" className="switch" id={id} checked={data.openLibrary} onChange={() => void flip()} aria-describedby={`${id}-d`} /></span>}
            </li>
          </ul>
          {!data.egress ? <p className="footnote">Nothing leaves this server: its operator turned outgoing requests off (PHILOBIBLOS_EGRESS=off).</p>
            : data.leaves?.length ? (
              <div className="stack">
                <p className="footnote">This leaves the server for book data:</p>
                <ul className="footnote" aria-label="What leaves for book data">{(data.leaves ?? []).map((l) => <li key={l}>{l}</li>)}</ul>
                <p className="footnote">The price lookups are under Bookshops, the AI’s under The AI.</p>
              </div>
            ) : <p className="footnote">Nothing leaves for book data.</p>}
          {error && <Notice kind="error">{error}</Notice>}
        </>
      )}
    </section>
  );
}
