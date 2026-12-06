// The first visit (ADR 0011, philobiblos#34 slices 5 and 6): themes first (the starter list, or typed), then books
// already read: imported (ImportBooks.tsx: an export, a CSV or pasted lines) or one by one, by title. Skippable at every
// step, and reopened from Settings. Adults run it for a
// kid too (`forId`): the kids' themes of their age band. A person's themes are theirs alone (a kid's, the household's
// adults'): the server never shows them to anyone else.
import { useCallback, useEffect, useId, useState } from 'react';
import { Sentences } from './Sentences';
import { api, message, type BookRef, type FirstVisit as FV, type Me } from '../api';
import { Icon, Notice, PageHead } from '../ui';
import { ImportBooks } from './ImportBooks';

export function FirstVisit({ me, forId, go, reload }: { me: Me; forId: string | null; go: (to: string) => void; reload: () => Promise<void> }) {
  const id = useId();
  const who = forId ?? me.person!.id;
  const own = who === me.person!.id;
  const [fv, setFv] = useState<FV | null>(null);
  const [step, setStep] = useState<'themes' | 'books'>('themes');
  const [typed, setTyped] = useState('');
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [added, setAdded] = useState<BookRef[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');

  const load = useCallback(() => api<FV>(`/people/${encodeURIComponent(who)}/first-visit`).then(setFv, (e) => setError(message(e))), [who]);
  useEffect(() => { void load(); }, [load]);

  const name = fv?.person.name ?? '';
  const back = own ? '/household' : '/settings';
  const close = async () => {
    setError(null);
    try {
      await api(`/people/${encodeURIComponent(who)}/first-visit`, { method: 'PUT', body: { open: false } });
      if (own) await reload();
      go(back);
    } catch (e) { setError(message(e)); }
  };
  const run = async (f: () => Promise<unknown>, done: string) => {
    setError(null);
    try { await f(); await load(); setSaid(done); } catch (e) { setError(message(e)); }
  };
  const toggle = (key: string, label: string) => {
    const had = fv?.themes.find((t) => t.starter === key);
    return run(() => (had ? api(`/people/${encodeURIComponent(who)}/themes/${encodeURIComponent(had.id)}`, { method: 'DELETE' })
      : api(`/people/${encodeURIComponent(who)}/themes`, { method: 'POST', body: { starter: key } })), had ? `${label} removed.` : `${label} picked.`);
  };
  const addTyped = (e: React.FormEvent) => {
    e.preventDefault();
    const n = typed.trim();
    if (!n) return;
    void run(async () => { await api(`/people/${encodeURIComponent(who)}/themes`, { method: 'POST', body: { name: n } }); setTyped(''); }, `${n} added.`);
  };
  const addBook = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ book: BookRef }>(`/people/${encodeURIComponent(who)}/read-books`, { method: 'POST', body: { title: title.trim(), author: author.trim() || null } });
      setAdded((a) => [...a.filter((b) => b.id !== r.book.id), r.book]);
      setSaid(`${r.book.title} is marked read.`);
      setTitle(''); setAuthor('');
    } catch (err) { setError(message(err)); }
  };

  const typedThemes = fv?.themes.filter((t) => !t.starter || !fv.starter.some((s) => s.key === t.starter)) ?? [];
  const kid = fv?.audience === 'kids';
  return (
    <>
      <PageHead title={own ? `Welcome, ${me.person!.name}` : `Themes and books for ${name}`}
        sub={own ? 'Two short steps: themes you would like to read about, then books you have read (an export from Goodreads or StoryGraph does it at once). Only you see your themes. Skip it if you like; Settings brings it back.'
          : `${name} never signs in: the household’s adults pick their themes and the books they have read, and every adult sees them.`}
        actions={<button type="button" className="btn" onClick={close}>{own ? 'Skip for now' : 'Close'}</button>} />
      <p className="sr-only" role="status">{said}</p>
      {error && <Notice kind="error">{error}</Notice>}
      {!fv ? <p className="sr-only" role="status">Loading</p> : step === 'themes' ? (
        <div className="stack">
          <section className="card stack" aria-labelledby={`${id}-s`}>
            <div>
              <h2 className="card-title" id={`${id}-s`}>{kid ? `Themes for ${name}` : 'Themes'}</h2>
              <p className="footnote">{kid ? (fv.person.ageBand ? `The themes for ${fv.person.ageBand} years. ` : '') + 'Pick the ones that matter now; they change as they grow.' : 'Pick any that draw you. They count at once, as ideas with no books yet.'}</p>
            </div>
            <div className="chips" role="group" aria-label={kid ? `Themes for ${name}` : 'Starter themes'}>
              {fv.starter.map((s) => (
                <button key={s.key} type="button" className="chip" aria-pressed={s.picked} onClick={() => void toggle(s.key, s.name)}>
                  <Icon name="check" className="chip-check" />{s.name}
                </button>
              ))}
            </div>
          </section>
          <section className="card stack" aria-labelledby={`${id}-t`}>
            <h2 className="card-title" id={`${id}-t`}>{kid ? 'A theme of your own for them' : 'A theme of your own'}</h2>
            <form className="stack" onSubmit={addTyped} noValidate>
              <div className="field">
                <label className="field-label" htmlFor={`${id}-n`}>Theme</label>
                <input className="input" id={`${id}-n`} value={typed} maxLength={60} onChange={(e) => setTyped(e.target.value)} />
              </div>
              <div className="btn-row"><button type="submit" className="btn" disabled={!typed.trim()}>Add the theme</button></div>
            </form>
            {typedThemes.length > 0 && (
              <ul className="chips" aria-label="Typed themes">
                {typedThemes.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="chip" aria-label={`Remove ${t.name}`}
                      onClick={() => void run(() => api(`/people/${encodeURIComponent(who)}/themes/${encodeURIComponent(t.id)}`, { method: 'DELETE' }), `${t.name} removed.`)}>
                      {t.name}<Icon name="x" className="icon-sm" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <Sentences who={who} kid={kid} name={name} onTaken={() => void load()} />
          <div className="btn-row"><button type="button" className="btn btn-primary" onClick={() => setStep('books')}>Next: books {kid ? 'they have' : 'you have'} read</button></div>
        </div>
      ) : (
        <div className="stack">
          <ImportBooks who={who} kid={kid} name={name} go={go} />
          <section className="card stack" aria-labelledby={`${id}-b`}>
            <div>
              <h2 className="card-title" id={`${id}-b`}>Or one at a time</h2>
              <p className="footnote">Books {kid ? `${name} has` : 'you have'} read, by title; the author helps tell two books apart. They go into the library as read.</p>
            </div>
            <form className="stack" onSubmit={addBook} noValidate>
              <div className="fields fields-2">
                <div className="field"><label className="field-label" htmlFor={`${id}-bt`}>Title</label><input className="input" id={`${id}-bt`} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} required /></div>
                <div className="field"><label className="field-label" htmlFor={`${id}-ba`}>Author</label><input className="input" id={`${id}-ba`} value={author} maxLength={200} onChange={(e) => setAuthor(e.target.value)} /></div>
              </div>
              <div className="btn-row"><button type="submit" className="btn" disabled={!title.trim()}>Mark it read</button></div>
            </form>
            {added.length > 0 && (
              <ul className="stack" aria-label="Marked read">
                {added.map((b) => <li key={b.id}>{b.title}{b.authors?.length ? ` · ${b.authors.join(', ')}` : ''}</li>)}
              </ul>
            )}
          </section>
          <div className="btn-row">
            <button type="button" className="btn" onClick={() => setStep('themes')}>Back to themes</button>
            <button type="button" className="btn btn-primary" onClick={close}>Done</button>
          </div>
        </div>
      )}
    </>
  );
}
