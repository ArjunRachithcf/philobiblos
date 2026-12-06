// Free sentences (ADR 0011 "The first visit", spec §3, philobiblos#34 slice 7): what a person feels and wants to read
// about, in their own words, and the themes and titles reading it proposes.
//
// - Private to its writer. An adult's sentences are the ones they wrote themselves; for anyone else they do not exist
//   (404, the same answer as an unknown person or id: themes.ts themeOwner). Kids never sign in: the household's adults
//   write a kid's sentences, only while the kid is under 13 by birth year (the year they turn 13 counts as 13: ADR 0011),
//   and those are private to the household's adults. For a kid of 13 or more, or one with no birth year, every sentence
//   route answers 403: adults pick their themes and add their read books only.
// - Who sees a sentence follows from who wrote it (`written_by`), so nothing needs hiding by hand: a person who becomes
//   a kid keeps their own sentences, which nobody sees while they are a kid (the kid's adults see only the ones adults
//   wrote) and which are back when they are an adult again; the ones adults wrote for a kid are hidden, never deleted,
//   once that kid is an adult (or 13): the person never sees what adults wrote about them, and the rows are back for the
//   adults if they are a kid again. A kid's own sentences wait for a kid sign-in (ADR 0011), never the adults'.
// - Reading one: with the AI on (ai/sentences.ts), the job readSentence, whose request holds that one sentence, that
//   person's starter list and own themes and, for an adult, the household's idea names (never anyone's name, never
//   another person's sentence or themes), the sentence in an <untrusted> block (packages/ai). The household's own AI
//   (Ollama) reads any; Claude only an adult's own who turned on `sentencesToClaude`, and never a kid's. Without it, or when the
//   run fails or the person's AI reads for the day are used, plain matching against the vocabulary: the household's
//   ideas (an adult's), Philobiblos's starter themes for them and their own themes, by whole words. Either way the result
//   is a proposal: it counts nowhere (no theme, no backlog row, no score) until the person, or an adult for a kid, taps it.
import { and, asc, count, eq, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { ulid } from 'ulid';
import type { Db } from '../db/open';
import * as t from '../db/schema';
import { getPerson, type Person } from '../household/people';
import { plainName } from '../household/names';
import { findOrAddBook } from '../books/add';
import { candidateId } from '../backlog/backlog';
import { STARTERS, pickTheme, starterKeys, starterName, themeOwner, themesOf, type Audience } from './themes';

/** A sentence: at most 500 characters as sent, 1 to 500 once trimmed, one plain line. */
export const SENTENCE_MAX = 500;
/** The most sentences one person has (a kid's, all the adults' together). */
export const SENTENCES_MAX = 30;
/** Adults write a kid's sentences only while the kid is younger than this, by birth year (ADR 0011). */
export const KID_SENTENCE_AGE = 13;
/** The most themes and titles a reading proposes. */
export const PROPOSE = { themes: 5, titles: 5 } as const;
/** The AI reads at most this many of one person's sentences in any 24 hours; past it, plain matching. */
export const SENTENCE_AI_DAY = 20;

export class SentenceError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string) { super(message); }
}

/** A kid adults may write sentences for: a birth year, and under 13 by it (this year minus that year). */
export function youngKid(p: Pick<Person, 'role' | 'birthYear'>, now = new Date()): boolean {
  return p.role === 'kid' && p.birthYear != null && now.getUTCFullYear() - p.birthYear < KID_SENTENCE_AGE;
}

/**
 * Whose sentences the viewer may read and write: their own, and a kid's under 13 (the household's adults act for kids).
 * Another adult's, an unknown person's: 404, word for word (themes.ts themeOwner). A kid of 13 or more: 403.
 */
export function sentenceOwner(db: Db, viewerId: string, personId: string, now = new Date()): Person {
  const p = themeOwner(db, viewerId, personId);
  if (p.role === 'kid' && !youngKid(p, now)) throw new SentenceError(403, `adults write sentences only for a kid under ${KID_SENTENCE_AGE} (by birth year); for an older kid, pick their themes and add the books they have read`);
  return p;
}

/**
 * The sentences anyone may see of a person: an adult's own words, or the ones adults wrote for a kid. Every read here
 * goes through it (the list, a lookup by id, the count, the AI's queue).
 */
export function shownOf(p: Pick<Person, 'id' | 'role'>) {
  return p.role === 'kid'
    ? and(eq(t.sentence.personId, p.id), or(isNull(t.sentence.writtenBy), ne(t.sentence.writtenBy, p.id)))
    : and(eq(t.sentence.personId, p.id), eq(t.sentence.writtenBy, p.id));
}

export interface ProposalView { id: string; kind: 'theme' | 'title'; name: string; author: string | null; why: string | null; state: 'proposed' | 'taken' | 'dismissed'; has: boolean }
export interface SentenceView { id: string; text: string; createdAt: string; pending: boolean; proposedBy: 'ai' | 'match' | null; proposals: ProposalView[] }

/** A name as two are compared: case and spacing folded. */
const fold = (s: string) => s.normalize('NFC').toLocaleLowerCase('und').replace(/\s+/g, ' ').trim();

function views(db: Db, p: Person, rows: (typeof t.sentence.$inferSelect)[], language: string): SentenceView[] {
  const ids = rows.map((r) => r.id);
  const props = ids.length ? db.select().from(t.sentenceProposal).where(inArray(t.sentenceProposal.sentenceId, ids)).orderBy(sql`rowid`).all() : [];
  const has = new Set(themesOf(db, p, language).map((x) => fold(x.name)));
  return rows.map((r) => ({
    id: r.id, text: r.text, createdAt: r.createdAt, pending: r.proposedAt === null, proposedBy: r.proposedBy,
    proposals: props.filter((x) => x.sentenceId === r.id).map((x) => ({ id: x.id, kind: x.kind, name: x.name, author: x.author, why: x.why, state: x.state, has: x.kind === 'theme' && has.has(fold(x.name)) })),
  }));
}

/** GET /people/{id}/sentences: the person's sentences, newest first, each with what reading it proposed. */
export function listSentences(db: Db, viewerId: string, personId: string, language: string, now = new Date()) {
  const p = sentenceOwner(db, viewerId, personId, now);
  const rows = db.select().from(t.sentence).where(shownOf(p)).orderBy(asc(t.sentence.createdAt), asc(t.sentence.id)).all().reverse();
  return { sentences: views(db, p, rows, language), max: SENTENCES_MAX, length: SENTENCE_MAX };
}

/** A sentence as written: at most 500 characters as sent, one plain line (no control, bidi or default-ignorable characters). */
function sentenceText(v: unknown): string {
  const s = typeof v === 'string' && v.length <= SENTENCE_MAX ? plainName(v, SENTENCE_MAX) : null;
  if (!s) throw new SentenceError(400, `text: 1 to ${SENTENCE_MAX} characters on one line`);
  return s.replace(/\s+/g, ' ');
}

/**
 * POST /people/{id}/sentences: stores it, private to its person. `read` says whether the AI reads it (ai/sentences.ts):
 * then it waits for the AI (`pending`); otherwise plain matching proposes at once.
 */
export function writeSentence(db: Db, viewerId: string, personId: string, body: unknown, language: string, read: (p: Person) => boolean, now = new Date()): SentenceView {
  const p = sentenceOwner(db, viewerId, personId, now);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SentenceError(400, 'a JSON object is needed');
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (k !== 'text') throw new SentenceError(400, `unknown field ${k}`);
  const text = sentenceText(b.text);
  const id = ulid();
  const ai = read(p);
  db.transaction((tx) => {
    if ((tx.select({ n: count() }).from(t.sentence).where(shownOf(p)).get()?.n ?? 0) >= SENTENCES_MAX) throw new SentenceError(409, `at most ${SENTENCES_MAX} sentences a person: remove one first`);
    tx.insert(t.sentence).values({ id, personId: p.id, writtenBy: viewerId, text, createdAt: now.toISOString() }).run();
  });
  if (!ai) landProposals(db, id, { themes: plainMatch(db, p, text, language).map((name) => ({ name })), titles: [] }, 'match', null, now);
  const row = db.select().from(t.sentence).where(eq(t.sentence.id, id)).get()!;
  return views(db, p, [row], language)[0]!;
}

/** The sentence with this id of this person, if the viewer may see it; 404 (as an unknown id) otherwise. */
function ownSentence(db: Db, viewerId: string, personId: string, sentenceId: string, now: Date) {
  const p = sentenceOwner(db, viewerId, personId, now);
  const row = db.select().from(t.sentence).where(and(eq(t.sentence.id, sentenceId), shownOf(p))).get();
  if (!row) throw new SentenceError(404, 'no such sentence');
  return { p, row };
}

/**
 * Forgets sentences: their rows, their proposals (cascade) and what the AI answered for them (the run's stored output;
 * the run itself stays, for the day's spend).
 */
export function forgetSentences(db: Db, rows: { id: string; runId: string | null }[]): void {
  if (!rows.length) return;
  const runs = rows.map((r) => r.runId).filter((x): x is string => x !== null);
  if (runs.length) db.update(t.aiRun).set({ outputJson: null }).where(inArray(t.aiRun.id, runs)).run();
  db.delete(t.sentence).where(inArray(t.sentence.id, rows.map((r) => r.id))).run();
}

/** DELETE /people/{id}/sentences/{sentenceId}. */
export function removeSentence(db: Db, viewerId: string, personId: string, sentenceId: string, now = new Date()): void {
  const { row } = ownSentence(db, viewerId, personId, sentenceId, now);
  db.transaction((tx) => forgetSentences(tx as unknown as Db, [row]));
}

/**
 * PUT /people/{id}/sentences/{sentenceId}/proposals/{proposalId}: the tap. `taken` makes a theme its person has (themes.ts
 * pickTheme: a starter theme's name is that starter theme; one they have already stays as it is), or puts the book in
 * their backlog (origin `ai`); `dismissed` does nothing else. Only a proposal still open is decided (409 otherwise).
 */
export function decideProposal(db: Db, viewerId: string, personId: string, sentenceId: string, proposalId: string, body: unknown, language: string, now = new Date()) {
  const { p, row } = ownSentence(db, viewerId, personId, sentenceId, now);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SentenceError(400, 'a JSON object is needed');
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (k !== 'state') throw new SentenceError(400, `unknown field ${k}`);
  if (b.state !== 'taken' && b.state !== 'dismissed') throw new SentenceError(400, 'state: taken or dismissed');
  const x = db.select().from(t.sentenceProposal).where(and(eq(t.sentenceProposal.id, proposalId), eq(t.sentenceProposal.sentenceId, row.id))).get();
  if (!x) throw new SentenceError(404, 'no such proposal');
  if (x.state !== 'proposed') throw new SentenceError(409, 'already decided');
  const iso = now.toISOString();
  return db.transaction((tx) => {
    let out: { theme?: { id: string; name: string; starter: string | null }; candidateId?: string } = {};
    if (b.state === 'taken' && x.kind === 'theme') {
      // A name a model wrote is checked like one a person types (one plain line, at most 60): pickTheme refuses it otherwise.
      out = { theme: pickTheme(tx as unknown as Db, viewerId, p.id, { name: x.name }, language, now).theme };
    } else if (b.state === 'taken') {
      const title = plainName(x.name, 300);
      if (!title) throw new SentenceError(409, 'that title cannot be added: add the book by hand');
      const author = x.author ? plainName(x.author, 200) : null;
      const { id } = findOrAddBook(tx as unknown as Db, { title, author, isbn: null }, p.role === 'kid' ? 'kids' : 'adult', now);
      tx.insert(t.candidate).values({ personId: p.id, bookId: id, origin: 'ai', addedAt: iso, touchedAt: iso }).onConflictDoNothing().run();
      out = { candidateId: candidateId(p.id, id) };
    }
    tx.update(t.sentenceProposal).set({ state: b.state as 'taken' | 'dismissed', decidedAt: iso }).where(eq(t.sentenceProposal.id, x.id)).run();
    const v = views(tx as unknown as Db, p, [row], language)[0]!.proposals.find((y) => y.id === x.id)!;
    return { proposal: v, ...out };
  });
}

/**
 * The household's ideas a reading may name: not merged away, and not one that only rows private to someone use (its
 * name may come from their takeaways), as the AI's tagBook takes them (ai/jobs.ts).
 */
export function sharedIdeaNames(db: Db): string[] {
  const uses = db.select({ idea: t.bookIdea.ideaId, priv: t.bookIdea.privateTo }).from(t.bookIdea).all();
  const onlyPrivate = new Set(uses.filter((u) => u.priv).map((u) => u.idea).filter((id) => !uses.some((u) => u.idea === id && !u.priv)));
  return db.select({ id: t.idea.id, name: t.idea.name }).from(t.idea).where(isNull(t.idea.mergedInto)).all().filter((i) => !onlyPrivate.has(i.id)).map((r) => r.name).sort();
}

const audienceOf = (p: Person): Audience => (p.role === 'kid' ? 'kids' : 'adult');

/** What a person's sentence may be matched to: their starter list (named in the language), their own themes, and an adult's the household's ideas. */
export function vocabularyFor(db: Db, p: Person, language: string, now = new Date()) {
  const audience = audienceOf(p);
  const keys = starterKeys(p, now);
  return {
    audience,
    starters: keys.map((k) => starterName(audience, k, language)),
    /** Each starter theme's English name too, so a sentence in English finds it in a German household. */
    english: keys.map((k) => [STARTERS.en![audience][k] ?? k, starterName(audience, k, language)] as const),
    ownThemes: themesOf(db, p, language).map((x) => x.name),
    ideaVocabulary: audience === 'adult' ? sharedIdeaNames(db) : [],
  };
}

/** Words as plain matching compares them: no accents, lower case, `&` as "and", a plural's last s dropped. */
function words(s: string): string[] {
  return s.replace(/&/g, ' and ').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('und').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

/**
 * Plain matching (no AI): the names of the person's vocabulary whose words stand in the sentence, together and in order,
 * at most PROPOSE.themes, in the order the sentence names them. Names only from Philobiblos's lists, the household's
 * ideas and the person's own themes: nothing new.
 */
export function plainMatch(db: Db, p: Person, text: string, language: string, now = new Date()): string[] {
  const v = vocabularyFor(db, p, language, now);
  const said = words(text);
  const at = (name: string): number => {
    const w = words(name);
    if (!w.length || w.join('').length < 3) return -1;
    for (let i = 0; i + w.length <= said.length; i++) if (w.every((x, j) => said[i + j] === x)) return i;
    return -1;
  };
  const found = new Map<string, { name: string; i: number }>();
  const add = (name: string, i: number) => { const k = fold(name); const had = found.get(k); if (i >= 0 && (!had || i < had.i)) found.set(k, { name, i }); };
  for (const n of v.ownThemes) add(n, at(n));
  for (const [en, local] of v.english) { const hits = [at(local), at(en)].filter((i) => i >= 0); add(local, hits.length ? Math.min(...hits) : -1); }
  for (const n of v.ideaVocabulary) add(n, at(n));
  return [...found.values()].sort((a, b) => a.i - b.i).slice(0, PROPOSE.themes).map((x) => x.name);
}

/**
 * A reading's proposals, stored once: only while the sentence is there and still waits (a sentence removed meanwhile,
 * or read already, takes nothing).
 */
export function landProposals(db: Db, sentenceId: string, out: { themes: { name: string }[]; titles: { title: string; author?: string; why?: string }[] }, by: 'ai' | 'match', runId: string | null, now = new Date()): boolean {
  return db.transaction((tx) => {
    const row = tx.select().from(t.sentence).where(and(eq(t.sentence.id, sentenceId), isNull(t.sentence.proposedAt))).get();
    if (!row) return false;
    const seen = new Set<string>();
    const rows = [
      ...out.themes.slice(0, PROPOSE.themes).map((x) => ({ kind: 'theme' as const, name: x.name, author: null, why: null })),
      ...out.titles.slice(0, PROPOSE.titles).map((x) => ({ kind: 'title' as const, name: x.title, author: x.author ?? null, why: x.why ?? null })),
    ].filter((x) => { const k = `${x.kind}:${fold(x.name)}`; if (seen.has(k)) return false; seen.add(k); return true; });
    for (const x of rows) tx.insert(t.sentenceProposal).values({ id: ulid(), sentenceId, ...x }).run();
    tx.update(t.sentence).set({ proposedAt: now.toISOString(), proposedBy: by, runId }).where(eq(t.sentence.id, sentenceId)).run();
    return true;
  });
}

/**
 * The AI's reads of a person's sentences in the last 24 hours, and the ones waiting for it: only those shown (shownOf), as
 * only those are read (waitingSentences); a hidden row (theirs from before they became a kid, or the adults' after) waits
 * for nobody and keeps no one on plain matching (philobiblos#90).
 */
export function aiReadsToday(db: Db, p: Pick<Person, 'id' | 'role'>, now = new Date()): number {
  const day = new Date(now.getTime() - 86_400_000).toISOString();
  const runs = db.select({ n: count() }).from(t.aiRun).where(and(eq(t.aiRun.job, 'readSentence'), eq(t.aiRun.personId, p.id), gte(t.aiRun.startedAt, day))).get()?.n ?? 0;
  const waiting = db.select({ n: count() }).from(t.sentence).where(and(shownOf(p), isNull(t.sentence.proposedAt))).get()?.n ?? 0;
  return runs + waiting;
}

/** Sentences still waiting for the AI, oldest first, with their person, only those anyone may still see. */
export function waitingSentences(db: Db, now = new Date()): { row: typeof t.sentence.$inferSelect; person: Person }[] {
  return db.select().from(t.sentence).where(isNull(t.sentence.proposedAt)).orderBy(asc(t.sentence.createdAt), asc(t.sentence.id)).all().flatMap((row) => {
    const person = getPerson(db, row.personId);
    if (!person || (person.role === 'kid' && !youngKid(person, now))) return [];
    const shown = person.role === 'kid' ? row.writtenBy !== person.id : row.writtenBy === person.id;
    return shown ? [{ row, person }] : [];
  });
}

