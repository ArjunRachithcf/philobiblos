// Imports (ADR 0011 "The first visit", philobiblos#34 slice 6): a person's books from a Goodreads or StoryGraph export, a
// plain CSV or pasted ISBNs and titles, their own or a kid's by an adult. An import is its importer's: anyone else gets
// 404 for it, as for an unknown one. The rules are in src/books/imports.ts; Open Library is asked afterwards, in the
// background (ImportLookups), and only while an admin leaves it on (src/books/book-data.ts).
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/open';
import { openLibraryOn } from '../books/book-data';
import { ImportError, acceptImport, importBooks, importTarget, importView, listImports, ownImport, type ImportLookups } from '../books/imports';
import { Limiter } from '../shares/tokens';

/** 10 imports an hour a person: each is bounded (books/import-file.ts IMPORT_LIMITS), and so is how often. */
export const IMPORT_RATE = { max: 10, windowMs: 60 * 60_000 };
/** The largest import request: a CSV of IMPORT_LIMITS.chars characters, each up to 3 bytes in UTF-8, as JSON. */
export const IMPORT_BODY_BYTES = 16 << 20;

export async function importRoutes(app: FastifyInstance, cfg: Config, db: Db, lookups: ImportLookups) {
  const rate = new Limiter(IMPORT_RATE.max, IMPORT_RATE.windowMs);
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof ImportError) return reply.code(e.status).send({ error: e.message });
    throw e;
  };
  app.post<{ Params: { personId: string } }>('/people/:personId/imports', { bodyLimit: IMPORT_BODY_BYTES }, async (req, reply) => {
    try {
      // Whose books, before anything about the body or the rate: another adult's is 404, as their themes.
      importTarget(db, req.caller!.personId, req.params.personId);
      if (!rate.hit(req.caller!.personId)) return reply.code(429).send({ error: 'ten imports in an hour: wait a while' });
      const r = importBooks(db, req.caller!.personId, req.params.personId, req.body, { lookups: cfg.egress && openLibraryOn(db) });
      if (r.state === 'resolving') void lookups.kick();
      return reply.code(201).send(r);
    } catch (e) { return fail(reply, e); }
  });
  app.get('/imports', async (req) => ({ imports: listImports(db, req.caller!.personId) }));
  app.get<{ Params: { importId: string } }>('/imports/:importId', async (req, reply) => {
    try { return importView(db, ownImport(db, req.caller!.personId, req.params.importId), true); } catch (e) { return fail(reply, e); }
  });
  app.post<{ Params: { importId: string } }>('/imports/:importId/accept', async (req, reply) => {
    try { return acceptImport(db, req.caller!.personId, req.params.importId, req.body); } catch (e) { return fail(reply, e); }
  });
}
