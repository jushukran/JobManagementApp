import AsyncStorage from '@react-native-async-storage/async-storage';

/** Browsers have no keychain a page can use, so the session stays in the browser's own storage. */
export const sessionStorage = AsyncStorage;
