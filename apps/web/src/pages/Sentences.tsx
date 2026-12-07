// Free sentences (ADR 0011, philobiblos#34 slice 7): in the first visit, what a person feels and wants to read about, in
// their own words; Philobiblos proposes themes and books from it (the AI, or plain matching without it), and nothing counts
// until it is tapped. Private to its writer; a kid's under 13 written by, and private to, the household's adults. For an
// older kid the server answers 403 and the card is not shown. The card says what reads a sentence (sentence-reader.ts).
import { useCallback, useEffect, useId, useState } from 'react';
import { ApiError, api, message, type Sentence, type SentenceProposal, type Settings } from '../api';
import { postSentence, sentenceReader } from '../sentence-reader';
import { Icon, Notice } from '../ui';

export function Sentences({ who, kid, name, onTaken }: { who: string; kid: boolean; name: string; onTaken: () => void }) {
  const id = useId();
  const base = `/people/${encodeURIComponent(who)}/sentences`;
  const [list, setList] = useState<Sentence[] | null>(null);
  const [shown, setShown] = useState(true);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => { api<Settings>('/settings').then(setSettings, () => setSettings(null)); }, []);

  const load = useCallback(() => api<{ sentences: Sentence[] }>(base).then((r) => setList(r.sentences), (e) => {
    if (e instanceof ApiError && e.status === 403) setShown(false); else setError(message(e));
  }), [base]);
  useEffect(() => { void load(); }, [load]);
  // While the AI reads one, look again now and then.
  const waiting = list?.some((s) => s.pending) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => { void load(); }, 1500);
    return () => clearTimeout(timer);
  }, [waiting, list, load]);

  const run = async (f: () => Promise<unknown>, done: string) => {
    setError(null);
    try { await f(); await load(); setSaid(done); } catch (e) { setError(message(e)); }
  };
  const write = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t) return;
    // The settings read again first: the line about who reads it is the server's state now (sentence-reader.ts).
    void run(async () => { const r = await postSentence(api, base, t, kid, settings); setSettings(r.settings); setText(''); }, 'Written. Proposals follow.');
  };
  const decide = (s: Sentence, p: SentenceProposal, state: 'taken' | 'dismissed') => run(async () => {
    await api(`${base}/${encodeURIComponent(s.id)}/proposals/${encodeURIComponent(p.id)}`, { method: 'PUT', body: { state } });
    if (state === 'taken') onTaken();
  }, state === 'taken' ? (p.kind === 'theme' ? `${p.name} is a theme now.` : `${p.name} is in the backlog.`) : `${p.name} dismissed.`);

  const { toClaude, claude, line: reader } = sentenceReader(settings, kid);
  const flip = () => run(async () => {
    const on = !toClaude;
    await api('/settings', { method: 'PATCH', body: { person: { sentencesToClaude: on } } });
    setSettings((x) => (x ? { ...x, person: { ...x.person, sentencesToClaude: on } } : x));
  }, toClaude ? 'Claude no longer reads your sentences.' : 'Claude reads your next sentences.');

  if (!shown) return null;
  return (
    <section className="card stack" aria-labelledby={`${id}-h`}>
      <div>
        <h2 className="card-title" id={`${id}-h`}>{kid ? `In your words, for ${name}` : 'In your own words'}</h2>
        <p className="footnote">{kid ? `What ${name} feels and might like to read about. Only the household’s adults see it.`
          : 'What you feel and want to read about. Only you see it.'} {reader} Philobiblos proposes themes and books from it; nothing counts until you tap it.</p>
      </div>
      {!kid && claude && (
        <div className="field">
          <label className="row-title" htmlFor={`${id}-c`}>
            <input type="checkbox" role="switch" className="switch" id={`${id}-c`} checked={toClaude} onChange={() => void flip()} /> Let Claude read my sentences
          </label>
        </div>
      )}
      <p className="sr-only" role="status">{said}</p>
      {error && <Notice kind="error">{error}</Notice>}
      <form className="stack" onSubmit={write} noValidate>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-t`}>Sentence</label>
          <textarea className="textarea" id={`${id}-t`} value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="btn-row"><button type="submit" className="btn" disabled={!text.trim()}>Propose themes and books</button></div>
      </form>
      {list && list.length > 0 && (
        <ul className="stack" aria-label="Sentences">
          {list.map((s) => (
            <li key={s.id} className="stack">
              <p>{s.text}</p>
              {s.pending ? <p className="footnote">Reading it…</p> : s.proposals.length === 0 ? <p className="footnote">Nothing to propose from this one.</p> : (
                <ul className="chips" aria-label="Proposals">
                  {s.proposals.map((p) => (
                    <li key={p.id}>
                      {p.state === 'proposed' ? (
                        <>
                          <button type="button" className="chip" title={p.why ?? undefined}
                            aria-label={p.kind === 'theme' ? `Take the theme ${p.name}` : `Add ${p.name} to the backlog`} onClick={() => void decide(s, p, 'taken')}>
                            {p.kind === 'theme' ? p.name : `${p.name}${p.author ? ` · ${p.author}` : ''}`}
                          </button>
                          <button type="button" className="btn btn-icon" aria-label={`Dismiss ${p.name}`} onClick={() => void decide(s, p, 'dismissed')}><Icon name="x" className="icon-sm" /></button>
                        </>
                      ) : (
                        <span className="chip">{p.name} · {p.state === 'taken' ? (p.kind === 'theme' ? 'taken' : 'in the backlog') : 'dismissed'}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <div className="btn-row">
                <button type="button" className="btn" onClick={() => void run(() => api(`${base}/${encodeURIComponent(s.id)}`, { method: 'DELETE' }), 'Sentence removed.')}>Remove the sentence</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
