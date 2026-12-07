// The Fastify app: /api (contracts/openapi.yaml) and, when built, the web app's static files.
import { MARK, unmark } from './knowledge/private-ideas';
import { BODY_DEADLINE_MS, BODY_TIMERS, SPARED } from './net/body-deadline';
import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { authHook } from './auth/hook';
import { Challenges, simpleWebAuthn, type WebAuthn } from './auth/webauthn';
import type { Config } from './config';
import type { Db } from './db/open';
import { authRoutes } from './routes/auth';
import { monthRoutes } from './routes/month';
import { backlogRoutes } from './routes/backlog';
import { themeRoutes } from './routes/themes';
import { sentenceRoutes } from './routes/sentences';
import { SentenceAi } from './ai/sentences';
import { knowledgeRoutes } from './routes/knowledge';
import { libraryRoutes } from './routes/library';
import { peopleRoutes } from './routes/people';
import { joinRoutes } from './routes/join';
import { readSurroundings, type Surroundings } from './net/networks';
import { clientKey } from './net/proxy';
import { lapseWaiting } from './household/waiting';
import { codeMail, pruneCodes } from './household/join-code';
import { stubRoutes } from './routes/stubs';
import { jobRoutes, type JobDeps } from './routes/jobs';
import { createEgress, egressRules } from './net/egress';
import { shopHosts } from './connectors/enabled';
import { openLibraryOn } from './books/book-data';
import { ImportLookups } from './books/imports';
import { importRoutes } from './routes/imports';
import { inboxRoutes } from './routes/inbox';
import { SHARE_BYTES, SHARE_UPLOADS, ShareProcessor } from './shares/shares';
import type { runMediaJob } from './media/client';
import { AiJobs, type AiJobOptions } from './ai/jobs';
import { pushRoutes } from './routes/push';
import { joinNotifier, peopleNotifier, pushClient } from './push/push';
import { initHousehold } from './jobs/schedule';
import { initCurrency } from './household/money';
import { loadConnectors, type Registry } from './connectors/load';
import { enabledConnectors } from './connectors/enabled';
import { connectorRoutes } from './routes/connectors';
import type { Egress, EgressOptions } from './net/egress';
import { MailOAuth, REDIRECT_PATH, type MailOAuthOptions } from './mail/oauth';
import { mailRoutes } from './routes/mail';

/** Phone shares: a carousel (Instagram allows 20 slides) or a video with its caption and link (contracts/connectors.md); a
 * file up to the largest by type (SHARE_BYTES: a video), each type and the whole share checked in shares.ts. */
export const SHARE_LIMITS = { files: 30, fileSize: SHARE_BYTES.video, fields: 10, fieldSize: 64 * 1024, parts: 40 };

/** A request's URL as a log line shows it: the mail provider's return without its query (mail/oauth.ts REDIRECT_PATH). */
export const logUrl = (url: string) => (url.split('?')[0]!.replace(/\/+$/, '') === REDIRECT_PATH ? REDIRECT_PATH : url);

export interface BuiltApp {
  app: FastifyInstance; apiRoutes: { method: string; url: string }[];
  /** The book jobs' one HTTP client (its allowlist follows the connectors enabled at each request). */
  egress: Egress;
  /** Open Library asked about imports, in the background (books/imports.ts); tests wait on it with idle(). */
  imports: ImportLookups;
}


export { BODY_DEADLINE_MS } from './net/body-deadline';

export interface AppOptions { bodyDeadlineMs?: number; connectors?: Registry; ai?: AiJobOptions; push?: Egress; logger?: boolean; shareLimits?: Partial<typeof SHARE_LIMITS>; webauthn?: WebAuthn; jobs?: Partial<JobDeps>; media?: typeof runMediaJob; shareRetryMs?: number;
  /** Tests only: the book client's lookup (so nothing is looked up for real). */
  egress?: Pick<EgressOptions, 'resolve'>;
  /** Tests only: the mailbox's OAuth token client (their own provider) and clock. */
  mailOAuth?: MailOAuthOptions;
  /** Tests only: the public join routes' answer floor (routes/join.ts JOIN_FLOOR_MS). */
  joinFloorMs?: number;
  /** Tests only: where Philobiblos runs (net/networks.ts readSurroundings, read at start otherwise). */
  surroundings?: Surroundings;
  /** Tests only: how many links a per-link join limiter counts (routes/join.ts JOIN_LINK_KEYS). */
  joinLinkKeys?: number;
  /** Tests: where join codes go instead of the SMTP server (household/join-code.ts). */
  sendCode?: (to: string, code: string) => Promise<void>;
  /** Tests only: the imports' Open Library client and pause (books/imports.ts ImportLookups). */
  imports?: { egress?: Egress; sleep?: (ms: number) => Promise<void> } }

export async function buildApp(cfg: Config, db: Db, opts: AppOptions = {}): Promise<BuiltApp> {
  // The household's settings row, with PHILOBIBLOS_TZ as its zone the first time only (jobs/schedule.ts initHousehold).
  initHousehold(db, cfg.timezone);
  // PHILOBIBLOS_CURRENCY for a household that has no currency yet (household/money.ts); never one it has.
  initCurrency(db, cfg.currency);
  // The bookshop connectors, read once (connectors/load.ts); each counts only once an admin enables it.
  const connectors = opts.connectors ?? loadConnectors(cfg.connectorDirs);
  const app = Fastify({
    logger: opts.logger ? {
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-homerslab-person"]', 'req.headers["x-homerslab-name"]'],
      // The mail provider's return carries an authorization code and a state in its query: never in a log line.
      serializers: { req: (r: { method: string; url: string; hostname?: string; ip?: string }) => ({ method: r.method, url: logUrl(r.url), hostname: r.hostname, remoteAddress: r.ip }) },
    } : false,
    trustProxy: false,
    bodyLimit: 1024 * 1024,
    // No request may take longer than a share's upload may (SHARE_UPLOADS.deadlineMs, which shares.ts enforces to the
    // second), plus a margin: Node checks this only every 30 s. Fastify has no per-route form of it; every other route's
    // body is at most 1 MB.
    requestTimeout: SHARE_UPLOADS.deadlineMs + 60_000,
  });
  // A request's body must have arrived within BODY_DEADLINE_MS (gate round 2: a body sent a byte at a time held a
  // connection for the six minutes requestTimeout allows, and enough of them held the server). The timer runs until the
  // request has ended, whatever was answered meanwhile, and a reply sent before the body ended closes the connection
  // (round 3: an early 401 cleared it). A share's upload is spared it only once its token or session passed
  // (bodyDeadlineSpared, routes/inbox.ts): its own deadline and idle limit then hold (shares.ts SHARE_UPLOADS).
  const bodyDeadline = opts.bodyDeadlineMs ?? BODY_DEADLINE_MS;
  app.addHook('onRequest', (req, _reply, done) => {
    if (req.raw.complete) { done(); return; }
    const timer = setTimeout(() => { if (!req.raw.complete) req.raw.socket.destroy(); }, bodyDeadline);
    timer.unref();
    BODY_TIMERS.set(req.raw, timer);
    req.raw.once('end', () => clearTimeout(timer));
    req.raw.once('close', () => clearTimeout(timer));
    done();
  });
  app.addHook('onSend', async (req, reply) => {
    if (!req.raw.complete && !SPARED.has(req.raw)) void reply.header('connection', 'close');
  });
  // An idea's name kept apart from another person's private one carries a mark nobody may see (knowledge/private-ideas.ts).
  app.addHook('onSend', async (_req, _reply, payload) => (typeof payload === 'string' && payload.includes(MARK) ? unmark(payload) : payload));
  app.addHook('onResponse', async (req) => {
    // Answered, the body still coming: nothing more is read from this connection.
    if (!req.raw.complete && !SPARED.has(req.raw)) req.raw.socket.destroy();
  });
  // Every response: no framing, no sniffing, no referrer, scripts and styles from Philobiblos only, nothing from the network
  // on page render (ADR 0003, ADR 0009).
  app.addHook('onSend', async (_req, reply) => {
    void reply.header('X-Content-Type-Options', 'nosniff');
    void reply.header('Referrer-Policy', 'no-referrer');
    void reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    void reply.header('Cross-Origin-Opener-Policy', 'same-origin');
  });
  const apiRoutes: BuiltApp['apiRoutes'] = [];
  app.addHook('onRoute', (r) => {
    if (!r.url.startsWith('/api/')) return;
    for (const m of [r.method].flat()) if (m !== 'HEAD') apiRoutes.push({ method: m, url: r.url });
  });
  await app.register(fastifyMultipart, { limits: { ...SHARE_LIMITS, ...opts.shareLimits } });
  await app.register(fastifyCookie);
  // Per client (net/proxy.ts clientKey: the forwarded address only from PHILOBIBLOS_TRUSTED_PROXY, an IPv6 address by its
  // /64), never Fastify's req.ip: each address its own budget, and a forged X-Forwarded-For from anywhere else is ignored.
  await app.register(fastifyRateLimit, { global: false, keyGenerator: (req) => clientKey(cfg.trustedProxy, req.socket.remoteAddress, req.headers['x-forwarded-for']) });
  const webauthn = opts.webauthn ?? simpleWebAuthn(cfg);
  // The one HTTP client (ADR 0009) for the book jobs: the manifest's hosts, and the price hosts of the bookshop
  // connectors enabled at the moment of each request (none otherwise). The AI's calls have their own clients, one
  // host each (ai/model.ts): Ollama's, or Claude's after the opt-in. Web Push has its own too (push/push.ts).
  // Open Library only while an admin leaves it on (books/book-data.ts), asked again at each request too.
  const rules = () => egressRules({ ollamaUrl: cfg.ollamaUrl, shopHosts: shopHosts(enabledConnectors(db, connectors)), openLibrary: openLibraryOn(db) });
  const egress = createEgress({ rules, enabled: cfg.egress, ...opts.egress });
  // Imports ask Open Library through the same client, in the background, one request at a time (books/imports.ts).
  const imports = new ImportLookups(db, opts.imports?.egress ?? egress, { on: () => cfg.egress && openLibraryOn(db), sleep: opts.imports?.sleep });
  app.addHook('onReady', async () => { void imports.kick(); });
  app.addHook('onClose', async () => imports.close());
  const challenges = new Challenges();
  // XOAUTH2 for the mailbox (mail/oauth.ts): its own token client, which reaches the OAuth client's endpoints only.
  const mailOAuth = new MailOAuth(db, cfg, opts.mailOAuth);
  // Shares' files through the media worker; anything left from before a restart is picked up at once.
  // The AI reads a share once the media worker is done with it (ai/jobs.ts), each provider through its own client.
  const ai = new AiJobs(db, cfg, opts.ai);
  // Free sentences the AI reads (ai/sentences.ts): any still waiting from before a restart are read once ready.
  const sentenceAi = new SentenceAi(db, cfg, opts.ai);
  app.addHook('onReady', async () => { void sentenceAi.kick(); });
  const shares = new ShareProcessor(db, { dataDir: cfg.dataDir, workDir: cfg.workDir, media: opts.media, retryMs: opts.shareRetryMs, after: () => { void ai.kickShares(); } });
  app.addHook('onClose', async () => shares.close());
  // Waiting requests lapse after 7 days (household/waiting-rows.ts): each read of the waiting people lapses old ones,
  // and this hourly sweep the ones nobody reads.
  // Join codes asked for more than 30 minutes ago go too (household/join-code.ts), with their addresses.
  const sweep = setInterval(() => {
    try { lapseWaiting(db); } catch { /* the next sweep tries again */ }
    try { pruneCodes(db); } catch { /* the next sweep tries again */ }
  }, 3_600_000);
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));
  app.addHook('onReady', async () => { void shares.kick(); });
  await app.register(async (api) => {
    const push = opts.push ?? pushClient(cfg);
    // Someone new waits to join: the admins are told (push/push.ts joinNotifier; the Inbox shows it too).
    const joined = joinNotifier(db, cfg, push);
    api.addHook('onRequest', authHook(cfg, db, { joined }));
    await authRoutes(api, cfg, db, webauthn, challenges, joined);
    await peopleRoutes(api, cfg, db, peopleNotifier(db, cfg, push));
    await joinRoutes(api, cfg, db, webauthn, challenges, { joined, floorMs: opts.joinFloorMs, surroundings: opts.surroundings ?? readSurroundings(), linkKeys: opts.joinLinkKeys, mail: codeMail(cfg, opts.sendCode) });
    await libraryRoutes(api, cfg, db, connectors);
    await backlogRoutes(api, cfg, db);
    await monthRoutes(api, cfg, db, connectors);
    await connectorRoutes(api, cfg, db, connectors);
    await mailRoutes(api, mailOAuth);
    await knowledgeRoutes(api, cfg, db);
    await sentenceRoutes(api, cfg, db, sentenceAi);
    await themeRoutes(api, cfg, db);
    await importRoutes(api, cfg, db, imports);
    await stubRoutes(api, cfg);
    await inboxRoutes(api, cfg, db, shares);
    await pushRoutes(api, cfg, db, push);
    await jobRoutes(api, cfg, db, { egress, connectors, shares, ai, push, ...opts.jobs, mail: { token: () => mailOAuth.accessToken(), ...opts.jobs?.mail } });
  }, { prefix: '/api' });
  if (cfg.webDir && existsSync(cfg.webDir)) {
    await app.register(fastifyStatic, { root: cfg.webDir });
    // The PWA's share target is the service worker's (public/sw.js): a share that reaches the server here came before
    // the worker was installed. Nothing of it is read; the share screen says to open Philobiblos once and share again.
    app.post('/share-target', async (_req, reply) => reply.code(303).header('location', '/share?offline=1').send());
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') ? reply.code(404).send({ error: 'not found' }) : reply.sendFile('index.html')));
  }
  return { app, apiRoutes, egress, imports };
}
