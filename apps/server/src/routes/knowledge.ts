// Ideas, layers, links and the Brain (ADR 0005). The rules are in src/knowledge/.
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/open';
import { requireAdmin } from '../auth/hook';
import { ThemeError, themeLanguage, vocabulary } from '../knowledge/themes';
import { KnowledgeError, editIdea, getBrain, listMerges, listProposals, listRenames, reviewBookIdea, reviewIdeaProposal, reviewLink, undoMerge } from '../knowledge/knowledge';

export async function knowledgeRoutes(app: FastifyInstance, cfg: Config, db: Db) {
  const language = themeLanguage(cfg.locale);
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof KnowledgeError || e instanceof ThemeError) return reply.code(e.status).send({ error: e.message });
    throw e;
  };
  app.get<{ Params: { personId: string } }>('/people/:personId/brain', async (req, reply) => {
    // Your own brain holds your themes too (knowledge/themes.ts); anyone else's never shows them. Book ideas private to
    // someone else (their import's, the AI's from their takeaways) count in nobody else's view.
    try { return getBrain(db, req.params.personId, undefined, req.params.personId === req.caller!.personId ? { language } : undefined, req.caller!.personId); } catch (e) { return fail(reply, e); }
  });
  app.get('/proposals', async (req) => listProposals(db, req.caller!.personId));
  app.put<{ Params: { fromBook: string; toBook: string } }>('/links/:fromBook/:toBook', async (req, reply) => {
    try { return reviewLink(db, req.caller!.personId, req.params.fromBook, req.params.toBook, req.body); } catch (e) { return fail(reply, e); }
  });
  app.put<{ Params: { bookId: string; ideaId: string } }>('/books/:bookId/ideas/:ideaId', async (req, reply) => {
    try { return reviewBookIdea(db, req.caller!.personId, req.params.bookId, req.params.ideaId, req.body); } catch (e) { return fail(reply, e); }
  });
  app.put<{ Params: { proposalId: string } }>('/idea-proposals/:proposalId', async (req, reply) => {
    try { return reviewIdeaProposal(db, req.caller!.personId, req.params.proposalId, req.body); } catch (e) { return fail(reply, e); }
  });
  app.patch<{ Params: { ideaId: string } }>('/ideas/:ideaId', async (req, reply) => {
    try { return editIdea(db, req.params.ideaId, req.body, req.caller!.personId, new Date(), language); } catch (e) { return fail(reply, e); }
  });
  // The shared vocabulary, and your own themes apart (never anyone else's: knowledge/themes.ts).
  app.get('/ideas', async (req) => vocabulary(db, req.caller!.personId, language));
  // Any adult may merge (the shared vocabulary); admins may undo one.
  app.get('/ideas/merges', async (req) => listMerges(db, req.caller!.personId));
  // Renames of the shared vocabulary, logged like merges (who, when, from what).
  app.get('/ideas/renames', async (req) => listRenames(db, req.caller!.personId));
  app.post<{ Params: { mergeId: string } }>('/ideas/merges/:mergeId/undo', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    try { return undoMerge(db, req.params.mergeId, req.caller!.personId); } catch (e) { return fail(reply, e); }
  });
}
