// Free sentences (ADR 0011, philobiblos#34 slice 7): your own, and a kid's under 13 by an adult; another adult's are 404
// (as an unknown person), a kid's of 13 or more 403. The rules are in src/knowledge/sentences.ts; the AI's reading in
// src/ai/sentences.ts.
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/open';
import type { SentenceAi } from '../ai/sentences';
import { ThemeError, themeLanguage } from '../knowledge/themes';
import { SentenceError, decideProposal, listSentences, removeSentence, writeSentence } from '../knowledge/sentences';

export async function sentenceRoutes(app: FastifyInstance, cfg: Config, db: Db, ai: SentenceAi) {
  const language = themeLanguage(cfg.locale);
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof SentenceError || e instanceof ThemeError) return reply.code(e.status).send({ error: e.message });
    throw e;
  };
  type P = { Params: { personId: string; sentenceId: string; proposalId: string } };

  app.get<P>('/people/:personId/sentences', async (req, reply) => {
    try { return listSentences(db, req.caller!.personId, req.params.personId, language); } catch (e) { return fail(reply, e); }
  });
  app.post<P>('/people/:personId/sentences', async (req, reply) => {
    try {
      const s = writeSentence(db, req.caller!.personId, req.params.personId, req.body, language, (p) => ai.reads(p));
      if (s.pending) void ai.kick();
      return reply.code(201).send(s);
    } catch (e) { return fail(reply, e); }
  });
  app.delete<P>('/people/:personId/sentences/:sentenceId', async (req, reply) => {
    try { removeSentence(db, req.caller!.personId, req.params.personId, req.params.sentenceId); return reply.code(204).send(); } catch (e) { return fail(reply, e); }
  });
  app.put<P>('/people/:personId/sentences/:sentenceId/proposals/:proposalId', async (req, reply) => {
    try { return decideProposal(db, req.caller!.personId, req.params.personId, req.params.sentenceId, req.params.proposalId, req.body, language); } catch (e) { return fail(reply, e); }
  });
}
