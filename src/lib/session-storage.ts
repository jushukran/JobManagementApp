import AsyncStorage from '@react-native-async-storage/async-storage';
import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

// Where the Supabase session lives on phones. A session can pass the 2048 bytes a keychain entry is sure to hold, so (as
// Expo's and Supabase's docs do) the session is encrypted with AES-GCM in AsyncStorage and only the key is in the
// Keychain / Keystore. `sealed` = the encrypted copy; a value under the bare name is the plain copy older versions kept.

const KEY_NAME = 'session-key';
/** Not readable while the phone is locked, and never moved to another phone by a backup. */
const KEY_OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

const sealedName = (name: string) => `${name}.sealed`;

/** Sessions that couldn't be stored safely: kept until the app closes, then the user signs in again. Never written plainly. */
const unsaved = new Map<string, string>();
/** Names whose old plain copy has been dealt with in this run. */
const moved = new Map<string, Promise<void>>();
let encryptionKey: Promise<AESEncryptionKey | null> | null = null;

async function readKey() {
  const stored = await SecureStore.getItemAsync(KEY_NAME, KEY_OPTIONS);
  if (!stored) return null;
  try {
    return await AESEncryptionKey.import(stored, 'hex');
  } catch (e) {
    // Damaged for good: a new one is made at the next sign-in.
    console.error('[session] the stored key is unusable', e);
    return null;
  }
}

async function createKey() {
  const key = await AESEncryptionKey.generate();
  await SecureStore.setItemAsync(KEY_NAME, await key.encoded('hex'), KEY_OPTIONS);
  return key;
}

/** One key per phone, read once. A failure isn't remembered, so the next call tries again. */
async function getKey(create: boolean) {
  const attempt = (encryptionKey ?? Promise.resolve(null)).then(async (key) => key ?? (await readKey()) ?? (create ? createKey() : null));
  encryptionKey = attempt;
  try {
    return await attempt;
  } catch (e) {
    if (encryptionKey === attempt) encryptionKey = null;
    throw e;
  }
}

async function remove(name: string) {
  try {
    await AsyncStorage.removeItem(name);
  } catch (e) {
    console.error('[session] removing a stored copy failed', e);
  }
}

async function setItem(name: string, value: string) {
  try {
    const key = await getKey(true);
    if (!key) throw new Error('no key');
    const sealed = await aesEncryptAsync(new TextEncoder().encode(value), key);
    await AsyncStorage.setItem(sealedName(name), await sealed.combined('base64'));
    unsaved.delete(name);
  } catch (e) {
    console.error('[session] storing the session safely failed; signing in will be needed next time', e);
    unsaved.set(name, value);
    // An older session must not come back in place of this one.
    await remove(sealedName(name));
  }
}

/** Once: a session from a version that stored it plainly is encrypted, and the plain copy removed whatever happens. */
async function moveOldCopy(name: string) {
  let old: string | null = null;
  try {
    old = await AsyncStorage.getItem(name);
    if (old === null) return;
    if ((await AsyncStorage.getItem(sealedName(name))) === null) await setItem(name, old);
  } catch (e) {
    console.error('[session] moving the old session failed', e);
  }
  await remove(name);
}

function whenMoved(name: string) {
  let done = moved.get(name);
  if (!done) {
    done = moveOldCopy(name);
    moved.set(name, done);
  }
  return done;
}

export const sessionStorage = {
  /** Null (a normal sign-in) when there is no session or it can't be read. */
  async getItem(name: string): Promise<string | null> {
    await whenMoved(name);
    const kept = unsaved.get(name);
    if (kept !== undefined) return kept;
    try {
      const sealed = await AsyncStorage.getItem(sealedName(name));
      if (sealed === null) return null;
      const key = await getKey(false);
      // Restored from another phone's backup: the key stayed behind.
      if (!key) throw new Error('the key is missing');
      const bytes = await aesDecryptAsync(AESSealedData.fromCombined(sealed), key);
      return new TextDecoder().decode(bytes);
    } catch (e) {
      console.error('[session] reading the stored session failed; signing in is needed', e);
      return null;
    }
  },
  async setItem(name: string, value: string): Promise<void> {
    await whenMoved(name);
    await setItem(name, value);
  },
  async removeItem(name: string): Promise<void> {
    await whenMoved(name);
    unsaved.delete(name);
    await remove(sealedName(name));
  },
};
