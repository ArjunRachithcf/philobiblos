// The settings' old names (philobiblos#30): SHELF_* is read as PHILOBIBLOS_* for one release, with one warning that
// names the variables and never a value; PHILOBIBLOS_* wins when both are set; the image's defaults never win over a
// household's old name (its data would open somewhere else).
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IMAGE_DEFAULTS, LEGACY_NAMES_UNTIL, resetLegacyEnvWarning, resolveEnv } from '@philobiblos/contracts/env';
import { loadConfig } from '../src/config';
import { VERSION } from '../src/version';

afterEach(() => resetLegacyEnvWarning());

const SECRET = 'c2VjcmV0LXNlYWxpbmcta2V5LWZvci10aGUtdGVzdC0xMjM=';

describe('SHELF_* (until 0.2.0)', () => {
  it('an old name is read as the new one', () => {
    const cfg = loadConfig({ SHELF_MODE: 'standalone', SHELF_DATA_DIR: '/srv/old-data', SHELF_ORIGIN: 'https://books.example.org', SHELF_EGRESS: 'off', SHELF_SEALING_KEY: SECRET });
    expect(cfg).toMatchObject({ dataDir: '/srv/old-data', origin: 'https://books.example.org', rpId: 'books.example.org', egress: false, sealingKey: { value: SECRET } });
    expect(cfg.dbFile).toBe('/srv/old-data/shelf.sqlite');
  });

  it('homerslab mode starts on the old names as it did', () => {
    const cfg = loadConfig({ SHELF_MODE: 'homerslab', SHELF_ORIGIN: 'https://books.example.org', SHELF_EDGE_IDENTITY: 'homerslab-v1', SHELF_TRUSTED_PROXY: '10.0.0.2', SHELF_DATA_DIR: '/data' });
    expect(cfg).toMatchObject({ mode: 'homerslab', trustedProxy: [{ cidr: '10.0.0.2/32' }] });
  });

  it('the new name wins when both are set', () => {
    const cfg = loadConfig({ SHELF_DATA_DIR: '/srv/old', PHILOBIBLOS_DATA_DIR: '/srv/new', SHELF_ORIGIN: 'https://old.example.org', PHILOBIBLOS_ORIGIN: 'https://new.example.org' });
    expect(cfg).toMatchObject({ dataDir: '/srv/new', origin: 'https://new.example.org' });
  });

  it('warns once per process, naming the variables and never a value', () => {
    const said: string[] = [];
    const env = { SHELF_SEALING_KEY: SECRET, SHELF_IMAP_PASSWORD: 'hunter2-imap', PHILOBIBLOS_ORIGIN: 'https://x.example.org', SHELF_ORIGIN: 'https://y.example.org' };
    expect(resolveEnv(env, (m) => said.push(m))).toMatchObject({ PHILOBIBLOS_SEALING_KEY: SECRET, PHILOBIBLOS_IMAP_PASSWORD: 'hunter2-imap', PHILOBIBLOS_ORIGIN: 'https://x.example.org' });
    resolveEnv(env, (m) => said.push(m));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('SHELF_IMAP_PASSWORD, SHELF_SEALING_KEY');
    expect(said[0]).toMatch(/ignored SHELF_ORIGIN/);
    for (const v of Object.values(env)) expect(said[0]).not.toContain(v);
  });

  it('no old name, no warning', () => {
    const said: string[] = [];
    resolveEnv({ PHILOBIBLOS_DATA_DIR: '/data' }, (m) => said.push(m));
    expect(said).toEqual([]);
  });

  it('in the image, the defaults fill only what neither name sets', () => {
    expect(resolveEnv({ PHILOBIBLOS_IN_IMAGE: '1' }, () => {})).toMatchObject(IMAGE_DEFAULTS);
    const old = resolveEnv({ PHILOBIBLOS_IN_IMAGE: '1', SHELF_DATA_DIR: '/srv/old-data', SHELF_PORT: '9000' }, () => {});
    expect(old).toMatchObject({ PHILOBIBLOS_DATA_DIR: '/srv/old-data', PHILOBIBLOS_PORT: '9000', PHILOBIBLOS_KEYS_DIR: '/keys' });
    expect(loadConfig({ PHILOBIBLOS_IN_IMAGE: '1', SHELF_DATA_DIR: '/srv/old-data' })).toMatchObject({ dataDir: '/srv/old-data', host: '0.0.0.0', port: 8080, webDir: '/app/web' });
    // outside the image, no defaults of the image's
    expect(resolveEnv({}, () => {}).PHILOBIBLOS_DATA_DIR).toBeUndefined();
  });

  it('an empty new name is no value: the old database file still wins, never an in-memory database', () => {
    expect(loadConfig({ SHELF_DB_FILE: '/srv/d/shelf.sqlite', PHILOBIBLOS_DB_FILE: '' }).dbFile).toBe('/srv/d/shelf.sqlite');
    expect(() => loadConfig({ PHILOBIBLOS_DB_FILE: '' })).toThrow(/PHILOBIBLOS_DB_FILE is set but empty/);
  });

  it('an empty new name is no value: the old data folder still wins, never the working folder', () => {
    expect(loadConfig({ SHELF_DATA_DIR: '/srv/d', PHILOBIBLOS_DATA_DIR: '' })).toMatchObject({ dataDir: '/srv/d', dbFile: '/srv/d/shelf.sqlite' });
    expect(loadConfig({ SHELF_DATA_DIR: '/srv/d', PHILOBIBLOS_DATA_DIR: '', PHILOBIBLOS_IN_IMAGE: '1' }).dataDir).toBe('/srv/d');
    // in the image an empty one is the image's folder; outside it, refused
    expect(loadConfig({ PHILOBIBLOS_DATA_DIR: '', PHILOBIBLOS_IN_IMAGE: '1' })).toMatchObject({ dataDir: '/data', webDir: '/app/web' });
    expect(() => loadConfig({ PHILOBIBLOS_DATA_DIR: '' })).toThrow(/PHILOBIBLOS_DATA_DIR is set but empty/);
    expect(() => loadConfig({ PHILOBIBLOS_KEYS_DIR: '' })).toThrow(/PHILOBIBLOS_KEYS_DIR is set but empty/);
  });

  it('an empty new name is no value: the old sealing key is still the key, never a new one minted', () => {
    expect(loadConfig({ SHELF_SEALING_KEY: SECRET, PHILOBIBLOS_SEALING_KEY: '' }).sealingKey).toEqual({ value: SECRET });
    expect(loadConfig({ PHILOBIBLOS_MODE: 'homerslab', PHILOBIBLOS_ORIGIN: 'https://b.example.org', PHILOBIBLOS_EDGE_IDENTITY: 'homerslab-v1', PHILOBIBLOS_TRUSTED_PROXY: '10.0.0.2', SHELF_SEALING_KEY: SECRET, PHILOBIBLOS_SEALING_KEY: '' }).sealingKey).toEqual({ value: SECRET });
  });

  it('a value of white space only is no value either (philobiblos#33): the old name still wins, and alone it is refused', () => {
    for (const blank of [' ', '\t', ' \n ']) {
      expect(loadConfig({ SHELF_DATA_DIR: '/srv/d', PHILOBIBLOS_DATA_DIR: blank })).toMatchObject({ dataDir: '/srv/d', dbFile: '/srv/d/shelf.sqlite' });
      expect(loadConfig({ SHELF_DB_FILE: '/srv/d/shelf.sqlite', PHILOBIBLOS_DB_FILE: blank }).dbFile).toBe('/srv/d/shelf.sqlite');
      expect(loadConfig({ SHELF_SEALING_KEY: SECRET, PHILOBIBLOS_SEALING_KEY: blank }).sealingKey).toEqual({ value: SECRET });
      expect(loadConfig({ PHILOBIBLOS_DATA_DIR: blank, PHILOBIBLOS_IN_IMAGE: '1' }).dataDir).toBe('/data');
      for (const k of ['PHILOBIBLOS_DATA_DIR', 'PHILOBIBLOS_DB_FILE', 'PHILOBIBLOS_KEYS_DIR']) {
        expect(() => loadConfig({ [k]: blank }), `${k}=${JSON.stringify(blank)}`).toThrow(new RegExp(`${k} is set but empty`));
      }
      // A blank new name never wins over an old name of the same setting, whichever of its names each is: the old key file
      // and the old password file are the ones used, as the warning says.
      const said: string[] = [];
      resetLegacyEnvWarning();
      const env = resolveEnv({ PHILOBIBLOS_SEALING_KEY: blank, SHELF_SEALING_KEY_FILE: '/old/sealing.key', PHILOBIBLOS_IMAP_PASSWORD: blank, SHELF_IMAP_PASSWORD_FILE: '/old/imap.pass' }, (m) => said.push(m));
      expect(env).toMatchObject({ PHILOBIBLOS_SEALING_KEY_FILE: '/old/sealing.key', PHILOBIBLOS_IMAP_PASSWORD_FILE: '/old/imap.pass' });
      expect(env).not.toHaveProperty('PHILOBIBLOS_SEALING_KEY');
      expect(env).not.toHaveProperty('PHILOBIBLOS_IMAP_PASSWORD');
      expect(said[0]).toContain('read SHELF_IMAP_PASSWORD_FILE, SHELF_SEALING_KEY_FILE as');
      expect(said[0]).not.toContain('ignored');
      expect(loadConfig({ PHILOBIBLOS_SEALING_KEY: blank, SHELF_SEALING_KEY_FILE: '/old/sealing.key' }).sealingKey).toEqual({ file: '/old/sealing.key', create: false });
      // Two old names of one setting and a blank new one, in either order: the old ones are the setting, never a new
      // database or key.
      const dbNames = { PHILOBIBLOS_DB_FILE: blank, SHELF_DB_FILE: '/srv/d/x.sqlite', SHELF_DATA_DIR: '/srv/d' };
      const keyNames = { PHILOBIBLOS_SEALING_KEY_FILE: blank, SHELF_SEALING_KEY: SECRET, SHELF_SEALING_KEY_FILE: '/old/sealing.key' };
      for (const order of [(o: Record<string, string>) => o, (o: Record<string, string>) => Object.fromEntries(Object.entries(o).reverse())]) {
        expect(loadConfig(order(dbNames))).toMatchObject({ dataDir: '/srv/d', dbFile: '/srv/d/x.sqlite' });
        expect(loadConfig(order({ PHILOBIBLOS_DB_FILE: blank, SHELF_DATA_DIR: '/srv/d' }))).toMatchObject({ dataDir: '/srv/d', dbFile: '/srv/d/shelf.sqlite' });
        expect(loadConfig(order(keyNames)).sealingKey).toEqual({ value: SECRET });
        expect(loadConfig(order({ PHILOBIBLOS_SEALING_KEY: blank, PHILOBIBLOS_SEALING_KEY_FILE: blank, SHELF_SEALING_KEY_FILE: '/old/sealing.key' })).sealingKey).toEqual({ file: '/old/sealing.key', create: false });
      }
      // An old name of white space only is read from no more than an empty one.
      expect(resolveEnv({ SHELF_DATA_DIR: blank, PHILOBIBLOS_IN_IMAGE: '1' }, () => {}).PHILOBIBLOS_DATA_DIR).toBe('/data');
    }
  });

  it('an empty old name is no value either: nothing is read from it, and no warning', () => {
    const said: string[] = [];
    expect(resolveEnv({ SHELF_DATA_DIR: '', PHILOBIBLOS_IN_IMAGE: '1' }, (m) => said.push(m)).PHILOBIBLOS_DATA_DIR).toBe('/data');
    expect(said).toEqual([]);
  });

  it('one setting, one generation: a new name of a setting set, its other old names are ignored', () => {
    const said: string[] = [];
    const cfg = loadConfig({ SHELF_DB_FILE: '/srv/old/shelf.sqlite', PHILOBIBLOS_DATA_DIR: '/srv/new' });
    expect(cfg).toMatchObject({ dataDir: '/srv/new', dbFile: '/srv/new/shelf.sqlite' });
    resetLegacyEnvWarning();
    expect(resolveEnv({ SHELF_SEALING_KEY: SECRET, PHILOBIBLOS_SEALING_KEY_FILE: '/run/secrets/k' }, (m) => said.push(m)).PHILOBIBLOS_SEALING_KEY).toBeUndefined();
    expect(loadConfig({ SHELF_SEALING_KEY: SECRET, PHILOBIBLOS_SEALING_KEY_FILE: '/run/secrets/k' }).sealingKey).toEqual({ file: '/run/secrets/k', create: false });
    expect(said[0]).toMatch(/ignored SHELF_SEALING_KEY \(a PHILOBIBLOS_\* name of the same setting is set/);
    expect(resolveEnv({ SHELF_IMAP_PASSWORD: 'x-imap-pw', PHILOBIBLOS_IMAP_PASSWORD_FILE: '/run/secrets/p' }, () => {}).PHILOBIBLOS_IMAP_PASSWORD).toBeUndefined();
    // the other names of the setting, old, still count when no new one is set
    expect(loadConfig({ SHELF_DB_FILE: '/srv/old/x.sqlite', SHELF_DATA_DIR: '/srv/old' })).toMatchObject({ dataDir: '/srv/old', dbFile: '/srv/old/x.sqlite' });
  });

  it('the old names go in 0.2.0: this release still reads them, the next must not', () => {
    const manifest = /^version: (\S+)$/m.exec(readFileSync(new URL('../../../contracts/homerslab-app.yaml', import.meta.url), 'utf8'))![1]!;
    for (const v of [VERSION, manifest]) {
      expect(v.split('.').slice(0, 2).join('.'), `${v}: remove SHELF_*, the shelf_session cookie and the image's shelf command (philobiblos#30)`).toBe(LEGACY_NAMES_UNTIL);
    }
  });
});

describe('PHILOBIBLOS_KEYS_DIR beside an old sealing key (philobiblos#33)', () => {
  const OLD_KEY = { SHELF_SEALING_KEY: SECRET };
  const OLD_FILE = { SHELF_SEALING_KEY_FILE: '/old/sealing.key' };

  it.each([
    ['SHELF_SEALING_KEY', OLD_KEY, /PHILOBIBLOS_KEYS_DIR and SHELF_SEALING_KEY are both set: keep one/],
    ['SHELF_SEALING_KEY_FILE', OLD_FILE, /PHILOBIBLOS_KEYS_DIR and SHELF_SEALING_KEY_FILE are both set: keep one/],
    ['both old names', { ...OLD_KEY, ...OLD_FILE }, /PHILOBIBLOS_KEYS_DIR and SHELF_SEALING_KEY and SHELF_SEALING_KEY_FILE are both set/],
  ])('with %s: the start is refused, naming both, and no key is made', (_n, old, message) => {
    const keys = mkdtempSync(join(tmpdir(), 'philobiblos-keys-'));
    for (const env of [{ PHILOBIBLOS_KEYS_DIR: keys, ...old }, { ...old, PHILOBIBLOS_KEYS_DIR: keys }, { PHILOBIBLOS_KEYS_DIR: keys, ...old, PHILOBIBLOS_IN_IMAGE: '1' }]) {
      const said: string[] = [];
      expect(() => resolveEnv(env, (m) => said.push(m))).toThrow(message);
      expect(() => loadConfig(env)).toThrow(message);
      expect(said).toEqual([]);
    }
    expect(readdirSync(keys)).toEqual([]);
    // The message names the settings, never a value (SHELF_SEALING_KEY is the key itself).
    try { loadConfig({ PHILOBIBLOS_KEYS_DIR: keys, ...OLD_KEY }); } catch (e) {
      expect((e as Error).message).not.toContain(SECRET);
      expect((e as Error).message).not.toContain(keys);
    }
  });

  it('not refused when a new sealing key name is set too: the new key is the key, the old name ignored with the warning (review of #85)', () => {
    for (const fresh of [{ PHILOBIBLOS_SEALING_KEY_FILE: '/run/secrets/k' }, { PHILOBIBLOS_SEALING_KEY: SECRET }]) {
      for (const old of [OLD_KEY, OLD_FILE, { ...OLD_KEY, ...OLD_FILE }]) {
        const said: string[] = [];
        resetLegacyEnvWarning();
        const env = { PHILOBIBLOS_KEYS_DIR: '/keys', ...fresh, ...old };
        expect(resolveEnv(env, (m) => said.push(m))).not.toHaveProperty('PHILOBIBLOS_SEALING_KEY' in fresh ? 'PHILOBIBLOS_SEALING_KEY_FILE' : 'PHILOBIBLOS_SEALING_KEY');
        expect(said[0]).toMatch(/ignored SHELF_SEALING_KEY/);
        expect(loadConfig(env).sealingKey).toEqual('PHILOBIBLOS_SEALING_KEY' in fresh ? { value: SECRET } : { file: '/run/secrets/k', create: false });
      }
    }
    // A blank new name is no name: the old key would be read, so refused.
    expect(() => loadConfig({ PHILOBIBLOS_KEYS_DIR: '/keys', PHILOBIBLOS_SEALING_KEY_FILE: ' ', ...OLD_FILE })).toThrow(/keep one/);
  });

  it('a blank PHILOBIBLOS_KEYS_DIR or a blank old key is no value: nothing to refuse', () => {
    expect(loadConfig({ PHILOBIBLOS_KEYS_DIR: ' ', PHILOBIBLOS_IN_IMAGE: '1', ...OLD_FILE }).sealingKey).toEqual({ file: '/old/sealing.key', create: false });
    expect(loadConfig({ PHILOBIBLOS_KEYS_DIR: '/srv/keys', SHELF_SEALING_KEY: ' ', SHELF_SEALING_KEY_FILE: '' }).sealingKey).toEqual({ file: '/srv/keys/sealing.key', create: true });
  });

  it('what is not the household\'s choice never refuses: the image\'s /keys, SHELF_KEYS_DIR, and a second resolve', () => {
    // The image's default /keys beside an old key: the old key, as before.
    expect(loadConfig({ PHILOBIBLOS_IN_IMAGE: '1', ...OLD_FILE }).sealingKey).toEqual({ file: '/old/sealing.key', create: false });
    // The old folder's name with an old key: both old, the key wins as it always did.
    expect(loadConfig({ SHELF_KEYS_DIR: '/srv/keys', ...OLD_KEY }).sealingKey).toEqual({ value: SECRET });
    // The seed command resolves once and hands that to loadConfig, which resolves again: the output holds new names only.
    for (const raw of [{ PHILOBIBLOS_IN_IMAGE: '1', ...OLD_FILE }, { SHELF_KEYS_DIR: '/srv/keys', ...OLD_KEY }]) {
      const once = resolveEnv(raw, () => {});
      expect(Object.keys(once).filter((k) => k.startsWith('SHELF_'))).toEqual([]);
      expect(loadConfig(once).sealingKey).toEqual(loadConfig(raw).sealingKey);
    }
  });

  it('alone, each still works', () => {
    expect(loadConfig({ PHILOBIBLOS_KEYS_DIR: '/srv/keys' }).sealingKey).toEqual({ file: '/srv/keys/sealing.key', create: true });
    expect(loadConfig(OLD_FILE).sealingKey).toEqual({ file: '/old/sealing.key', create: false });
    expect(loadConfig(OLD_KEY).sealingKey).toEqual({ value: SECRET });
  });
});
