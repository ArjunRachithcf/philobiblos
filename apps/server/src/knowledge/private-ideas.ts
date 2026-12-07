// Ideas only rows private to someone use (gate round 2): such an idea's name may come from that person's takeaways or
// a private import, so it is theirs alone, as the AI's vocabulary already took it (sentences.ts sharedIdeaNames,
// ai/jobs.ts). People-facing lists and logs leave it out for everyone else, and nobody else may rename or merge it.
//
// Names (round 3): a private-only idea has its name to itself. Nothing joins it by name but its own person (a
// confirmation, an import, the AI's tags for someone else make a new idea instead), and a name it holds is still free
// for everyone else. Round 4: the name is stored clean, as people see it (a mark inside it showed through sorting,
// search and the AI's prompts); what keeps two such ideas apart is `idea.name_dup`, unique with the name, a number
// never sent, sorted or searched on. Should both become shared, the household sees two ideas of the same name, and may
// merge them.
import { eq, isNotNull } from 'drizzle-orm';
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

/** The `name_dup` for an idea to be named `name` (other than `except`): 0 when no other idea has it, else the smallest free. */
export function freeNameDup(db: Db, name: string, except?: string): number {
  const taken = new Set(db.select({ id: t.idea.id, d: t.idea.nameDup }).from(t.idea).where(eq(t.idea.name, name)).all().filter((r) => r.id !== except).map((r) => r.d));
  let n = 0;
  while (taken.has(n)) n++;
  return n;
}
