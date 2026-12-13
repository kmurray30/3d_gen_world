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
/** How long to wait for the device store to open or answer: on some Safari / iOS versions it never does, and
 *  nothing would ever be sculpted. Past this, models are sculpted directly and not kept. */
const IDB_TIMEOUT_MS = 1500;
/** Off once the store failed or hung: every later model is sculpted directly. */
let persistent = !import.meta.env.DEV && typeof indexedDB !== 'undefined';
let dbp: Promise<IDBDatabase | null> | null = null;

/** `p`, or `fallback` if it has not settled within `ms` (then `onTimeout` runs once). */
function within<T>(p: Promise<T>, ms: number, fallback: T, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      onTimeout();
      resolve(fallback);
    }, ms);
    p.then(
      (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** Stop using the device store for the rest of this worker's life. */
function giveUp(): void {
  persistent = false;
  dbp = Promise.resolve(null);
}

function openDb(): Promise<IDBDatabase | null> {
  if (!persistent) return Promise.resolve(null);
  if (dbp) return dbp;
  let late = false;
  const opening = new Promise<IDBDatabase | null>((resolve) => {
    const name = DB_PREFIX + scope.location.pathname.split('/').pop();
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        try {
          req.result.createObjectStore(STORE);
        } catch {
          /* the open then fails and resolves null below */
        }
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        // it answered after we stopped waiting: let it go
        if (late) {
          try {
            db.close();
          } catch {
            /* nothing to do */
          }
          return resolve(null);
        }
        resolve(db);
        // keep it bounded, and drop older builds' stores
        try {
          const count = db.transaction(STORE).objectStore(STORE).count();
          count.onsuccess = () => {
            try {
              if (count.result > MAX_MODELS) db.transaction(STORE, 'readwrite').objectStore(STORE).clear();
            } catch {
              /* full or closing: it is cleared another time */
            }
          };
        } catch {
          /* no store (an odd browser): loads and saves below fail quietly too */
        }
        try {
          void indexedDB
            .databases?.()
            .then((list) => {
              for (const d of list) if (d.name?.startsWith(DB_PREFIX) && d.name !== name) indexedDB.deleteDatabase(d.name);
            })
            .catch(() => undefined);
        } catch {
          /* not offered: old stores stay */
        }
      };
    } catch {
      resolve(null);
    }
  }).then((db) => {
    // failed to open (private mode, quota, blocked): stop trying, sculpt directly from now on
    if (!db) giveUp();
    return db;
  });
  dbp = within(opening, IDB_TIMEOUT_MS, null, () => {
    late = true;
    giveUp();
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
  const reading = new Promise<Sculpt | null>((resolve) => {
    try {
      const req = db.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as Sculpt | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  // a store that opened but never answers a read: stop asking it
  return within(reading, IDB_TIMEOUT_MS, null, giveUp);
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
    let s = db && persistent ? await load(db, store) : null;
    const cached = !!s;
    if (!s) {
      s = sculpt(fig, { detail });
      if (db && persistent) save(db, store, s);
    }
    scope.postMessage({ key, sculpt: s, ms: performance.now() - t0, cached }, [s.positions.buffer, s.normals.buffer, s.colors.buffer, s.skinIndex.buffer, s.skinWeight.buffer, s.indices.buffer]);
  } catch (err) {
    scope.postMessage({ key, error: String(err), ms: performance.now() - t0 });
  }
};
