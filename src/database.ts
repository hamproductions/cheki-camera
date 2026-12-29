import { files } from "./fileCache";
import { isFull, isPrivate, restored, storing } from "./storable";
import type { Photo } from "./types";

const DB_NAME = "cheki-camera";
const STORE = "photos";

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
    request.onblocked = () => reject(new Error("Close other Cheki Camera tabs, then reload."));
  }).catch((error) => {
    database = undefined;
    throw error;
  });
}

async function begin(mode: IDBTransactionMode) {
  try {
    return (await open()).transaction(STORE, mode);
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;
    database = undefined;
    return (await open()).transaction(STORE, mode);
  }
}

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const transaction = await begin(mode);
  return new Promise<T>((resolve, reject) => {
    const request = run(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? new Error("This device is out of space. Free up some space."));
  });
}

/** When the storage is full, the files made ahead of time make room first. */
async function withRoom<T>(task: () => Promise<T>) {
  try {
    return await task();
  } catch (error) {
    if (!isFull(error) || !await files.clear().catch(() => false)) throw error;
    return task();
  }
}

export const revised = (photo: Photo): Photo => ({ ...photo, revision: crypto.randomUUID() });

export const write = (records: Photo[]) => withRoom(() => storing(records, (rows) => transact("readwrite", (store) => rows.map((row) => store.put(row))[0])));
export const read = async (id: string) => {
  const found = await transact<Photo | undefined>("readonly", (records) => records.get(id));
  return found && restored(found);
};
export const erase = (id: string) => transact("readwrite", (records) => records.delete(id));

/** One record after the other, since those of a private window carry all their pictures with them. */
export async function readAll() {
  const transaction = await begin("readonly"), found: Photo[] = [];
  return new Promise<Photo[]>((resolve, reject) => {
    const request = transaction.objectStore(STORE).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      found.push(restored(cursor.value as Photo));
      cursor.continue();
    };
    transaction.oncomplete = () => resolve(found);
    transaction.onabort = () => reject(transaction.error ?? new Error("Could not read the photos"));
  });
}

/**
 * Writes what `build` makes of the stored photo, in a single step, so that another window can't write in between. Nothing
 * is written when the photo is gone. Turning files into bytes takes longer than a transaction lives, but the private
 * windows that need it share nothing with others, so there the photo as this window knows it is the stored one.
 */
export async function rewrite(known: Photo, build: (stored: Photo) => Photo[]) {
  if (isPrivate()) {
    const built = build(known).map(revised);
    await write(built);
    return built;
  }
  const put = async () => {
    const transaction = await begin("readwrite"), records = transaction.objectStore(STORE);
    let built: Photo[] = [], failure: unknown;
    await new Promise<void>((resolve, reject) => {
      const request = records.get(known.id);
      request.onsuccess = () => {
        try {
          if (request.result) built = build(request.result).map(revised);
          built.forEach((photo) => records.put(photo));
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error("This device is out of space. Free up some space."));
    });
    return built;
  };
  return withRoom(put).catch((error) => {
    if (isFull(error)) throw error;
    console.warn("Could not store, trying again", error);
    return withRoom(put);
  });
}
