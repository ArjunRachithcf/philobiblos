// The first visit (ADR 0011, philobiblos#34 slice 5): a person's themes, picked from the starter list or typed, then
// books they have read, by title; skippable, and reopened from Settings. Your own, and a kid's by an adult: a kid never
// signs in (auth/hook.ts answers them 403), so their run is always an adult's. Another adult's themes do not exist for
// you (404). The rules are in src/knowledge/themes.ts and src/library/library.ts.
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/open';
import { getPerson, view } from '../household/people';
import { LibraryError, addReadBook } from '../library/library';
import { ThemeError, firstVisitOpen, pickTheme, removeTheme, setFirstVisit, themeLanguage, themeLists, themeOwner } from '../knowledge/themes';

export async function themeRoutes(app: FastifyInstance, cfg: Config, db: Db) {
  const language = themeLanguage(cfg.locale);
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof ThemeError || e instanceof LibraryError) return reply.code(e.status).send({ error: e.message });
    throw e;
  };

  app.get<{ Params: { personId: string } }>('/people/:personId/first-visit', async (req, reply) => {
    try {
      const lists = themeLists(db, req.caller!.personId, req.params.personId, language);
      const p = getPerson(db, req.params.personId)!;
      return { person: view(db, p), open: firstVisitOpen(p), ...lists };
    } catch (e) { return fail(reply, e); }
  });
  app.put<{ Params: { personId: string } }>('/people/:personId/first-visit', async (req, reply) => {
    try { return setFirstVisit(db, req.caller!.personId, req.params.personId, req.body); } catch (e) { return fail(reply, e); }
  });
  app.post<{ Params: { personId: string } }>('/people/:personId/themes', async (req, reply) => {
    try {
      const r = pickTheme(db, req.caller!.personId, req.params.personId, req.body, language);
      return reply.code(r.created ? 201 : 200).send(r.theme);
    } catch (e) { return fail(reply, e); }
  });
  app.delete<{ Params: { personId: string; themeId: string } }>('/people/:personId/themes/:themeId', async (req, reply) => {
    try { removeTheme(db, req.caller!.personId, req.params.personId, req.params.themeId); return reply.code(204).send(); } catch (e) { return fail(reply, e); }
  });
  app.post<{ Params: { personId: string } }>('/people/:personId/read-books', async (req, reply) => {
    try {
      // The same people as the themes: another adult's is 404 here too, before anything about the body.
      themeOwner(db, req.caller!.personId, req.params.personId);
      return reply.code(201).send(addReadBook(db, req.caller!.personId, req.params.personId, req.body));
    } catch (e) { return fail(reply, e); }
  });
}
