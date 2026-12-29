import { files } from "./fileCache";
import { isPrivate, restored, storing } from "./storable";
import { DEFAULT_SETTINGS, Photo } from "./types";

type Change = Partial<Photo> | ((photo: Photo) => Partial<Photo>);

const DB_NAME = "cheki-camera";
const STORE = "photos";

/** Extra frames are a convenience; they stop at half of what the browser allows, so photos always fit. */
const MAX_STORAGE = 0.5;

export const roomLeft = async (share = MAX_STORAGE) => {
  const { usage = 0, quota = 0 } = await navigator.storage?.estimate?.().catch(() => ({} as StorageEstimate)) ?? {};
  return !quota || usage / quota < share;
};

let database: Promise<IDBDatabase> | undefined;
let photos: Photo[] = [];
let pending: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
const drafts = new Map<string, Photo>();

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
    transaction.onabort = () => reject(transaction.error ?? new Error("Storage write failed"));
  });
}

/** Writes photos. When the storage is full, the files made ahead of time make room first. */
const write = (records: Photo[]) => withRoom(() => storing(records, (rows) => transact("readwrite", (store) => rows.map((row) => store.put(row))[0])));

async function withRoom<T>(task: () => Promise<T>) {
  try {
    return await task();
  } catch (error) {
    const full = error instanceof DOMException && error.name === "QuotaExceededError";
    if (!full || !await files.clear().catch(() => false)) throw error;
    return task();
  }
}

/** One record after the other, since those of a private window carry all their pictures with them. */
async function readAll() {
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

/** Reads and writes one record in a single step. False when the photo is gone. */
async function amend(id: string, change: Change) {
  /** Turning files into bytes takes longer than a transaction lives, so another tab could write in between. Safari gives every private tab a store of its own. */
  if (isPrivate()) {
    const stored = await transact<Photo | undefined>("readonly", (store) => store.get(id));
    if (stored) await write([changed(restored(stored), change)]);
    return !!stored;
  }
  const put = async () => {
    const transaction = await begin("readwrite"), records = transaction.objectStore(STORE);
    let found = false;
    await new Promise<void>((resolve, reject) => {
      const request = records.get(id);
      request.onsuccess = () => {
        const stored = request.result as Photo | undefined;
        found = !!stored;
        if (stored) records.put(changed(stored, change));
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("Storage write failed"));
    });
    return found;
  };
  return withRoom(put);
}

function serialize(task: () => Promise<void> | void) {
  const result = pending.then(task);
  pending = result.catch(() => undefined);
  return result;
}

function publish(next: Photo[]) {
  photos = next;
  listeners.forEach((listener) => listener());
}

const changed = (photo: Photo, change: Change) => ({ ...photo, ...(typeof change === "function" ? change(photo) : change) });
const replaced = (updated: Photo) => photos.map((photo) => photo.id === updated.id ? updated : photo);

export const store = {
  subscribe: (listener: () => void) => { listeners.add(listener); },
  all: () => photos,
  get: (id: string) => photos.find((photo) => photo.id === id),
  /** Ends when everything asked of the store so far is written. Until then `saved` can still answer with the version from before an editor was closed. */
  settled: () => pending,
  /** The photo without the changes of an editor that is still open. */
  saved: (id: string) => drafts.get(id) ?? store.get(id),
  load: () => serialize(async () => {
    const saved = await readAll();
    publish(saved.map((photo) => ({ ...photo, settings: { ...DEFAULT_SETTINGS, ...photo.settings, upright: photo.settings.upright ?? !photo.settings.turns }, error: "" })).sort((a, b) => a.createdAt - b.createdAt));
    await files.load(new Set(saved.filter((photo) => !photo.saved).map(({ id }) => id))).catch((error) => console.warn("Could not open the prepared files", error));
  }),
  add: (photo: Photo) => serialize(async () => {
    await write([photo]);
    publish([...photos, photo]);
  }),
  expand: (id: string, build: (photo: Photo) => Photo[]) => serialize(async () => {
    const current = store.get(id);
    if (!current) throw new Error("This photo is no longer available.");
    const expanded = build(current);
    if (!expanded.length || expanded[0].id !== id) throw new Error("The original photo must be retained.");
    const ids = new Set(expanded.map((photo) => photo.id));
    if (ids.size !== expanded.length || photos.some((photo) => photo.id !== id && ids.has(photo.id))) throw new Error("Duplicate photo identifier.");
    await write(expanded);
    if (drafts.has(id)) drafts.set(id, expanded[0]);
    publish(photos.flatMap((photo) => photo.id === id ? expanded : [photo]));
  }),
  update: (id: string, change: Change) => serialize(async () => {
    const current = store.get(id);
    if (!current) return;
    const updated = changed(current, change);
    if (!drafts.has(id)) await write([updated]);
    publish(replaced(updated));
  }),
  /** Changes a photo for good, even while an editor is open that may still be cancelled. It starts from the stored record, so what another window changed meanwhile stays. */
  keep: (id: string, change: Change) => serialize(async () => {
    if (!await amend(id, change)) return;
    const draft = drafts.get(id), current = store.get(id);
    if (draft) drafts.set(id, changed(draft, change));
    if (current) publish(replaced(changed(current, change)));
  }),
  draft: (id: string) => serialize(() => {
    const current = store.get(id);
    if (current && !drafts.has(id)) drafts.set(id, current);
  }),
  /** When the changes can't be stored, the photo goes back to its stored version, so that what is shown and what gets saved stay the same. */
  commit: (id: string) => serialize(async () => {
    const stored = drafts.get(id), current = store.get(id);
    if (!stored || !current) return;
    try {
      await write([current]);
    } catch (error) {
      publish(replaced(stored));
      throw error;
    } finally {
      drafts.delete(id);
    }
  }),
  discard: (id: string) => serialize(() => {
    const committed = drafts.get(id);
    drafts.delete(id);
    if (committed) publish(replaced(committed));
  }),
  fail: (id: string, error: string, applies: (photo: Photo) => boolean = () => true) => serialize(() => {
    const current = store.get(id);
    if (current && applies(current)) publish(replaced({ ...current, error }));
  }),
  remove: (id: string) => serialize(async () => {
    await transact("readwrite", (s) => s.delete(id));
    void files.drop(id);
    drafts.delete(id);
    publish(photos.filter((photo) => photo.id !== id));
  })
};
