// Ideas only rows private to someone use (gate round 2): such an idea's name may come from that person's takeaways or
// a private import, so it is theirs alone, as the AI's vocabulary already took it (sentences.ts sharedIdeaNames,
// ai/jobs.ts). People-facing lists and logs leave it out for everyone else, and nobody else may rename or merge it.
//
// Names (round 3): a private-only idea has its name to itself. Nothing joins it by name but its own person (a
// confirmation, an import, the AI's tags for someone else make a new idea instead), and a name it holds is still free
// for everyone else. idea.name is unique in the database, so such a second idea is stored with an invisible mark and a
// number after its name (MARK); every answer the server sends drops them (app.ts), so nobody learns from a name that
// another person's private idea has it. Should both become shared, the household sees two ideas of the same name, and
// may merge them.
import { isNotNull } from 'drizzle-orm';
import type { Db } from '../db/open';
import * as t from '../db/schema';

/** Each use of an idea (a book's idea, a proposal naming one) and whom it is private to (null: the household's). */
function uses(db: Db): { idea: string; priv: string | null }[] {
  return [
    ...db.select({ idea: t.bookIdea.ideaId, priv: t.bookIdea.privateTo }).from(t.bookIdea).all(),
    ...db.select({ idea: t.ideaProposal.ideaId, priv: t.ideaProposal.privateTo }).from(t.ideaProposal).where(isNotNull(t.ideaProposal.ideaId)).all() as { idea: string; priv: string | null }[],
  ];
}

/** The ideas `viewer` may not see: used, and only by rows private to people other than them. */
export function hiddenIdeas(db: Db, viewer: string): Set<string> {
  const by = new Map<string, (string | null)[]>();
  for (const u of uses(db)) by.set(u.idea, [...(by.get(u.idea) ?? []), u.priv]);
  const out = new Set<string>();
  for (const [idea, privs] of by) if (privs.every((p) => p !== null && p !== viewer)) out.add(idea);
  return out;
}

/** The ideas only rows private to `personId` use: theirs alone (removed with them). */
export function ideasOnlyOf(db: Db, personId: string): string[] {
  const by = new Map<string, (string | null)[]>();
  for (const u of uses(db)) by.set(u.idea, [...(by.get(u.idea) ?? []), u.priv]);
  return [...by].filter(([, privs]) => privs.every((p) => p === personId)).map(([idea]) => idea);
}

/** Marks a stored name kept apart from a same-named idea someone else cannot see: U+2063 and a number, never shown. */
export const MARK = '\u2063';
const MARKED = /\u2063\d+$/u;
/** The name as people see it (the mark and its number dropped). */
export const shownName = (stored: string) => stored.replace(MARKED, '');
/** Drops every mark from an answer the server sends (app.ts onSend): a name never carries it out. */
export const unmark = (text: string) => text.replace(/\u2063\d+/gu, '');

/** A name for a new idea: `name` when no idea has it, else `name` marked with the smallest free number. */
export function freeIdeaName(db: Db, name: string): string {
  const taken = new Set(db.select({ n: t.idea.name }).from(t.idea).all().map((r) => r.n));
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name}${MARK}${n}`)) return `${name}${MARK}${n}`;
}
