// Starter themes and the first visit (ADR 0011, philobiblos#34 slice 5): the starter lists load per language with
// English as the fallback; skipping leaves an empty, working app; a person's themes are theirs (another adult gets 404,
// never sees a name in their vocabulary or anywhere else, and cannot merge or rename one); a kid's run is an adult's.
// Every name, book and id is invented.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp, type BuiltApp } from '../src/app';
import { loadConfig } from '../src/config';
import type { Db } from '../src/db/open';
import { openDb } from '../src/db/open';
import * as t from '../src/db/schema';
import { ageBand } from '../src/household/people';
import { KIDS_THEMES } from '../src/library/library';
import { importSeed } from '../src/seed/import';
import { KIDS_BANDS, STARTERS, THEMES_MAX, checkStarter, starterName, themeLanguage, type StarterFile } from '../src/knowledge/themes';
import { ORIGIN, TEST_SEALING_KEY, fakeWebAuthn, household, nowherePush, ops, request, sessionCookie } from './helpers';

const themesDir = fileURLToPath(new URL('../../../locales/themes/', import.meta.url));
const standalone = (locale?: string) => loadConfig({ PHILOBIBLOS_MODE: 'standalone', PHILOBIBLOS_DATA_DIR: '/nonexistent', PHILOBIBLOS_SEALING_KEY: TEST_SEALING_KEY, ...(locale ? { PHILOBIBLOS_LOCALE: locale } : {}) });
const homerslab = () => loadConfig({ PHILOBIBLOS_MODE: 'homerslab', PHILOBIBLOS_EDGE_IDENTITY: 'homerslab-v1', PHILOBIBLOS_TRUSTED_PROXY: '127.0.0.1', PHILOBIBLOS_ORIGIN: ORIGIN, PHILOBIBLOS_DATA_DIR: '/nonexistent', PHILOBIBLOS_SEALING_KEY: TEST_SEALING_KEY });

let open: BuiltApp[] = [];
async function app(cfg = standalone(), db: Db = household()) {
  const b = await buildApp(cfg, db, { webauthn: fakeWebAuthn(), push: nowherePush });
  await b.app.ready();
  open.push(b);
  const as = (personId: string) => ({ cookie: sessionCookie(db, personId), origin: ORIGIN });
  const call = (who: Record<string, string>, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    b.app.inject({ method, url: `/api${url}`, headers: who, ...(payload ? { payload } : {}) });
  return { ...b, db, as, call };
}
afterEach(async () => { for (const b of open) await b.app.close(); open = []; });

/** A typed theme name nothing else in the household holds, so finding it anywhere is a leak. */
const SECRET = 'Lighthouse keepers of Quillmere';

type Call = Awaited<ReturnType<typeof app>>['call'];
/** Every GET of the spec as `who` makes it, with `owner`'s id where a person is asked for: none holds the name or id. */
async function scanGets(call: Call, who: Record<string, string>, owner: string, themeId: string) {
  for (const o of ops.filter((x) => x.method === 'GET')) {
    const url = request(o).url.replace(/\/people\/p_alex\//, `/people/${owner}/`).replace(/^\/api/, '');
    const r = await call(who, 'GET', url);
    expect(r.body, url).not.toContain(SECRET);
    expect(r.body, url).not.toContain(themeId);
  }
}
const hl = (person: string, name: string, role: string) => ({ 'x-homerslab-person': person, 'x-homerslab-name': name, 'x-homerslab-role': role, origin: ORIGIN });

describe('the starter lists: translatable files, English as the fallback', () => {
  it('every file in locales/themes/ is one Philobiblos loads, and English names every key', () => {
    const files = readdirSync(themesDir).filter((f) => f !== 'bands.json');
    expect(files.sort()).toEqual(Object.keys(STARTERS).map((l) => `${l}.json`).sort());
    for (const f of files) {
      const raw = JSON.parse(readFileSync(themesDir + f, 'utf8')) as StarterFile;
      expect(STARTERS[raw.language], f).toEqual(raw);
    }
  });

  it('about 30 adult themes, and the kids\' are spec §7\'s 14, in its order', () => {
    const adult = Object.keys(STARTERS.en!.adult).length;
    expect(adult).toBeGreaterThanOrEqual(25);
    expect(adult).toBeLessThanOrEqual(35);
    expect(Object.values(STARTERS.en!.kids)).toEqual([...KIDS_THEMES]);
  });

  it('each age band offers kids\' themes, the youngest a few of them, the older every one', () => {
    expect(KIDS_BANDS['0-2'].length).toBeLessThan(KIDS_THEMES.length);
    for (const b of ['3-5', '6-8', '9-12'] as const) expect(KIDS_BANDS[b]).toHaveLength(KIDS_THEMES.length);
  });

  it('the household\'s language chooses; one with no file is English\'s; a name a file leaves out is English\'s', () => {
    expect(themeLanguage('de-CH')).toBe('de');
    expect(themeLanguage('fr-FR')).toBe('en');
    expect(themeLanguage(null)).toBe('en');
    expect(starterName('adult', 'history', 'de')).toBe('Geschichte');
    expect(starterName('adult', 'history', 'fr')).toBe('History');
    const partial = { en: STARTERS.en!, de: checkStarter({ language: 'de', adult: { history: 'Geschichte' }, kids: {} }, STARTERS.en!) };
    expect(starterName('adult', 'history', 'de', partial)).toBe('Geschichte');
    expect(starterName('adult', 'philosophy', 'de', partial)).toBe('Philosophy');
    expect(starterName('kids', 'friendship', 'de', partial)).toBe('Friendship');
  });

  it('a file is refused for a key English lacks, a name that is not one plain line, or a language that is not a code', () => {
    const en = STARTERS.en!;
    expect(() => checkStarter({ language: 'de', adult: { 'not-a-theme': 'X' }, kids: {} }, en)).toThrow(/not a key English has/);
    for (const bad of ['Two\nlines', 'Right‮left', 'Zero​width', ' Padded ', '', 'x'.repeat(61)]) {
      expect(() => checkStarter({ language: 'de', adult: { history: bad }, kids: {} }, en), JSON.stringify(bad)).toThrow(/one line/);
    }
    expect(() => checkStarter({ language: 'Deutsch', adult: {}, kids: {} }, en)).toThrow(/ISO 639/);
    expect(() => checkStarter({ language: 'en', adult: {}, kids: {} }, null)).toThrow(/English names every theme/);
    expect(() => checkStarter({ language: 'de', adult: { __proto__: 'X' } as unknown as Record<string, string>, kids: {} }, en)).not.toThrow();
  });

  it('a German household sees the German names, in the first visit and the brain', async () => {
    const { as, call } = await app(standalone('de-CH'));
    const fv = (await call(as('p_sam'), 'GET', '/people/p_sam/first-visit')).json();
    expect(fv.language).toBe('de');
    expect(fv.starter.find((s: { key: string }) => s.key === 'history')).toEqual({ key: 'history', name: 'Geschichte', picked: false });
    expect((await call(as('p_sam'), 'POST', '/people/p_sam/themes', { starter: 'history' })).json()).toMatchObject({ name: 'Geschichte', starter: 'history' });
    // typed in English, it is the same starter theme
    expect((await call(as('p_sam'), 'POST', '/people/p_sam/themes', { name: 'history' })).statusCode).toBe(200);
    expect((await call(as('p_sam'), 'GET', '/people/p_sam/brain')).json().ideas.map((i: { name: string }) => i.name)).toContain('Geschichte');
  });
});

describe('the first visit: open for a new person, skippable, reopened', () => {
  it('a person from before this slice, and an imported household, have had theirs', () => {
    const db = openDb(':memory:');
    importSeed(db, fileURLToPath(new URL('../../../seed-sample/', import.meta.url)));
    const people = db.select().from(t.person).all();
    expect(people.length).toBeGreaterThan(1);
    for (const p of people) expect(p.firstVisitAt, p.name).not.toBeNull();
  });

  it('skipping leaves the person with an empty, working app', async () => {
    const db = openDb(':memory:');
    db.insert(t.person).values({ id: 'p_new', name: 'Noor', role: 'admin', handle: 'noor' }).run();
    const { as, call } = await app(standalone(), db);
    const me = as('p_new');
    expect((await call(me, 'GET', '/me')).json().firstVisitOpen).toBe(true);
    expect((await call(me, 'PUT', '/people/p_new/first-visit', { open: false })).json()).toEqual({ open: false });
    expect((await call(me, 'GET', '/me')).json().firstVisitOpen).toBe(false);
    // Nothing picked, nothing read: every screen's GET answers, empty.
    for (const url of ['/me', '/month', '/backlog', '/people/p_new/library', '/people/p_new/brain', '/ideas', '/ideas/merges', '/proposals', '/inbox', '/settings', '/people/p_new/first-visit']) {
      const r = await call(me, 'GET', url);
      expect(r.statusCode, `${url}: ${r.body}`).toBe(200);
    }
    expect((await call(me, 'GET', '/people/p_new/brain')).json()).toEqual({ ideas: [], edges: [] });
    expect((await call(me, 'GET', '/people/p_new/first-visit')).json()).toMatchObject({ open: false, themes: [] });
    expect(db.select().from(t.theme).all()).toEqual([]);
    // reopened from Settings, and closed again
    expect((await call(me, 'PUT', '/people/p_new/first-visit', { open: true })).json()).toEqual({ open: true });
    expect((await call(me, 'GET', '/me')).json().firstVisitOpen).toBe(true);
    for (const bad of [{}, { open: 'no' }, { open: false, extra: 1 }]) expect((await call(me, 'PUT', '/people/p_new/first-visit', bad)).statusCode).toBe(400);
  });
});

describe('a person\'s themes are theirs', () => {
  /** Sam picks a starter theme and types one; the ids. */
  async function samsThemes() {
    const a = await app();
    const sam = a.as('p_sam');
    const picked = (await a.call(sam, 'POST', '/people/p_sam/themes', { starter: 'philosophy' })).json();
    const typedRes = await a.call(sam, 'POST', '/people/p_sam/themes', { name: SECRET });
    expect(typedRes.statusCode).toBe(201);
    return { ...a, sam, alex: a.as('p_alex'), picked: picked.id as string, typed: typedRes.json().id as string };
  }

  it('they count at once, as a gap in the owner\'s own brain, confirmed by whoever picked them', async () => {
    const { call, sam, typed, db } = await samsThemes();
    const brain = (await call(sam, 'GET', '/people/p_sam/brain')).json();
    expect(brain.ideas).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: typed, name: SECRET, theme: true, isNew: true, readCount: 0, layers: expect.objectContaining({ core: { books: [], next: null } }) }),
      expect.objectContaining({ name: 'Philosophy', theme: true }),
    ]));
    expect(db.select().from(t.theme).where(eq(t.theme.id, typed)).get()).toMatchObject({ personId: 'p_sam', pickedBy: 'p_sam', starter: null, name: SECRET });
    // never a row of the shared vocabulary
    expect(db.select().from(t.idea).all().map((i) => i.name)).not.toContain(SECRET);
  });

  it('another adult gets 404 for them, the same answer as for no one', async () => {
    const { call, alex, typed, picked } = await samsThemes();
    const none = await call(alex, 'GET', '/people/p_nobody/first-visit');
    expect(none.statusCode).toBe(404);
    for (const [method, url, body] of [
      ['GET', '/people/p_sam/first-visit'], ['PUT', '/people/p_sam/first-visit', { open: false }],
      ['POST', '/people/p_sam/themes', { name: 'Anything' }], ['POST', '/people/p_sam/themes', { starter: 'history' }],
      ['POST', '/people/p_sam/read-books', { title: 'A Lantern for the Harbour' }],
    ] as const) {
      const r = await call(alex, method, url, body);
      expect(r.statusCode, `${method} ${url}`).toBe(404);
      expect(r.json(), `${method} ${url}`).toEqual(none.json());
    }
    const unknown = await call(alex, 'DELETE', '/people/p_sam/themes/th_nothing');
    expect(unknown.statusCode).toBe(404);
    for (const id of [typed, picked]) expect((await call(alex, 'DELETE', `/people/p_sam/themes/${id}`)).json()).toEqual(unknown.json());
    // nor through Alex's own path
    expect((await call(alex, 'DELETE', `/people/p_alex/themes/${typed}`)).json()).toEqual(unknown.json());
    expect((await call(alex, 'GET', '/people/p_sam/brain')).statusCode).toBe(200);
  });

  it('another adult\'s vocabulary listing, and everything else they read, never shows a private theme\'s name', async () => {
    const { call, alex, sam, typed } = await samsThemes();
    const vocab = (await call(alex, 'GET', '/ideas')).json();
    expect(vocab).toEqual({ ideas: [{ id: 'i_markets', name: 'Markets and value' }], themes: [] });
    expect((await call(sam, 'GET', '/ideas')).json().themes).toEqual([{ id: expect.any(String), name: 'Philosophy' }, { id: typed, name: SECRET }]);
    // every GET Alex can make, with Sam's id where a person is asked for
    await scanGets(call, alex, 'p_sam', typed);
  });

  it('under HomersLab too: every GET another adult makes leaves a private theme out', async () => {
    const { call } = await app(homerslab());
    const sam = hl('hl-sam', 'Sam', 'adult');
    const typed = (await call(sam, 'POST', '/people/p_sam/themes', { name: SECRET })).json().id;
    expect((await call(sam, 'GET', '/ideas')).json().themes).toEqual([{ id: typed, name: SECRET }]);
    await scanGets(call, hl('hl-alex', 'Alex', 'admin'), 'p_sam', typed);
  });

  it('no AI run sees a theme: a brain read for a run leaves them out, and only the theme modules read the table', async () => {
    const { typed, db } = await samsThemes();
    const { getBrain } = await import('../src/knowledge/knowledge');
    expect(JSON.stringify(getBrain(db, 'p_sam', undefined, { language: 'en' }))).toContain(SECRET);
    expect(JSON.stringify(getBrain(db, 'p_sam', { as: 'p_sam' }, { language: 'en' }))).not.toContain(SECRET);
    expect(JSON.stringify(getBrain(db, 'p_sam', { as: 'p_sam' }))).not.toContain(typed);
    // the AI's jobs read brains through getBrain with a reader; no other module may read the theme table
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const readers = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && /\bt\.theme\b/.test(readFileSync(src + f, 'utf8')));
    expect(readers.filter((f) => f !== 'db/schema.ts').sort()).toEqual(['household/people.ts', 'knowledge/themes.ts']);
  });

  it('merge or rename of it answers 404 for anyone but its owner, word for word as an unknown id', async () => {
    const { call, alex, sam, typed, picked, db } = await samsThemes();
    const unknown = await call(alex, 'PATCH', '/ideas/i_nothing', { name: 'Renamed' });
    expect(unknown.statusCode).toBe(404);
    for (const body of [{ name: 'Renamed' }, { mergeInto: 'i_markets' }, { mergeInto: picked }]) {
      const r = await call(alex, 'PATCH', `/ideas/${typed}`, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(404);
      expect(r.json()).toEqual(unknown.json());
    }
    // a shared idea never merges into someone's theme (theirs neither): the same 404 as an unknown target
    const noTarget = await call(alex, 'PATCH', '/ideas/i_markets', { mergeInto: 'i_nothing' });
    expect(noTarget.statusCode).toBe(404);
    for (const who of [alex, sam]) expect((await call(who, 'PATCH', '/ideas/i_markets', { mergeInto: typed })).json()).toEqual(noTarget.json());
    expect(db.select().from(t.ideaMerge).all().map((m) => m.ideaId)).toEqual(['i_old']);
    expect(db.select().from(t.theme).where(eq(t.theme.id, typed)).get()?.name).toBe(SECRET);

    // its owner renames it, and merges it into another of theirs
    expect((await call(sam, 'PATCH', `/ideas/${typed}`, { name: `${SECRET} and their lamps` })).json()).toEqual({ id: typed, name: `${SECRET} and their lamps` });
    expect((await call(sam, 'PATCH', `/ideas/${typed}`, { name: 'Philosophy' })).statusCode).toBe(409);
    expect((await call(sam, 'PATCH', `/ideas/${typed}`, { mergeInto: picked })).json()).toEqual({ id: picked, name: 'Philosophy' });
    expect(db.select().from(t.theme).where(eq(t.theme.personId, 'p_sam')).all().map((r) => r.id)).toEqual([picked]);

    // a theme merges only into another of the same person's: not an adult's own into a kid's they act for, nor back
    const mine = (await call(alex, 'POST', '/people/p_alex/themes', { name: 'Harbour cranes' })).json().id;
    const kids = (await call(alex, 'POST', '/people/p_kid1/themes', { starter: 'courage' })).json().id;
    const noInto = await call(alex, 'PATCH', `/ideas/${mine}`, { mergeInto: 'i_nothing' });
    expect(noInto.statusCode).toBe(404);
    expect((await call(alex, 'PATCH', `/ideas/${mine}`, { mergeInto: kids })).json()).toEqual(noInto.json());
    expect((await call(alex, 'PATCH', `/ideas/${kids}`, { mergeInto: mine })).json()).toEqual(noInto.json());
    expect(db.select().from(t.theme).all().map((r) => r.id)).toEqual(expect.arrayContaining([mine, kids]));
    // and never into itself: refused, nothing deleted
    expect((await call(alex, 'PATCH', `/ideas/${mine}`, { mergeInto: mine })).statusCode).toBe(400);
    expect(db.select().from(t.theme).where(eq(t.theme.id, mine)).get()).toBeDefined();
    // nor is a kid's theme removed through the adult's own path
    expect((await call(alex, 'DELETE', `/people/p_alex/themes/${kids}`)).statusCode).toBe(404);
    expect(db.select().from(t.theme).where(eq(t.theme.id, kids)).get()).toBeDefined();
  });

  it('a rename takes plain names only, as a pick does', async () => {
    const { call, sam, typed, db } = await samsThemes();
    for (const bad of ['Right\u202eleft', 'Zero\u200bwidth', 'Two\nlines', 'x'.repeat(61), ` ${'x'.repeat(60)} `, ' ', 42]) {
      expect((await call(sam, 'PATCH', `/ideas/${typed}`, { name: bad })).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(db.select().from(t.theme).where(eq(t.theme.id, typed)).get()?.name).toBe(SECRET);
  });

  it('picking: once each, a typed starter name is that starter, plain names only, at most 60 a person', async () => {
    const { call, sam, picked, db } = await samsThemes();
    expect((await call(sam, 'POST', '/people/p_sam/themes', { starter: 'philosophy' })).json()).toMatchObject({ id: picked });
    expect((await call(sam, 'POST', '/people/p_sam/themes', { name: '  PHILOSOPHY ' })).json()).toMatchObject({ id: picked, starter: 'philosophy' });
    expect((await call(sam, 'POST', '/people/p_sam/themes', { name: SECRET.toUpperCase() })).statusCode).toBe(200);
    for (const bad of [{ name: 'Right\u202eleft' }, { name: 'Zero\u200bwidth' }, { name: 'Two\nlines' }, { name: 'x'.repeat(61) }, { name: ` ${'x'.repeat(60)} ` }, { name: ' ' }, { starter: 'feelings' }, { starter: '__proto__' }, { starter: 'history', name: 'History' }, {}, { colour: 'red' }]) {
      expect((await call(sam, 'POST', '/people/p_sam/themes', bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    for (let i = db.select().from(t.theme).where(eq(t.theme.personId, 'p_sam')).all().length; i < THEMES_MAX; i++) {
      expect((await call(sam, 'POST', '/people/p_sam/themes', { name: `Theme ${i}` })).statusCode).toBe(201);
    }
    expect((await call(sam, 'POST', '/people/p_sam/themes', { name: 'One too many' })).statusCode).toBe(409);
    expect((await call(sam, 'DELETE', `/people/p_sam/themes/${picked}`)).statusCode).toBe(204);
    expect((await call(sam, 'POST', '/people/p_sam/themes', { name: 'One too many' })).statusCode).toBe(201);
  });

  it('a theme changes no score until scoring vectors weigh it', async () => {
    const a = await app();
    const alex = a.as('p_alex');
    const scores = async () => (await a.call(alex, 'GET', '/backlog?q=is:open')).json().items.map((c: { id: string; score: number | null; scoreParts: unknown }) => [c.id, c.score, c.scoreParts]);
    const before = await scores();
    expect(before.length).toBeGreaterThan(0);
    for (const k of Object.keys(STARTERS.en!.adult).slice(0, 5)) await a.call(alex, 'POST', '/people/p_alex/themes', { starter: k });
    await a.call(alex, 'POST', '/people/p_alex/themes', { name: 'Markets and value' });
    expect(await scores()).toEqual(before);
  });

  it('a person who becomes a kid keeps their own themes, hidden from the adults, and has them back as an adult again', async () => {
    const { call, as, alex, typed, picked, db } = await samsThemes();
    expect((await call(alex, 'PATCH', '/people/p_sam', { role: 'kid', birthYear: 2019 })).statusCode).toBe(200);
    expect(db.select().from(t.theme).where(eq(t.theme.personId, 'p_sam')).all().map((r) => [r.id, r.hidden])).toEqual([[picked, 1], [typed, 1]]);
    // while a kid, no adult meets them: not listed, not by id, not as "theirs already", not in the count
    const fv = await call(alex, 'GET', '/people/p_sam/first-visit');
    expect(fv.json()).toMatchObject({ audience: 'kids', themes: [] });
    expect(fv.body).not.toContain(SECRET);
    for (const [m, url, body] of [['PATCH', `/ideas/${typed}`, { name: 'Peeked' }], ['PATCH', `/ideas/${typed}`, { mergeInto: picked }], ['DELETE', `/people/p_sam/themes/${typed}`]] as const) {
      expect((await call(alex, m, url, body)).statusCode, `${m} ${url}`).toBe(404);
    }
    await scanGets(call, alex, 'p_sam', typed);
    expect((await call(alex, 'POST', '/people/p_sam/themes', { starter: 'philosophy' })).statusCode).toBe(400); // an adults' theme
    const again = await call(alex, 'POST', '/people/p_sam/themes', { name: SECRET });
    expect(again.statusCode).toBe(201); // a new one, never the hidden row
    expect(again.json().id).not.toBe(typed);
    for (let i = 1; i < THEMES_MAX; i++) expect((await call(alex, 'POST', '/people/p_sam/themes', { name: `Kid theme ${i}` })).statusCode).toBe(201);
    expect((await call(alex, 'POST', '/people/p_sam/themes', { name: 'One too many' })).statusCode).toBe(409);
    for (let i = 1; i < THEMES_MAX; i++) {
      const id = db.select().from(t.theme).where(eq(t.theme.name, `Kid theme ${i}`)).get()!.id;
      expect((await call(alex, 'DELETE', `/people/p_sam/themes/${id}`)).statusCode).toBe(204);
    }

    // an adult again: their own are back (theirs kept where the adults typed the same), the adults' pick stays
    expect((await call(alex, 'PATCH', '/people/p_sam', { role: 'adult' })).statusCode).toBe(200);
    const sam = (await call(as('p_sam'), 'GET', '/ideas')).json();
    expect(sam.themes).toEqual([{ id: picked, name: 'Philosophy' }, { id: typed, name: SECRET }]);
    expect(db.select().from(t.theme).where(eq(t.theme.hidden, 1)).all()).toEqual([]);
    expect((await call(alex, 'GET', '/people/p_sam/first-visit')).statusCode).toBe(404);
  });

  it('kid -> adult -> kid: the adults\' picks are kept and stay visible; a theme the person renamed is theirs and hidden', async () => {
    const { call, as, db } = await app();
    const alex = as('p_alex');
    const courage = (await call(alex, 'POST', '/people/p_kid1/themes', { starter: 'courage' })).json().id;
    const friendship = (await call(alex, 'POST', '/people/p_kid1/themes', { starter: 'friendship' })).json().id;
    const shared = (await call(alex, 'POST', '/people/p_kid1/themes', { name: 'Boats' })).json().id;
    expect((await call(alex, 'PATCH', '/people/p_kid1', { role: 'adult' })).statusCode).toBe(200);
    const kid1 = as('p_kid1');
    // an adult now: every theme the adults picked is still theirs
    expect(db.select().from(t.theme).where(eq(t.theme.personId, 'p_kid1')).all().map((r) => r.id).sort()).toEqual([courage, friendship, shared].sort());
    // they rename one in private, and pick one of their own
    expect((await call(kid1, 'PATCH', `/ideas/${courage}`, { name: 'Private words of Kid 1' })).statusCode).toBe(200);
    const own = (await call(kid1, 'POST', '/people/p_kid1/themes', { name: SECRET })).json().id;
    // a kid again: the renamed one and their own are hidden; the adults' other picks stay visible
    expect((await call(alex, 'PATCH', '/people/p_kid1', { role: 'kid', birthYear: 2021 })).statusCode).toBe(200);
    const fv = await call(alex, 'GET', '/people/p_kid1/first-visit');
    expect(fv.json().themes.map((x: { id: string }) => x.id).sort()).toEqual([friendship, shared].sort());
    expect(fv.body).not.toContain('Private words');
    expect(fv.body).not.toContain(SECRET);
    // an adult renaming a kid's theme to a hidden one's name meets no 409 (nothing tells it is there), and it stays the adults'
    expect((await call(alex, 'PATCH', `/ideas/${shared}`, { name: SECRET })).statusCode).toBe(200);
    expect(db.select().from(t.theme).where(eq(t.theme.id, shared)).get()).toMatchObject({ pickedBy: 'p_alex', hidden: 0 });
    expect(db.select().from(t.theme).where(eq(t.theme.id, own)).get()).toMatchObject({ hidden: 1 });
    expect(db.select().from(t.theme).where(eq(t.theme.id, courage)).get()).toMatchObject({ pickedBy: 'p_kid1', hidden: 1 });
    // an adult once more: their own two are back, and the adults' picks with other keys are kept
    expect((await call(alex, 'PATCH', '/people/p_kid1', { role: 'adult' })).statusCode).toBe(200);
    const rows = db.select().from(t.theme).where(eq(t.theme.personId, 'p_kid1')).all();
    expect(rows.map((r) => r.id).sort()).toEqual([courage, friendship, own].sort());
    expect(rows.every((r) => r.hidden === 0)).toBe(true);
    // (the adults' "Boats", renamed to the same name as their own, gave way to their own row: the same theme)
  });

  it('HomersLab: a demotion to kid hides them (never deletes them), and they come back when the kid is an admin again', async () => {
    const { call, db } = await app(homerslab());
    const typed = (await call(hl('hl-sam', 'Sam', 'adult'), 'POST', '/people/p_sam/themes', { name: SECRET })).json().id;
    const alex = hl('hl-alex', 'Alex', 'admin');
    // Homeward makes Sam a kid: their next request (household/waiting.ts arrive) is refused and hides their themes
    expect((await call(hl('hl-sam', 'Sam', 'kid'), 'GET', '/me')).statusCode).toBe(403);
    expect(db.select().from(t.theme).where(eq(t.theme.id, typed)).get()).toMatchObject({ hidden: 1, name: SECRET });
    expect((await call(alex, 'GET', '/people/p_sam/first-visit')).json().themes).toEqual([]);
    await scanGets(call, alex, 'p_sam', typed);
    // a promotion never raises a role (ADR 0011) unless the household has no admin left: then the kid is admin again
    db.update(t.person).set({ role: 'adult' }).where(eq(t.person.id, 'p_alex')).run();
    const back = await call(hl('hl-sam', 'Sam', 'admin'), 'GET', '/ideas');
    expect(back.statusCode).toBe(200);
    expect(back.json().themes).toEqual([{ id: typed, name: SECRET }]);
  });
});

describe('a kid\'s run is done by an adult, never by the kid', () => {
  it('any adult picks a kid\'s themes from the kids\' list of their age band and adds their read books', async () => {
    const { call, as, db } = await app();
    const alex = as('p_alex');
    const fv = (await call(alex, 'GET', '/people/p_kid1/first-visit')).json();
    expect(fv).toMatchObject({ audience: 'kids', person: { id: 'p_kid1', role: 'kid' } });
    expect(fv.starter.map((s: { key: string }) => s.key)).toEqual(KIDS_BANDS[ageBand(2021)!]);
    expect((await call(alex, 'POST', '/people/p_kid1/themes', { starter: 'friendship' })).json()).toMatchObject({ name: 'Friendship' });
    expect((await call(alex, 'POST', '/people/p_kid1/themes', { starter: 'history' })).statusCode).toBe(400); // an adults' theme
    expect(db.select().from(t.theme).where(eq(t.theme.personId, 'p_kid1')).get()).toMatchObject({ pickedBy: 'p_alex' });
    // the household's adults act for every kid: Sam sees and changes them too
    const sam = as('p_sam');
    expect((await call(sam, 'GET', '/people/p_kid1/first-visit')).json().themes.map((x: { name: string }) => x.name)).toEqual(['Friendship']);
    const book = await call(sam, 'POST', '/people/p_kid1/read-books', { title: 'The Owl Who Counted Stars', author: 'Pia Lund' });
    expect(book.statusCode).toBe(201);
    expect(book.json()).toMatchObject({ book: { title: 'The Owl Who Counted Stars', audience: 'kids' }, reading: { status: 'read', finishedAt: null } });
    expect((await call(sam, 'PUT', '/people/p_kid1/first-visit', { open: false })).json()).toEqual({ open: false });
    // a kid has no brain: their themes are no ideas there
    expect((await call(alex, 'GET', '/people/p_kid1/brain')).statusCode).toBe(404);
  });

  it('the starter list follows the kid\'s age band: the youngest get fewer, no birth year or over 12 every one', async () => {
    const { call, as, db } = await app();
    const year = new Date().getUTCFullYear();
    db.insert(t.person).values([
      { id: 'p_baby', name: 'Kid 2', role: 'kid', handle: 'kid2', birthYear: year - 1 },
      { id: 'p_kid_none', name: 'Kid 3', role: 'kid', handle: 'kid3', birthYear: null },
      { id: 'p_kid_old', name: 'Kid 4', role: 'kid', handle: 'kid4', birthYear: year - 13 },
    ]).run();
    const keys = async (id: string) => (await call(as('p_alex'), 'GET', `/people/${id}/first-visit`)).json().starter.map((x: { key: string }) => x.key);
    expect(await keys('p_baby')).toEqual([...KIDS_BANDS['0-2']]);
    expect(KIDS_BANDS['0-2'].length).toBeLessThan(KIDS_THEMES.length);
    for (const id of ['p_kid_none', 'p_kid_old']) expect(await keys(id), id).toEqual(Object.keys(STARTERS.en!.kids));
  });

  it('a kid gets 403 on every first-visit route, standalone and under HomersLab', async () => {
    const { call, as } = await app();
    const kidUrls = [['GET', '/people/p_kid1/first-visit'], ['PUT', '/people/p_kid1/first-visit', { open: false }], ['POST', '/people/p_kid1/themes', { starter: 'friendship' }], ['POST', '/people/p_kid1/read-books', { title: 'Any' }], ['GET', '/ideas']] as const;
    for (const [m, url, body] of kidUrls) expect((await call(as('p_kid1'), m, url, body)).statusCode, url).toBe(403);
    const hl = await app(homerslab());
    const kid = { 'x-homerslab-person': 'hl-kid', 'x-homerslab-name': 'Kid 1', 'x-homerslab-role': 'kid', origin: ORIGIN };
    for (const [m, url, body] of kidUrls) expect((await hl.call(kid, m, url, body)).statusCode, url).toBe(403);
    // under HomersLab an adult runs it as standalone
    const sam = { 'x-homerslab-person': 'hl-sam', 'x-homerslab-name': 'Sam', 'x-homerslab-role': 'adult', origin: ORIGIN };
    expect((await hl.call(sam, 'POST', '/people/p_kid1/themes', { starter: 'courage' })).statusCode).toBe(201);
    expect((await hl.call(sam, 'POST', '/people/p_sam/themes', { name: SECRET })).statusCode).toBe(201);
    const alex = { 'x-homerslab-person': 'hl-alex', 'x-homerslab-name': 'Alex', 'x-homerslab-role': 'admin', origin: ORIGIN };
    expect((await hl.call(alex, 'GET', '/people/p_sam/first-visit')).statusCode).toBe(404);
    expect((await hl.call(alex, 'GET', '/ideas')).body).not.toContain(SECRET);
  });
});

describe('read books, by title', () => {
  it('the household\'s book of that name is used; read already stays as it was', async () => {
    const { call, as, db } = await app();
    const sam = as('p_sam');
    const books = db.select().from(t.book).all().length;
    const lantern = { title: 'A Lantern for the Harbour', author: 'Ines Varga' };
    const r = await call(sam, 'POST', '/people/p_sam/read-books', lantern);
    expect(r.json()).toMatchObject({ book: { title: lantern.title, authors: [lantern.author], audience: 'adult' }, reading: { status: 'read', finishedAt: null } });
    const id = r.json().book.id;
    // Alex read it too: the same book, spelled a little differently
    expect((await call(as('p_alex'), 'POST', '/people/p_alex/read-books', { title: 'a lantern for the harbour ', author: 'Ines  Varga' })).json().book.id).toBe(id);
    expect(db.select().from(t.book).all()).toHaveLength(books + 1);
    db.update(t.reading).set({ finishedAt: '2025-03-01' }).where(eq(t.reading.personId, 'p_sam')).run();
    expect((await call(sam, 'POST', '/people/p_sam/read-books', lantern)).json().reading.finishedAt).toBe('2025-03-01');
    for (const bad of [{}, { title: '' }, { title: 'x'.repeat(301) }, { title: 'A\nB' }, { title: 'Right\u202eleft' }, { title: 'Zero\u200bwidth' }, { title: ` ${'x'.repeat(300)} ` }, { title: 'Ok', isbn13: '123' }, { title: 'Ok', shelf: 'top' }]) {
      expect((await call(sam, 'POST', '/people/p_sam/read-books', bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
  });
});
