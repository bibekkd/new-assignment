/**
 * A minimal synchronous key/value store.
 *
 * On web (react-native-web) the browser's `localStorage` is durable and
 * per-origin — that's our primary demo target, and what gives each `?client=`
 * namespace its own device-like storage.
 *
 * On native (Expo Go) or during any prerender pass there is no `localStorage`,
 * and touching it throws `ReferenceError: Property 'localStorage' doesn't exist`.
 * There we fall back to an in-memory Map so the app runs without crashing.
 *
 * Note: the in-memory fallback is NOT durable across an app restart on native.
 * True native durability would use AsyncStorage (async), which would make the
 * ClientStore load/persist async — listed as a "what's next" item in the README.
 */

const mem = new Map<string, string>();

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null;
  } catch {
    // Accessing the identifier itself can throw on some engines.
    return false;
  }
}

export const storage = {
  getItem(key: string): string | null {
    if (hasLocalStorage()) {
      try {
        return localStorage.getItem(key);
      } catch {
        /* fall through to memory */
      }
    }
    return mem.has(key) ? mem.get(key)! : null;
  },

  setItem(key: string, value: string): void {
    if (hasLocalStorage()) {
      try {
        localStorage.setItem(key, value);
        return;
      } catch {
        /* fall through to memory */
      }
    }
    mem.set(key, value);
  },
};
