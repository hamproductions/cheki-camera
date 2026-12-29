import { files } from "./fileCache";
import { isFull, isPrivate, restored, storing } from "./storable";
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
    if (!isFull(error) || !await files.clear().catch(() => false)) throw error;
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

/**
 * Writes what `build` makes of the stored photo, in a single step, so that another window can't write in between. Nothing
 * is written when the photo is gone. Turning files into bytes takes longer than a transaction lives, but the private
 * windows that need it share nothing with others, so there the photo as this window knows it is the stored one.
 */
async function rewrite(known: Photo, build: (stored: Photo) => Photo[]) {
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
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error("Storage write failed"));
    });
    return built;
  };
  return withRoom(put).catch((error) => {
    if (isFull(error)) throw error;
    console.warn("Could not store, trying again", error);
    return withRoom(put);
  });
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

function changed(photo: Photo, change: Change): Photo {
  const next = { ...photo, ...(typeof change === "function" ? change(photo) : change) };
  if (next.censor?.mask !== photo.censor?.mask && !next.censor?.carried) hiddenElsewhere.delete(photo.id);
  return next;
}
const revised = (photo: Photo): Photo => ({ ...photo, revision: crypto.randomUUID() });
const replaced = (updated: Photo) => photos.map((photo) => photo.id === updated.id ? updated : photo);
/** A stored photo with everything this version of the app expects. */
const opened = (photo: Photo): Photo => ({ ...photo, settings: { ...DEFAULT_SETTINGS, ...photo.settings, upright: photo.settings.upright ?? !photo.settings.turns }, error: "" });
const byTime = (a: Photo, b: Photo) => a.createdAt - b.createdAt;

/** Photos whose hidden faces came from another window and were not chosen again here since. A new crop only moves them. */
const hiddenElsewhere = new Set<string>();

/** The photo this window knows, or the stored one when another window changed it since. */
function newest(known: Photo, stored: Photo): Photo {
  if (known.revision === stored.revision) return known;
  if (stored.censor) hiddenElsewhere.add(known.id);
  return { ...opened(stored), error: known.error };
}

/** What an editor that is still open changed. */
const edits = (before: Photo, now: Photo) => Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== before[key as keyof Photo])) as Partial<Photo>;

/**
 * The newest version of a photo together with the changes of an editor that is still open. When both windows worked on
 * it, faces hidden in the other one stay hidden as they are, and a new crop asks to check them.
 */
function shown(id: string, stored: Photo): Photo {
  const draft = drafts.get(id), current = store.get(id) ?? stored;
  if (!draft) return newest(current, stored);
  const latest = newest(draft, stored), edited = edits(draft, current), merged = { ...latest, ...edited };
  return latest !== draft && latest.censor && "output" in edited ? { ...merged, censor: latest.censor, censorReview: true } : merged;
}

function forget(id: string) {
  void files.drop(id);
  drafts.delete(id);
  publish(photos.filter((photo) => photo.id !== id));
}

const GONE = "This photo is no longer available.";

/** Tells the other windows which photos were stored or deleted here. */
const windows = "BroadcastChannel" in globalThis ? new BroadcastChannel("cheki-camera.photos") : null;
const announce = (...ids: string[]) => windows?.postMessage(ids);

/** Takes over what another window stored or deleted. A photo with an open editor waits until that is closed. */
async function catchUp(id: string) {
  if (drafts.has(id)) return;
  const known = store.get(id), stored = await transact<Photo | undefined>("readonly", (records) => records.get(id));
  if (!stored) return known && forget(id);
  if (!known) return publish([...photos, opened(restored(stored))].sort(byTime));
  if (known.revision !== stored.revision) publish(replaced(newest(known, restored(stored))));
}

windows?.addEventListener("message", ({ data }: MessageEvent<string[]>) => {
  for (const id of data) void serialize(() => catchUp(id)).catch((error) => console.warn("Could not take over a change of another window", error));
});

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
    publish(saved.map(opened).sort(byTime));
    await files.load(new Set(saved.filter((photo) => !photo.saved).map(({ id }) => id))).catch((error) => console.warn("Could not open the prepared files", error));
  }),
  add: (photo: Photo) => serialize(async () => {
    const added = revised(photo);
    await write([added]);
    publish([...photos, added]);
    announce(photo.id);
  }),
  expand: (id: string, build: (photo: Photo) => Photo[]) => serialize(async () => {
    const known = store.get(id);
    if (!known) throw new Error(GONE);
    const expanded = await rewrite(known, (stored) => {
      const built = build(shown(id, stored));
      if (!built.length || built[0].id !== id) throw new Error("The original photo must be retained.");
      const ids = new Set(built.map((photo) => photo.id));
      if (ids.size !== built.length || photos.some((photo) => photo.id !== id && ids.has(photo.id))) throw new Error("Duplicate photo identifier.");
      return built;
    });
    if (!expanded.length) {
      forget(id);
      throw new Error(GONE);
    }
    if (drafts.has(id)) drafts.set(id, expanded[0]);
    publish(photos.flatMap((photo) => photo.id === id ? expanded : [photo]));
    announce(...expanded.map((photo) => photo.id));
  }),
  update: (id: string, change: Change) => serialize(async () => {
    const current = store.get(id);
    if (!current) return;
    if (drafts.has(id)) return publish(replaced(changed(current, change)));
    const [updated] = await rewrite(current, (stored) => [changed(shown(id, stored), change)]);
    if (!updated) return forget(id);
    publish(replaced(updated));
    announce(id);
  }),
  /** What an undo puts back. It never takes off what another window hid: that stays, and has to be checked. */
  goingBack: (to: Pick<Photo, "settings" | "formatChosen" | "signature" | "censor" | "censorReview">) => ({ id, censor }: Photo): Partial<Photo> =>
    censor && censor.mask !== to.censor?.mask && hiddenElsewhere.has(id) ? { ...to, censor, censorReview: true } : to,
  /** Changes a photo for good, even while an editor is open that may still be cancelled. */
  keep: (id: string, change: Change) => serialize(async () => {
    const draft = drafts.get(id), known = draft ?? store.get(id);
    if (!known) return;
    let edited = known;
    const [kept] = await rewrite(known, (stored) => {
      edited = shown(id, stored);
      return [changed(newest(known, stored), change)];
    });
    if (!kept) return forget(id);
    if (draft) drafts.set(id, kept);
    publish(replaced(draft ? changed(edited, change) : kept));
    announce(id);
  }),
  draft: (id: string) => serialize(() => {
    const current = store.get(id);
    if (current && !drafts.has(id)) drafts.set(id, current);
  }),
  /** When the changes can't be stored, the photo goes back to its stored version, so that what is shown and what gets saved stay the same. */
  commit: (id: string) => serialize(async () => {
    const before = drafts.get(id);
    if (!before || !store.get(id)) return;
    try {
      const [stored] = await rewrite(before, (stored) => [shown(id, stored)]);
      drafts.delete(id);
      if (!stored) return forget(id);
      publish(replaced(stored));
      announce(id);
    } catch (error) {
      drafts.delete(id);
      publish(replaced(before));
      await catchUp(id).catch(() => undefined);
      throw error;
    }
  }),
  discard: (id: string) => serialize(async () => {
    const committed = drafts.get(id);
    drafts.delete(id);
    if (!committed) return;
    publish(replaced(committed));
    await catchUp(id);
  }),
  fail: (id: string, error: string, applies: (photo: Photo) => boolean = () => true) => serialize(() => {
    const current = store.get(id);
    if (current && applies(current)) publish(replaced({ ...current, error }));
  }),
  remove: (id: string) => serialize(async () => {
    await transact("readwrite", (s) => s.delete(id));
    forget(id);
    announce(id);
  })
};
