import { restored, storing } from "./storable";

const DB_NAME = "cheki-camera-files";
const STORE = "files";

type Entry = { id: string; key: string; blob: Blob };

/** Changes when the app learns to make better files. The ones made before are dropped then. */
export const FILTER = "crisp2";

/** Names a stored crop that was cleaned the way the app does it now. Crops cleaned by an older version are due once more. */
export const crispKey = (renderedKey: string) => `${FILTER}|${renderedKey}`;

/** Which version of each photo has its file ready. The files themselves stay on disk. */
const ready = new Map<string, string>();
let database: Promise<IDBDatabase> | undefined;

function open() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    database = undefined;
    throw error;
  });
}

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const transaction = (await open()).transaction(STORE, mode);
  return new Promise<T>((resolve, reject) => {
    const request = run(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? new Error("This device is out of space. Free up some space."));
  });
}

/** Finished PNGs made ahead of time. All of them can be made again, so they live apart from the photos and go first when space runs out. */
export const files = {
  keyOf: (id: string) => ready.get(id),
  get: async (id: string, key: string) => {
    if (ready.get(id) !== key) return null;
    const entry = await transact<Entry | undefined>("readonly", (store) => store.get(id)).catch(() => undefined);
    return entry?.key === key ? restored(entry).blob : null;
  },
  put: async (entry: Entry) => {
    await storing([entry], ([row]) => transact("readwrite", (store) => store.put(row)));
    ready.set(entry.id, entry.key);
  },
  drop: async (id: string) => {
    if (!ready.delete(id)) return;
    await transact("readwrite", (store) => store.delete(id)).catch((error) => console.warn("Could not drop a prepared file", error));
  },
  /** True when there was something to give back. */
  clear: async () => {
    if (!ready.size) return false;
    ready.clear();
    await transact("readwrite", (store) => store.clear());
    return true;
  },
  /** Finds the files of the last visit and drops those nobody needs any more. */
  load: async (wanted: Set<string>) => {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      const request = transaction.objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const { id, key } = cursor.value as Entry;
        if (wanted.has(id) && key.endsWith(`|${FILTER}`)) ready.set(id, key);
        else cursor.delete();
        cursor.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  }
};
