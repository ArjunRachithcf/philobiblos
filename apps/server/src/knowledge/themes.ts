// Starter themes and a person's own themes (ADR 0011 "The first visit", spec §2 and §7, philobiblos#34 slice 5).
//
// The starter lists are data: locales/themes/<language>.json names each theme (about 30 for adults, spec §7's 14 for
// kids), locales/themes/bands.json says which kids' themes suit which age band. English names every key; another
// language may leave some out, and those keep their English name. The household's language (PHILOBIBLOS_LOCALE) chooses.
//
// A picked or typed theme is its owner's (ADR 0011): an idea in their own brain with no books yet, counted at once as
// confirmed, private to them. It is not in the shared vocabulary (the `idea` table: a theme is never a row there), so
// nobody else lists, merges or renames it; for anyone but its owner it does not exist (404, the same answer as an
// unknown id). Adults act for kids (household/people.ts actsFor): a kid's themes are picked by the household's adults,
// who all see them; a kid never signs in (auth/hook.ts). Its weight in a score comes with new rows in
// contracts/scoring-vectors.json; until then a theme changes no score (nothing in packages/scoring reads it).
import { hiddenIdeas } from './private-ideas';
import { and, asc, count, eq } from 'drizzle-orm';
import { ulid } from 'ulid';
import bands from '../../../../locales/themes/bands.json';
import de from '../../../../locales/themes/de.json';
import en from '../../../../locales/themes/en.json';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import { ageBand, getPerson, type Person } from '../household/people';
import { plainName } from '../household/names';
import { parseLocale } from '../household/locale';
import { KIDS_THEMES } from '../library/library';

export type Audience = 'adult' | 'kids';
export type Band = '0-2' | '3-5' | '6-8' | '9-12';
export interface StarterFile { language: string; adult: Record<string, string>; kids: Record<string, string> }

/** A theme's name: 1 to 60 characters on one line, like an idea's. */
export const THEME_NAME_MAX = 60;
/** The most themes one person may have (picked and typed together). */
export const THEMES_MAX = 60;

const KEY = /^[a-z][a-z0-9-]{0,39}$/;
const BANDS: readonly Band[] = ['0-2', '3-5', '6-8', '9-12'];

export class ThemeError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) { super(message); }
}

/**
 * A starter file as Philobiblos takes it: its language, and for each audience names under keys of a fixed shape, each
 * one line of 1 to 60 characters. English (`base` null) must name everything; another language only keys English has.
 */
export function checkStarter(f: StarterFile, base: StarterFile | null): StarterFile {
  const bad = (why: string) => new Error(`locales/themes/${String(f?.language).slice(0, 20)}.json: ${why}`);
  if (typeof f?.language !== 'string' || !/^[a-z]{2,3}$/.test(f.language)) throw bad('language: a lower-case ISO 639 code');
  for (const a of ['adult', 'kids'] as const) {
    const names = f[a];
    if (!names || typeof names !== 'object' || Array.isArray(names)) throw bad(`${a}: an object of names`);
    for (const [k, v] of Object.entries(names)) {
      if (!KEY.test(k)) throw bad(`${a}.${k.slice(0, 40)}: a key of lower-case letters, digits and -`);
      if (base && !Object.hasOwn(base[a], k)) throw bad(`${a}.${k}: not a key English has`);
      if (plainName(v, THEME_NAME_MAX) !== v) throw bad(`${a}.${k}: one line of 1 to ${THEME_NAME_MAX} characters`);
    }
    if (!base && !Object.keys(names).length) throw bad(`${a}: English names every theme`);
  }
  return f;
}

const EN = checkStarter(en, null);
/** The starter lists that ship, by language (English first, the fallback). */
export const STARTERS: Readonly<Record<string, StarterFile>> = Object.freeze(Object.fromEntries([EN, checkStarter(de, EN)].map((f) => [f.language, f])));

/** Which kids' themes each age band is offered (locales/themes/bands.json), every key one English names. */
export const KIDS_BANDS: Readonly<Record<Band, readonly string[]>> = (() => {
  const out = {} as Record<Band, string[]>;
  for (const b of BANDS) {
    const keys = (bands as Record<string, unknown>)[b];
    if (!Array.isArray(keys) || !keys.length || keys.some((k) => typeof k !== 'string' || !Object.hasOwn(EN.kids, k))) throw new Error(`locales/themes/bands.json: ${b}: kids' theme keys English names`);
    out[b] = keys as string[];
  }
  if (Object.keys(bands).some((b) => !BANDS.includes(b as Band))) throw new Error('locales/themes/bands.json: only the four age bands');
  // spec §7's 14 are the kids' list, in English as the spec names them.
  if (JSON.stringify(Object.values(EN.kids)) !== JSON.stringify(KIDS_THEMES)) throw new Error('locales/themes/en.json: kids are spec §7\'s 14 themes, in its order');
  return Object.freeze(out);
})();

/** The household's language for the lists: PHILOBIBLOS_LOCALE's when a file ships for it, else English. */
export function themeLanguage(locale: string | null | undefined): string {
  const l = parseLocale(locale);
  return l && Object.hasOwn(STARTERS, l.language) ? l.language : 'en';
}

/**
 * A starter theme's name in a language, or English's when that language leaves it out. A kid who became an adult keeps
 * the kids' themes adults picked for them: a key the audience lacks is named from the other list.
 */
export function starterName(audience: Audience, key: string, language: string, files: Readonly<Record<string, StarterFile>> = STARTERS): string {
  const other: Audience = audience === 'adult' ? 'kids' : 'adult';
  const local = Object.hasOwn(files, language) ? files[language]! : undefined;
  const en = files.en!;
  for (const a of [audience, other]) {
    const v = (local && Object.hasOwn(local[a], key) ? local[a][key] : undefined) ?? (Object.hasOwn(en[a], key) ? en[a][key] : undefined);
    if (v) return v;
  }
  return key;
}

/**
 * A typed theme name: at most 60 characters as sent and 1 to 60 once trimmed (NFC), on one line, with no control, bidi
 * or default-ignorable characters (household/names.ts), like the OpenAPI schema says. 400 otherwise.
 */
function themeName(v: unknown): string {
  const n = typeof v === 'string' && v.length <= THEME_NAME_MAX ? plainName(v, THEME_NAME_MAX) : null;
  if (!n) throw new ThemeError(400, `name: 1 to ${THEME_NAME_MAX} characters on one line`);
  return n;
}

const audienceOf = (p: Person): Audience => (p.role === 'kid' ? 'kids' : 'adult');

/** The starter list a person is offered: an adult's, or the kids' themes of their age band (all of them without one). */
export function starterKeys(p: Person, now = new Date()): string[] {
  if (p.role !== 'kid') return Object.keys(EN.adult);
  const band = ageBand(p.birthYear, now);
  return band ? [...KIDS_BANDS[band]] : Object.keys(EN.kids);
}

/** A typed name as it is compared: case and spacing folded. */
const fold = (name: string) => name.normalize('NFC').toLocaleLowerCase('und').replace(/\s+/g, ' ').trim();

/**
 * Whose themes the viewer may see and change: their own, and a kid's (the household's adults act for every kid, ADR
 * 0011). Anyone else's do not exist for them: 404, as for an unknown person, so nothing tells whether there are any.
 */
export function themeOwner(db: Db, viewerId: string, personId: string): Person {
  const viewer = getPerson(db, viewerId);
  const p = getPerson(db, personId);
  if (!viewer || viewer.role === 'kid' || !p || (p.id !== viewer.id && p.role !== 'kid')) throw new ThemeError(404, 'no such person');
  return p;
}

export interface ThemeView { id: string; name: string; starter: string | null }

const viewOf = (r: typeof t.theme.$inferSelect, audience: Audience, language: string): ThemeView =>
  ({ id: r.id, name: r.starter ? starterName(audience, r.starter, language) : r.name!, starter: r.starter });

/**
 * Rows anyone may see: not the ones a person picked themselves and that are hidden while they are a kid
 * (household/people.ts becameKid). Every read here goes through it, so a kid's adults never meet a hidden row: not in a
 * list, a duplicate check, the count or a lookup by id.
 */
const shown = eq(t.theme.hidden, 0);

/** A person's themes, oldest first, named in the language (no access check: callers check with themeOwner). */
export function themesOf(db: Db, p: Person, language: string): ThemeView[] {
  return db.select().from(t.theme).where(and(eq(t.theme.personId, p.id), shown)).orderBy(asc(t.theme.pickedAt), asc(t.theme.id)).all()
    .map((r) => viewOf(r, audienceOf(p), language));
}

/** GET /people/{id}/themes's lists: the person's themes and their starter list (each with whether it is picked). */
export function themeLists(db: Db, viewerId: string, personId: string, language: string, now = new Date()) {
  const p = themeOwner(db, viewerId, personId);
  const themes = themesOf(db, p, language);
  const picked = new Set(themes.map((x) => x.starter).filter(Boolean));
  const audience = audienceOf(p);
  return {
    audience, language, themes,
    starter: starterKeys(p, now).map((key) => ({ key, name: starterName(audience, key, language), picked: picked.has(key) })),
  };
}

/** A typed name that is a starter theme's (in the household's language or English) is that starter theme. */
function asStarter(audience: Audience, name: string, language: string): string | null {
  const f = fold(name);
  for (const lang of new Set([language, 'en'])) {
    for (const [k, v] of Object.entries(STARTERS[lang]![audience])) if (fold(v) === f) return k;
  }
  return null;
}

/**
 * POST /people/{id}/themes: picks a starter theme (`starter`, a key of the person's audience) or types one (`name`). A
 * theme they have already is answered as it is (`created` false). At most THEMES_MAX a person.
 */
export function pickTheme(db: Db, viewerId: string, personId: string, body: unknown, language: string, now = new Date()): { theme: ThemeView; created: boolean } {
  const p = themeOwner(db, viewerId, personId);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ThemeError(400, 'a JSON object is needed');
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (k !== 'starter' && k !== 'name') throw new ThemeError(400, `unknown field ${k}`);
  if ((b.starter === undefined) === (b.name === undefined)) throw new ThemeError(400, 'either starter or name');
  const audience = audienceOf(p);
  let starter: string | null = null;
  let name: string | null = null;
  if (b.starter !== undefined) {
    if (typeof b.starter !== 'string' || !Object.hasOwn(EN[audience], b.starter)) throw new ThemeError(400, `starter: a key of the ${audience === 'kids' ? 'kids\'' : 'adults\''} starter list`);
    starter = b.starter;
  } else {
    const typed = themeName(b.name);
    starter = asStarter(audience, typed, language);
    name = starter ? null : typed.replace(/\s+/g, ' ');
  }
  const key = starter ? `s:${starter}` : `t:${fold(name!)}`;
  return db.transaction((tx) => {
    const had = tx.select().from(t.theme).where(and(eq(t.theme.personId, p.id), eq(t.theme.key, key), shown)).get();
    if (had) return { theme: viewOf(had, audience, language), created: false };
    if ((tx.select({ n: count() }).from(t.theme).where(and(eq(t.theme.personId, p.id), shown)).get()?.n ?? 0) >= THEMES_MAX) throw new ThemeError(409, `at most ${THEMES_MAX} themes a person: remove one first`);
    const row = { id: ulid(), personId: p.id, key, starter, name, pickedBy: viewerId, pickedAt: now.toISOString(), hidden: 0 };
    tx.insert(t.theme).values(row).run();
    return { theme: viewOf(row, audience, language), created: true };
  });
}

/** The theme with this id, if the viewer may see it (its owner, or an adult for a kid's); undefined otherwise. */
function visibleTheme(db: Db, viewerId: string, themeId: string) {
  const row = db.select().from(t.theme).where(and(eq(t.theme.id, themeId), shown)).get();
  if (!row) return undefined;
  try { return { row, owner: themeOwner(db, viewerId, row.personId) }; } catch (e) { if (e instanceof ThemeError) return undefined; throw e; }
}

/** DELETE /people/{id}/themes/{themeId}: unpicks it. Someone else's, or another person's path, is 404. */
export function removeTheme(db: Db, viewerId: string, personId: string, themeId: string): void {
  const v = visibleTheme(db, viewerId, themeId);
  if (!v || v.owner.id !== personId) throw new ThemeError(404, 'no such theme');
  db.delete(t.theme).where(eq(t.theme.id, themeId)).run();
}

/**
 * PATCH /ideas/{id} when the id is a theme's (knowledge.ts editIdea asks here when no idea has it): its owner (or an
 * adult, for a kid's) renames it, or merges it into another of the same person's themes (it goes; the other stays).
 * Anyone else gets `null`, and editIdea its own 404, word for word the answer for an unknown id. A theme merges into no
 * shared idea and no shared idea into it: it is not in the vocabulary until its owner shares it (a later slice).
 */
export function editTheme(db: Db, viewerId: string, themeId: string, b: { name?: unknown; mergeInto?: unknown }, language: string): ThemeView | null {
  const v = visibleTheme(db, viewerId, themeId);
  if (!v) return null;
  const audience = audienceOf(v.owner);
  if (b.name !== undefined) {
    const typed = themeName(b.name);
    const starter = asStarter(audience, typed, language);
    const name = starter ? null : typed.replace(/\s+/g, ' ');
    const key = starter ? `s:${starter}` : `t:${fold(name!)}`;
    const other = db.select({ id: t.theme.id }).from(t.theme).where(and(eq(t.theme.personId, v.owner.id), eq(t.theme.key, key), shown)).get();
    if (other && other.id !== themeId) throw new ThemeError(409, 'another of these themes has that name: merge into it instead');
    // Renamed by its own person, the words are theirs: it is hidden like their own picks if they become a kid (a kid's
    // adults renaming one of the kid's keeps it the adults').
    const pickedBy = v.owner.id === viewerId ? viewerId : v.row.pickedBy;
    db.update(t.theme).set({ key, starter, name, pickedBy }).where(eq(t.theme.id, themeId)).run();
    return viewOf({ ...v.row, key, starter, name, pickedBy }, audience, language);
  }
  if (b.mergeInto === themeId) throw new ThemeError(400, 'an idea cannot merge into itself');
  const into = typeof b.mergeInto === 'string' ? visibleTheme(db, viewerId, b.mergeInto) : undefined;
  if (!into || into.owner.id !== v.owner.id) throw new ThemeError(404, 'no such idea to merge into');
  db.delete(t.theme).where(eq(t.theme.id, themeId)).run();
  return viewOf(into.row, audience, language);
}

/** GET /ideas: the shared vocabulary (ideas not merged into another), and the viewer's own themes apart. Nobody else's. */
export function vocabulary(db: Db, viewerId: string, language: string) {
  // Not an idea only rows private to someone else use (knowledge/private-ideas.ts).
  const hidden = hiddenIdeas(db, viewerId);
  const ideas = db.select({ id: t.idea.id, name: t.idea.name, mergedInto: t.idea.mergedInto }).from(t.idea).all()
    .filter((i) => !i.mergedInto && !hidden.has(i.id)).map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  const me = getPerson(db, viewerId)!;
  return { ideas, themes: themesOf(db, me, language).map(({ id, name }) => ({ id, name })) };
}

/** A person's first visit: open until they finish or skip it (an adult reopens it from Settings, for themselves or a kid). */
export const firstVisitOpen = (p: Person) => p.firstVisitAt === null;

/** PUT /people/{id}/first-visit: `open` false closes it (finished or skipped alike), true opens it again. */
export function setFirstVisit(db: Db, viewerId: string, personId: string, body: unknown, now = new Date()): { open: boolean } {
  const p = themeOwner(db, viewerId, personId);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ThemeError(400, 'a JSON object is needed');
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (k !== 'open') throw new ThemeError(400, `unknown field ${k}`);
  if (typeof b.open !== 'boolean') throw new ThemeError(400, 'open: true or false');
  db.update(t.person).set({ firstVisitAt: b.open ? null : now.toISOString() }).where(eq(t.person.id, p.id)).run();
  return { open: b.open };
}
