// Philobiblos's web app: sign-in, the one-time links and join links, the household, this month, the inbox and phone share, the brain and its proposals,
// the library, the backlog and the budget. A screen never calls the network
// beyond Philobiblos's own API (ADR 0003).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, message, type AuthSession, type Me } from './api';
import { Enrol, takeToken } from './pages/Enrol';
import { Join } from './pages/Join';
import { Household } from './pages/Household';
import { Backlog } from './pages/Backlog';
import { Brain } from './pages/Brain';
import { Proposals } from './pages/Proposals';
import { ThisMonth } from './pages/ThisMonth';
import { Library } from './pages/Library';
import { Settings } from './pages/Settings';
// Imported before the route is read: it takes the mail provider's return out of the address bar (Settings, Mailbox).
import './pages/Mailbox';
import { Inbox } from './pages/Inbox';
import { Share } from './pages/Share';
import { SignIn } from './pages/SignIn';
import { Waiting } from './pages/Waiting';
import { FirstVisit } from './pages/FirstVisit';
import { Notice } from './ui';
import { MoneyContext } from './money';

const NAV = [['/month', 'This month'], ['/inbox', 'Inbox'], ['/brain', 'Brain'], ['/proposals', 'Proposals'], ['/backlog', 'Backlog'], ['/library', 'Library'], ['/settings', 'Settings']] as const;
const NAV_KID = NAV.filter(([to]) => to !== '/brain' && to !== '/proposals' && to !== '/month' && to !== '/inbox');
const path = () => location.pathname.replace(/\/+$/, '') || '/';

export function App() {
  const [route, setRoute] = useState(path);
  const [token] = useState(() => (route === '/setup' || route === '/enrol' || route === '/join' ? takeToken() : null));
  const [session, setSession] = useState<AuthSession | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The query (the first visit's `?for=` a kid) is kept apart from the route.
  const [search, setSearch] = useState(() => location.search);
  const go = useCallback((to: string) => { history.pushState(null, '', to); setRoute(path()); setSearch(location.search); }, []);
  useEffect(() => {
    const pop = () => { setRoute(path()); setSearch(location.search); };
    addEventListener('popstate', pop);
    return () => removeEventListener('popstate', pop);
  }, []);

  const loadMe = useCallback(async () => setMe(await api<Me>('/me')), []);
  useEffect(() => {
    api<AuthSession>('/auth/session').then(setSession, (e) => setError(message(e)));
  }, []);
  useEffect(() => {
    if (session?.signedIn && !session.waiting) loadMe().catch((e) => setError(message(e)));
  }, [session, loadMe]);
  // A first visit still open (ADR 0011) is shown once on the way in, at the household; skipping it closes it for good.
  const offered = useRef(false);
  useEffect(() => {
    if (!me?.firstVisitOpen || offered.current || (route !== '/' && route !== '/household')) return;
    offered.current = true;
    go('/welcome');
  }, [me, route, go]);

  const signedIn = (s: AuthSession) => { setSession(s); go('/household'); };
  const signOut = async () => {
    await api('/auth/sign-out', { method: 'POST' }).catch(() => undefined);
    setMe(null);
    setSession(await api<AuthSession>('/auth/session'));
    go('/');
  };

  if (error) return <main className="auth" id="main"><h1 className="large-title">Philobiblos</h1><Notice kind="error" title="Philobiblos did not answer.">{error}</Notice></main>;
  if (!session) return <main className="auth" id="main" aria-busy="true"><p className="sr-only">Loading</p></main>;
  if (route === '/setup' || route === '/enrol') return <Enrol kind={route === '/setup' ? 'setup' : 'enrol'} token={token} onSignedIn={signedIn} />;
  // A household join link (ADR 0011): nothing of the household, then the one waiting page.
  if (route === '/join') return <Join token={token} member={Boolean(session.signedIn && !session.waiting && session.mode === 'standalone')} onSignedIn={signedIn} />;
  if (!session.signedIn) return <SignIn session={session} onSignedIn={signedIn} />;
  if (session.waiting) return <Waiting session={session} onSignOut={signOut} />;

  return (
    <>
      <a className="sr-only skip" href="#main">Skip to the page</a>
      <header className="bar glass">
        <div className="page bar-inner">
          <a className="brand-name" href="/" onClick={(e) => { e.preventDefault(); go('/household'); }}>Philobiblos</a>
          <nav aria-label="Philobiblos">
            <a className="nav-link" href="/household" aria-current={route === '/household' || route === '/' ? 'page' : undefined}
              onClick={(e) => { e.preventDefault(); go('/household'); }}>Household</a>
            {(me?.person?.role === 'kid' ? NAV_KID : NAV).map(([to, label]) => (
              <a key={to} className="nav-link" href={to} aria-current={route === to ? 'page' : undefined}
                onClick={(e) => { e.preventDefault(); go(to); }}>{label}</a>
            ))}
          </nav>
          {session.mode === 'standalone' && <button type="button" className="btn btn-sm" onClick={signOut}>Sign out</button>}
        </div>
      </header>
      <main className="page" id="main">
        {/* The household's currency for every amount on the screens (money.ts); Settings changes it, then /me is read again. */}
        <MoneyContext.Provider value={{ currency: me?.money?.currency ?? null, digits: me?.money?.digits ?? 2, unknownPrice: me?.money?.unknownPrice ?? null, priceLimits: me?.money?.priceLimits ?? null }}>
        {!me ? <p className="sr-only" role="status">Loading</p>
          : route === '/month' ? <ThisMonth me={me} go={go} />
          : route === '/brain' ? <Brain me={me} go={go} />
          : route === '/proposals' ? <Proposals />
          : route === '/library' ? <Library me={me} />
          : route === '/backlog' ? <Backlog me={me} />
          : route === '/settings' ? <Settings me={me} reload={loadMe} go={go} />
          : route === '/welcome' ? <FirstVisit key={search} me={me} forId={new URLSearchParams(search).get('for')} go={go} reload={loadMe} />
          : route === '/inbox' ? <Inbox me={me} go={go} />
          : route === '/share' ? <Share go={go} />
          : <Household me={me} reload={loadMe} />}
        </MoneyContext.Provider>
      </main>
    </>
  );
}
