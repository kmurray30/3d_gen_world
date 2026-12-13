/**
 * Sculpts figures off the main thread: a figure spec in, the model's typed arrays out (transferred, not copied).
 *
 * Models are also kept on the device (IndexedDB), keyed by the figure's whole spec and the detail asked for, in a
 * database named after this worker's own build (its file name carries a hash of its code, the sculptor included):
 * a second visit to the town loads what it sculpted the first time instead of sculpting it again, and a new build
 * starts afresh and clears out the old one's models.
 */
import type { Figure } from '../../../shared/figure/types';
import { sculpt, type Sculpt } from '../../../shared/figure/sculpt';

const scope = self as unknown as { onmessage: ((ev: MessageEvent<{ fig: Figure; detail?: number; id?: string }>) => void) | null; postMessage(m: unknown, transfer?: Transferable[]): void; location: Location };

const DB_PREFIX = 'pw-sculpt|';
const STORE = 'models';
/** Past this many models the store is emptied and filled again (a hundred MB or so at most). */
const MAX_MODELS = 1500;
const persistent = !import.meta.env.DEV && typeof indexedDB !== 'undefined';
let dbp: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (!persistent) return Promise.resolve(null);
  dbp ??= new Promise<IDBDatabase | null>((resolve) => {
    const name = DB_PREFIX + scope.location.pathname.split('/').pop();
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        resolve(db);
        // keep it bounded, and drop older builds' stores
        const count = db.transaction(STORE).objectStore(STORE).count();
        count.onsuccess = () => {
          if (count.result > MAX_MODELS) db.transaction(STORE, 'readwrite').objectStore(STORE).clear();
        };
        void indexedDB.databases?.().then((list) => {
          for (const d of list) if (d.name?.startsWith(DB_PREFIX) && d.name !== name) indexedDB.deleteDatabase(d.name);
        });
      };
    } catch {
      resolve(null);
    }
  });
  return dbp;
}

/** FNV-1a over the spec's JSON: any change to a figure (or a new catalog) makes a new key. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36) + text.length.toString(36);
}

function load(db: IDBDatabase, key: string): Promise<Sculpt | null> {
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as Sculpt | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function save(db: IDBDatabase, key: string, s: Sculpt): void {
  try {
    // put() copies the model at once, so its buffers can be handed over right after
    db.transaction(STORE, 'readwrite').objectStore(STORE).put(s, key);
  } catch {
    /* full or unavailable: nothing is kept, nothing breaks */
  }
}

scope.onmessage = async (ev) => {
  const { fig, detail, id } = ev.data;
  // the cache entry it fills: the model's key, or the key with "|far" for the coarse far-away version
  const key = id ?? fig.key;
  const t0 = performance.now();
  try {
    const db = await openDb();
    const store = `${detail ?? 1}|${hash(JSON.stringify(fig))}`;
    let s = db ? await load(db, store) : null;
    const cached = !!s;
    if (!s) {
      s = sculpt(fig, { detail });
      if (db) save(db, store, s);
    }
    scope.postMessage({ key, sculpt: s, ms: performance.now() - t0, cached }, [s.positions.buffer, s.normals.buffer, s.colors.buffer, s.skinIndex.buffer, s.skinWeight.buffer, s.indices.buffer]);
  } catch (err) {
    scope.postMessage({ key, error: String(err), ms: performance.now() - t0 });
  }
};
