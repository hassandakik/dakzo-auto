import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import * as SQLite from 'expo-sqlite';
import { fetch as expoFetch } from 'expo/fetch';
import { MobileController } from './mobile-controller.ts';
import type { MobileControllerOptions, MobilePreferences, MobileStoreFactory, MobileVault } from './mobile-controller.ts';
import { MobileApi, parseMobileCredential } from './mobile-api.ts';
import type { MobileCredential, MobileFetch } from './mobile-api.ts';
import { MobileApiError } from './errors.ts';
import { MobileLocalStore } from './storage/index.ts';
import type { SqliteDriver, SqlValue, StorageIdentity } from './storage/types.ts';

const secureOptions: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const preferencesKey = 'dakzo.mobile.preferences.v1';
const digest = (value: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value);
const credentialKey = async (origin: string) => 'dakzo.mobile.session.' + await digest(origin);
const identityDigest = (identity: StorageIdentity) => digest(JSON.stringify([identity.origin, identity.userId]));
const databaseName = async (identity: StorageIdentity) => 'dakzo-' + await identityDigest(identity) + '.db';
const databaseKeyName = async (identity: StorageIdentity) => 'dakzo.mobile.database.' + await identityDigest(identity);
const validKey = (key: string): boolean => /^[0-9a-f]{64}$/.test(key);
const decode = (raw: string): unknown => { try { return JSON.parse(raw); } catch { throw new MobileApiError('corrupt_local_data'); } };

export class NativeVault implements MobileVault {
  async readPreferences(): Promise<MobilePreferences> {
    const raw = await SecureStore.getItemAsync(preferencesKey, secureOptions);
    if (!raw) return { origin: null, locale: 'en' };
    const value = decode(raw) as Partial<MobilePreferences>;
    if (!value || typeof value !== 'object' || (value.origin !== null && typeof value.origin !== 'string') || !['en', 'ar', 'fr'].includes(value.locale ?? '')) throw new MobileApiError('corrupt_local_data');
    return { origin: value.origin ?? null, locale: value.locale! };
  }
  async savePreferences(value: MobilePreferences): Promise<void> { await SecureStore.setItemAsync(preferencesKey, JSON.stringify(value), secureOptions); }
  async readCredential(origin: string): Promise<MobileCredential | null> {
    const raw = await SecureStore.getItemAsync(await credentialKey(origin), secureOptions);
    return raw ? parseMobileCredential(decode(raw), origin) : null;
  }
  async saveCredential(credential: MobileCredential): Promise<void> {
    const value = parseMobileCredential(credential, credential.origin);
    await SecureStore.setItemAsync(await credentialKey(value.origin), JSON.stringify(value), secureOptions);
  }
  async removeCredential(origin: string): Promise<void> { await SecureStore.deleteItemAsync(await credentialKey(origin), secureOptions); }
}

async function openEncrypted(name: string, key: string): Promise<SQLite.SQLiteDatabase> {
  if (!validKey(key)) throw new MobileApiError('corrupt_local_data');
  const database = await SQLite.openDatabaseAsync(name, { useNewConnection: true });
  try {
    // SQLite ignores unknown PRAGMAs. Check the cipher capability before any schema/data write.
    const cipher = await database.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
    if (!cipher?.cipher_version) throw new MobileApiError('encrypted_storage_unavailable');
    await database.execAsync(`PRAGMA key = "x'${key}'";`);
    await database.getFirstAsync('SELECT count(*) AS count FROM sqlite_master');
    await database.execAsync('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;');
    return database;
  } catch (error) { await database.closeAsync(); throw error instanceof MobileApiError ? error : new MobileApiError('encrypted_storage_locked'); }
}

function sqliteDriver(database: SQLite.SQLiteDatabase): SqliteDriver {
  return {
    exec: sql => database.execAsync(sql),
    run: async (sql: string, params: readonly SqlValue[] = []) => { const result = await database.runAsync(sql, [...params]); return { changes: result.changes, lastInsertRowId: result.lastInsertRowId }; },
    all: <T extends Record<string, unknown>>(sql: string, params: readonly SqlValue[] = []) => database.getAllAsync<T>(sql, [...params]),
    close: () => database.closeAsync(),
  };
}

export class NativeStoreFactory implements MobileStoreFactory {
  async open(identity: StorageIdentity): Promise<MobileLocalStore> {
    const keyName = await databaseKeyName(identity);
    let key = await SecureStore.getItemAsync(keyName, secureOptions);
    if (!key) {
      key = Array.from(await Crypto.getRandomBytesAsync(32), value => value.toString(16).padStart(2, '0')).join('');
      await SecureStore.setItemAsync(keyName, key, secureOptions);
    }
    const database = await openEncrypted(await databaseName(identity), key);
    const store = new MobileLocalStore(identity, sqliteDriver(database), { randomUUID: () => Crypto.randomUUID() });
    try { await store.initialize(); return store; } catch (error) { await store.close(); throw error; }
  }
  async forget(identity: StorageIdentity): Promise<void> {
    await SQLite.deleteDatabaseAsync(await databaseName(identity));
    await SecureStore.deleteItemAsync(await databaseKeyName(identity), secureOptions);
  }
}

export const nativeFetch: MobileFetch = (url, options) => expoFetch(url, options);
export function createNativeController(options: Partial<MobileControllerOptions> = {}): MobileController {
  const allowDevelopmentHttp = options.allowDevelopmentHttp ?? __DEV__;
  return new MobileController({
    vault: new NativeVault(), stores: new NativeStoreFactory(),
    defaultOrigin: process.env.EXPO_PUBLIC_API_URL,
    apiFactory: origin => new MobileApi(origin, nativeFetch, undefined, allowDevelopmentHttp),
    ...options, allowDevelopmentHttp,
  });
}

/** CI calls this only inside its explicitly enabled native smoke application. */
export async function verifyNativeVaultAndCipher(): Promise<string[]> {
  if (process.env.EXPO_PUBLIC_NATIVE_SMOKE !== '1') throw new MobileApiError('native_smoke_disabled');
  const probeId = Crypto.randomUUID();
  const name = `dakzo-native-cipher-probe-${probeId}.db`; const vaultKey = `dakzo.mobile.smoke.vault-probe.${probeId}`;
  const key = Array.from(await Crypto.getRandomBytesAsync(32), value => value.toString(16).padStart(2, '0')).join('');
  const incorrectKey = key[0] === 'a' ? 'b' + key.slice(1) : 'a' + key.slice(1);
  let database: SQLite.SQLiteDatabase | null = null;
  let databaseMayExist = false; let completed = false;
  try {
    await SecureStore.setItemAsync(vaultKey, 'fictional-native-probe', secureOptions);
    if (await SecureStore.getItemAsync(vaultKey, secureOptions) !== 'fictional-native-probe') throw new MobileApiError('secure_store_probe_failed');
    await SecureStore.deleteItemAsync(vaultKey, secureOptions);
    if (await SecureStore.getItemAsync(vaultKey, secureOptions) !== null) throw new MobileApiError('secure_store_probe_failed');
    databaseMayExist = true;
    database = await openEncrypted(name, key);
    await database.execAsync('CREATE TABLE native_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL);');
    await database.runAsync('INSERT INTO native_probe (id, value) VALUES (?, ?)', [1, 'fictional-native-probe']);
    await database.closeAsync(); database = null;

    // Bypass the production error normalization: only SQLite's actual NOTADB read
    // result proves rejection. Opening, PRAGMA, IO, and closing failures must fail CI.
    database = await SQLite.openDatabaseAsync(name, { useNewConnection: true });
    const cipher = await database.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
    if (!cipher?.cipher_version) throw new MobileApiError('encrypted_storage_unavailable');
    await database.execAsync(`PRAGMA key = "x'${incorrectKey}'";`);
    let rejectedWrongKey = false;
    try { await database.getFirstAsync('SELECT count(*) AS count FROM sqlite_master'); }
    catch (error) {
      // Expo SQLite 58's iOS and Android native wrappers preserve this SQLite code.
      if (!(error instanceof Error) || !/\bError code 26:\s*file is not a database\b/i.test(error.message)) throw error;
      rejectedWrongKey = true;
    }
    if (!rejectedWrongKey) throw new MobileApiError('cipher_wrong_key_accepted');
    await database.closeAsync(); database = null;
    database = await openEncrypted(name, key);
    const row = await database.getFirstAsync<{ value: string }>('SELECT value FROM native_probe WHERE id = 1');
    if (row?.value !== 'fictional-native-probe') throw new MobileApiError('cipher_restart_failed');
    completed = true;
    return ['Native SecureStore write/read/delete', 'SQLCipher capability and wrong-key rejection', 'Encrypted database reopen retains its record'];
  } finally {
    let cleanupFailed = false;
    if (database) try { await database.closeAsync(); } catch { cleanupFailed = true; }
    try { await SecureStore.deleteItemAsync(vaultKey, secureOptions); } catch { cleanupFailed = true; }
    if (databaseMayExist) try { await SQLite.deleteDatabaseAsync(name); } catch { cleanupFailed = true; }
    // Preserve an original verification error, but never turn cleanup failure into a pass.
    if (completed && cleanupFailed) throw new MobileApiError('native_probe_cleanup_failed');
  }
}
