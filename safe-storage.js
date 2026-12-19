// Settings storage that never stops the app.
//
// Reading `window.localStorage` itself throws a SecurityError when the browser blocks site
// storage (cookies blocked for the site, some private modes, sandboxed frames), and setItem
// throws when storage is full. The game read saved settings in its constructor, so a blocked
// store meant the app never initialized at all: no Start button worked, nothing measured.
//
// This wrapper uses the real store when it can and keeps values in memory when it cannot, so
// a session always works; settings then simply last only until the page is closed.
export function createSafeStorage(getBacking = () => globalThis.localStorage) {
  const memory = new Map();
  let backing = null;
  try {
    backing = getBacking() || null;
    // Some browsers hand back an object whose every access throws. Probe once.
    if (backing) void backing.length;
  } catch {
    backing = null;
  }
  const attempt = (fn) => {
    if (!backing) return { ok: false };
    try { return { ok: true, value: fn(backing) }; } catch { return { ok: false }; }
  };
  const backingKeys = () => {
    const r = attempt((b) => Array.from({ length: b.length }, (_, i) => b.key(i)));
    return r.ok ? r.value.filter((k) => k != null) : [];
  };
  const allKeys = () => {
    const keys = backingKeys();
    for (const k of memory.keys()) if (!keys.includes(k)) keys.push(k);
    return keys;
  };

  return {
    /** True when values survive a reload. */
    get persistent() { return attempt((b) => b.length).ok; },
    get unsaved() { return memory.size > 0; },
    isStored(key) {
      const k = String(key);
      return !memory.has(k) && attempt((b) => b.getItem(k)).value != null;
    },
    getItem(key) {
      const k = String(key);
      // A value this session could not persist is still this session's value.
      if (memory.has(k)) return memory.get(k);
      const r = attempt((b) => b.getItem(k));
      return r.ok ? r.value : null;
    },
    setItem(key, value) {
      const k = String(key), v = String(value);
      if (attempt((b) => b.setItem(k, v)).ok) memory.delete(k);
      else memory.set(k, v);
    },
    removeItem(key) {
      const k = String(key);
      memory.delete(k);
      const result = attempt((b) => b.removeItem(k));
      if (!result.ok && backing) memory.set(k, null);
      return result.ok || !backing;
    },
    key(index) {
      return allKeys()[index] ?? null;
    },
    get length() {
      return allKeys().length;
    },
  };
}

// A shared-device session must never read or probe saved preferences.
// Decide before any controller (including auto-reconnect) is constructed.
export const isGuestSession = new URLSearchParams(globalThis.location?.search).get('guest') === '1';
export const safeStorage = isGuestSession ? createSafeStorage(() => null) : createSafeStorage();
