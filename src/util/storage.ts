/** Small persistent storage: JSON values in localStorage (settings, personalities) and an IndexedDB object store
 * for larger records (replays). Everything degrades to memory when storage is unavailable. */
const PREFIX = "puyosim2:";
const mem = new Map<string, string>();

function ls(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export const storage = {
  get<T>(key: string, fallback: T): T {
    try {
      const s = ls();
      const raw = s ? s.getItem(PREFIX + key) : mem.get(key) ?? null;
      return raw === null || raw === undefined ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    const raw = JSON.stringify(value);
    try {
      const s = ls();
      if (s) s.setItem(PREFIX + key, raw);
      else mem.set(key, raw);
    } catch {
      mem.set(key, raw);
    }
  },
  remove(key: string) {
    try {
      ls()?.removeItem(PREFIX + key);
    } catch {
      /* ignore */
    }
    mem.delete(key);
  },
};

// ---------------------------------------------------------------- IndexedDB records
const DB_NAME = "puyosim2";
const STORE = "replays";
let dbp: Promise<IDBDatabase | null> | null = null;
const memRecords = new Map<string, any>();

function db(): Promise<IDBDatabase | null> {
  if (!dbp) {
    dbp = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbp;
}

function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return db().then(
    (d) =>
      new Promise((resolve) => {
        if (!d) return resolve(null);
        const t = d.transaction(STORE, mode);
        const r = f(t.objectStore(STORE));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(null);
      }),
  );
}

export const records = {
  async put(key: string, value: any) {
    const ok = await tx("readwrite", (s) => s.put(value, key));
    if (ok === null) memRecords.set(key, value);
  },
  async get(key: string): Promise<any> {
    const v = await tx("readonly", (s) => s.get(key));
    return v ?? memRecords.get(key) ?? null;
  },
  async del(key: string) {
    await tx("readwrite", (s) => s.delete(key));
    memRecords.delete(key);
  },
  async keys(): Promise<string[]> {
    const k = await tx("readonly", (s) => s.getAllKeys());
    const out = new Set<string>([...((k as string[]) || []), ...memRecords.keys()]);
    return [...out];
  },
};
