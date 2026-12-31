// Checks src/lib/session-storage.ts (the phone version) with stand-ins for the phone's storage and keychain: moving an old
// session over, and what happens when either of them fails. Real encryption (Node's AES-GCM), made-up sessions.
// Usage: node scripts/test-session-storage.mts      Exit code 0 = all good.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';

const disk = new Map<string, string>();
const keychain = new Map<string, string>();
const fail = { diskRead: false, diskWrite: false, keyRead: false, keyWrite: false };
const refuse = (on: boolean, what: string) => {
  if (on) throw new Error(`made-up failure: ${what}`);
};

class Key {
  bytes: Buffer;
  constructor(bytes: Buffer) {
    this.bytes = bytes;
  }
  static generate = async () => new Key(randomBytes(32));
  static import = async (hex: string) => {
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('bad key');
    return new Key(Buffer.from(hex, 'hex'));
  };
  encoded = async () => this.bytes.toString('hex');
}

Object.assign(globalThis, {
  fakes: {
    AsyncStorage: {
      getItem: async (k: string) => (refuse(fail.diskRead, 'disk read'), disk.get(k) ?? null),
      setItem: async (k: string, v: string) => (refuse(fail.diskWrite, 'disk write'), void disk.set(k, v)),
      removeItem: async (k: string) => void disk.delete(k),
    },
    SecureStore: {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
      getItemAsync: async (k: string) => (refuse(fail.keyRead, 'key read'), keychain.get(k) ?? null),
      setItemAsync: async (k: string, v: string) => (refuse(fail.keyWrite, 'key write'), void keychain.set(k, v)),
    },
    Crypto: {
      AESEncryptionKey: Key,
      AESSealedData: { fromCombined: (s: string) => Buffer.from(s, 'base64') },
      aesEncryptAsync: async (plain: Uint8Array, key: Key) => {
        const iv = randomBytes(12);
        const c = createCipheriv('aes-256-gcm', key.bytes, iv);
        const all = Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
        return { combined: async () => all.toString('base64') };
      },
      aesDecryptAsync: async (all: Buffer, key: Key) => {
        const d = createDecipheriv('aes-256-gcm', key.bytes, all.subarray(0, 12));
        d.setAuthTag(all.subarray(-16));
        return new Uint8Array(Buffer.concat([d.update(all.subarray(12, -16)), d.final()]));
      },
    },
  },
});

const STAND_INS: Record<string, string> = {
  '@react-native-async-storage/async-storage': 'export default fakes.AsyncStorage;',
  'expo-secure-store': 'export const { WHEN_UNLOCKED_THIS_DEVICE_ONLY, getItemAsync, setItemAsync } = fakes.SecureStore;',
  'expo-crypto': 'export const { AESEncryptionKey, AESSealedData, aesEncryptAsync, aesDecryptAsync } = fakes.Crypto;',
};
registerHooks({
  resolve: (name, context, next) =>
    STAND_INS[name] ? { url: `data:text/javascript,${encodeURIComponent(STAND_INS[name])}`, shortCircuit: true } : next(name, context),
});

const NAME = 'sb-test-auth-token';
/** Longer than a keychain entry is sure to hold, with letters outside ASCII. */
const session = (who: string) => JSON.stringify({ who: `${who} Désirée`, filler: 'x'.repeat(4000) });

let run = 0;
/** The app starting again: memory is gone, the phone's storage stays. */
const start = async () =>
  (await import(`../src/lib/session-storage.ts?run=${++run}`)).sessionStorage as {
    getItem(k: string): Promise<string | null>;
    setItem(k: string, v: string): Promise<void>;
    removeItem(k: string): Promise<void>;
  };
const reset = () => {
  disk.clear();
  keychain.clear();
  for (const k of Object.keys(fail) as (keyof typeof fail)[]) fail[k] = false;
};

let logged: string[] = [];
console.error = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
// With the quotes: the encrypted copy is base64, which can hold the letters by chance but never a quote.
const plainOnDisk = () => [...disk].some(([k, v]) => k === NAME || v.includes('"who"'));

let s = await start();
await s.setItem(NAME, session('new'));
check((await s.getItem(NAME)) === session('new') && !plainOnDisk(), 'a session is kept, and not readable on the disk');
s = await start();
check((await s.getItem(NAME)) === session('new'), 'and is still there after a restart');
await s.removeItem(NAME);
check((await s.getItem(NAME)) === null && disk.size === 0, 'signing out leaves nothing on the disk');
check(logged.length === 0, 'none of this logs an error');

reset();
disk.set(NAME, session('old'));
s = await start();
const both = await Promise.all([s.getItem(NAME), s.getItem(NAME)]);
check(both.every((v) => v === session('old')) && !plainOnDisk(), 'someone already signed in stays signed in, and the plain copy is gone');
s = await start();
check((await s.getItem(NAME)) === session('old'), 'and is still signed in after a restart');
disk.set(NAME, session('stale'));
s = await start();
check((await s.getItem(NAME)) === session('old') && !plainOnDisk(), 'a leftover plain copy is removed, not used');

for (const what of ['keyRead', 'keyWrite', 'diskWrite'] as const) {
  reset();
  logged = [];
  disk.set(NAME, session('old'));
  fail[what] = true;
  s = await start();
  check((await s.getItem(NAME)) === session('old') && disk.size === 0 && logged.length > 0,
    `${what} fails while moving: logged, nothing plain left, usable until the app closes`);
  s = await start();
  check((await s.getItem(NAME)) === null, `${what} fails while moving: next start is a normal sign-in`);
  await s.setItem(NAME, session('again'));
  check((await s.getItem(NAME)) === session('again') && !plainOnDisk(), `${what} still failing: signing in works, nothing plain is written`);
  fail[what] = false;
  await s.setItem(NAME, session('later'));
  s = await start();
  check((await s.getItem(NAME)) === session('later'), `${what} works again: kept from then on`);
}

for (const [what, damage] of [
  ['the key is missing', () => keychain.clear()],
  ['the key is damaged', () => keychain.forEach((_, k) => keychain.set(k, 'junk'))],
  ['the key is another one', () => keychain.forEach((_, k) => keychain.set(k, 'ab'.repeat(32)))],
  ['the stored session is damaged', () => disk.forEach((_, k) => disk.set(k, 'junk'))],
  ['the disk can\'t be read', () => (fail.diskRead = true)],
] as const) {
  reset();
  await (await start()).setItem(NAME, session('kept'));
  logged = [];
  damage();
  s = await start();
  check((await s.getItem(NAME)) === null && logged.length > 0, `${what}: logged, and a normal sign-in`);
  fail.diskRead = false;
  await s.setItem(NAME, session('fresh'));
  s = await start();
  check((await s.getItem(NAME)) === session('fresh'), `${what}: signing in again is kept`);
}
check(!logged.some((l) => l.includes('Désirée')), 'the log never holds a session');

console.log(failed ? `${failed} FAILED` : 'ALL SESSION STORAGE CHECKS PASSED');
process.exit(failed ? 1 : 0);
