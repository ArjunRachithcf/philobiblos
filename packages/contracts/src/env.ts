// The environment, read under the app's name (philobiblos#30). The app was called Shelf; its settings were SHELF_*.
// For one release (every 0.1.x; gone in 0.2.0, test/env.test.ts holds that date) a SHELF_* name is still read as its
// PHILOBIBLOS_* name, with one warning per process that names the old variables (never their values: some are secrets).
// When both are set, the PHILOBIBLOS_* one wins and the warning says the old one was ignored. An empty value (or one of
// white space only) is no value: it never hides an old name that is set, of the same name or another of its setting, nor
// an image default (an empty data folder or database file would open a new, empty database somewhere else). Such a blank
// new name is dropped before any old name is read: PHILOBIBLOS_DB_FILE=" " beside SHELF_DATA_DIR opens the old folder's
// database (SHELF_DB_FILE, if also set, names it), whatever the order of the names. And the names that set one thing
// together are one setting (SETTINGS below): once any new name of a setting is set, every old name of that setting is
// ignored, so old and new never mix (an old database file next to a new data folder).
//
// One mix is refused outright (philobiblos#33): PHILOBIBLOS_KEYS_DIR beside an old SHELF_SEALING_KEY or
// SHELF_SEALING_KEY_FILE that would be read (no new sealing key name set). The old key would still be the key, and the new folder would look like where it lives; once the
// old name went, standalone would make a fresh sealing.key in that folder and no sealed secret would open again. So the
// start stops and names both, and the household keeps one. The output carries the new names only (each old name is read
// into its new one, or ignored), so resolving it again finds nothing old to refuse or warn about.
//
// The image's own defaults (the folders, the address it listens on) are applied here, after the old names, and not
// with the Dockerfile's ENV: an ENV PHILOBIBLOS_DATA_DIR would win over a household's SHELF_DATA_DIR and open an empty
// database somewhere else, and data must never move silently.

export const ENV_PREFIX = 'PHILOBIBLOS_';
export const LEGACY_ENV_PREFIX = 'SHELF_';
/** The last version that still reads SHELF_* (and the shelf_session cookie, and the `shelf` command in the image). */
export const LEGACY_NAMES_UNTIL = '0.1';

/** Set by the Dockerfile only: the image's defaults below apply. */
export const IN_IMAGE = 'PHILOBIBLOS_IN_IMAGE';
export const IMAGE_DEFAULTS: Readonly<Record<string, string>> = {
  PHILOBIBLOS_HOST: '0.0.0.0',
  PHILOBIBLOS_PORT: '8080',
  PHILOBIBLOS_DATA_DIR: '/data',
  PHILOBIBLOS_KEYS_DIR: '/keys',
  PHILOBIBLOS_WORK_DIR: '/work',
  PHILOBIBLOS_WEB_DIR: '/app/web',
  PHILOBIBLOS_MIGRATIONS_DIR: '/app/drizzle',
  PHILOBIBLOS_BUILTIN_CONNECTORS_DIR: '/app/connectors',
  PHILOBIBLOS_PUBLIC_MAIL_DOMAINS_FILE: '/app/mail-providers/public-domains.txt',
};

/** The names that together say one thing (their suffixes): new ones of a setting set, old ones of it ignored. */
export const SETTINGS: readonly (readonly string[])[] = [
  ['DATA_DIR', 'DB_FILE'],
  ['SEALING_KEY', 'SEALING_KEY_FILE'],
  ['IMAP_PASSWORD', 'IMAP_PASSWORD_FILE'],
  ['SMTP_PASSWORD', 'SMTP_PASSWORD_FILE'],
];

type Env = Record<string, string | undefined>;
/** A value is set when it holds more than white space (philobiblos#33: " " next to an old name would open a folder named " "). */
const set = (v: string | undefined): v is string => v !== undefined && v.trim() !== '';
type Warn = (message: string) => void;

let warned = false;
const defaultWarn: Warn = (m) => process.emitWarning(m, { type: 'DeprecationWarning', code: 'PHILOBIBLOS_LEGACY_ENV' });

/**
 * A copy of `env` in which every SHELF_X is also PHILOBIBLOS_X (unless a new name of the same setting is set), then the
 * image's defaults for what is still unset or empty. The first call in a process that sees a SHELF_* name warns once; `warn` is for tests.
 */
export function resolveEnv(env: Env = process.env, warn: Warn = defaultWarn): Env {
  const keysDir = `${ENV_PREFIX}KEYS_DIR`;
  const oldKeys = ['SEALING_KEY', 'SEALING_KEY_FILE'].map((s) => LEGACY_ENV_PREFIX + s).filter((k) => set(env[k]));
  // Only when the old key would be the key: with a new PHILOBIBLOS_SEALING_KEY(_FILE) set, the old names are ignored (and
  // the warning says so), the new key is the key, and the folder makes nothing.
  const newKey = ['SEALING_KEY', 'SEALING_KEY_FILE'].some((s) => set(env[ENV_PREFIX + s]));
  if (set(env[keysDir]) && oldKeys.length && !newKey) {
    throw new Error(`${keysDir} and ${oldKeys.join(' and ')} are both set: keep one. The sealing key is the old one; `
      + `to keep it, leave out ${keysDir} (and rename ${oldKeys.join(', ')} to ${oldKeys.map((k) => ENV_PREFIX + k.slice(LEGACY_ENV_PREFIX.length)).join(', ')}); `
      + `to keep the folder, put that key there as sealing.key first, then leave out ${oldKeys.join(' and ')}. `
      + 'Nothing was started and no key was made (docs/security.md, "The rename from Shelf").');
  }
  const out: Env = { ...env };
  const read: string[] = [], ignored: string[] = [];
  const groupOf = (suffix: string) => SETTINGS.find((g) => g.includes(suffix)) ?? [suffix];
  const newSet = (suffix: string) => groupOf(suffix).some((s) => set(env[ENV_PREFIX + s]));
  const oldSet = (suffix: string) => groupOf(suffix).some((s) => set(env[LEGACY_ENV_PREFIX + s]));
  // First, before any old name is copied: a blank new name (empty, or white space only) of a setting an old name will
  // set goes, so it never wins over the old one where the setting is picked (an old key file beside
  // PHILOBIBLOS_SEALING_KEY=" "; philobiblos#33). Done apart, so the order of the names never matters.
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith(ENV_PREFIX) || set(v)) continue;
    const suffix = k.slice(ENV_PREFIX.length);
    if (oldSet(suffix) && !newSet(suffix)) delete out[k];
  }
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith(LEGACY_ENV_PREFIX) || !set(v)) continue;
    const suffix = k.slice(LEGACY_ENV_PREFIX.length);
    if (newSet(suffix)) ignored.push(k);
    else { out[ENV_PREFIX + suffix] = v; read.push(k); }
  }
  for (const k of Object.keys(out)) if (k.startsWith(LEGACY_ENV_PREFIX)) delete out[k];
  if (env[IN_IMAGE] === '1') for (const [k, v] of Object.entries(IMAGE_DEFAULTS)) if (!set(out[k])) out[k] = v;
  if ((read.length || ignored.length) && !warned) {
    warned = true;
    const parts = [
      read.length ? `read ${read.sort().join(', ')} as ${read.map((k) => ENV_PREFIX + k.slice(LEGACY_ENV_PREFIX.length)).join(', ')}` : '',
      ignored.length ? `ignored ${ignored.sort().join(', ')} (a ${ENV_PREFIX}* name of the same setting is set, and wins)` : '',
    ].filter(Boolean);
    warn(`Shelf is now Philobiblos: rename the SHELF_* settings to PHILOBIBLOS_* (${parts.join('; ')}). SHELF_* is read until version ${LEGACY_NAMES_UNTIL}.x only.`);
  }
  return out;
}

/** For tests: the next call warns again. */
export function resetLegacyEnvWarning(): void {
  warned = false;
}
