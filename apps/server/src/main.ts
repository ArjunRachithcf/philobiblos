import { chmodSync } from 'node:fs';
import { buildApp } from './app';
import { edgeHopProblem, readSurroundings } from './net/networks';
import { ensureSetupLink } from './auth/invites';
import { prepareDirs } from '@philobiblos/contracts/media';
import { loadConfig } from './config';
import { openDb } from './db/open';

// Nothing Philobiblos writes is for anyone but its own user (the media folder's files set their group bits themselves).
process.umask(0o077);
const cfg = loadConfig();
// Under HomersLab the edge is one address, and never loopback or the container's gateway (net/networks.ts).
const hop = cfg.mode === 'homerslab' ? edgeHopProblem(readSurroundings(), cfg.trustedProxy) : null;
if (hop) throw new Error(hop);
// The data folder is Philobiblos's alone (the database, the shares' files, the setup link): 0700, as keys/ is.
try { chmodSync(cfg.dataDir, 0o700); } catch { /* not ours to change (a mount owned by someone else): its owner sets it */ }
const db = openDb(cfg.dbFile); // creates and migrates the database
// The scheduler runs the monthly refresh on the household's day (jobs/schedule.ts).
const { app } = await buildApp(cfg, db, { logger: true, jobs: { schedule: {} } });
// The media worker's folder is the server's to make (in/ for the server, out/ for the worker): before the worker starts.
if (cfg.workDir) prepareDirs(cfg.workDir);
const setupFile = ensureSetupLink(db, cfg);
if (setupFile) app.log.warn(`Philobiblos needs its first admin: open the link in ${setupFile} (valid 24 hours, once)`);
await app.listen({ host: cfg.host, port: cfg.port });
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void app.close().then(() => process.exit(0)));
