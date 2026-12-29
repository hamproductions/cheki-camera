type Packed = { packedFile: ArrayBuffer; type: string; name?: string; lastModified?: number };

/** Private windows of Safari refuse to store files, but take their bytes. */
let bytesOnly = false;

/** The browser forgets everything when this window closes. */
export const isPrivate = () => bytesOnly;

const isPacked = (value: object): value is Packed => "packedFile" in value;
const isPlain = (value: object) => Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype;

async function pack(value: unknown): Promise<unknown> {
  if (value instanceof Blob) {
    const file = value instanceof File && { name: value.name, lastModified: value.lastModified };
    return { packedFile: await value.arrayBuffer(), type: value.type, ...file } satisfies Packed;
  }
  if (!value || typeof value !== "object" || !isPlain(value)) return value;
  if (Array.isArray(value)) return Promise.all(value.map(pack));
  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, part]) => [key, await pack(part)])));
}

function unpack(value: unknown): unknown {
  if (!value || typeof value !== "object" || !isPlain(value)) return value;
  if (Array.isArray(value)) return value.map(unpack);
  if (!isPacked(value)) return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, unpack(part)]));
  bytesOnly = true;
  const { packedFile, type, name, lastModified } = value;
  return name === undefined ? new Blob([packedFile], { type }) : new File([packedFile], name, { type, lastModified });
}

/** A stored record with its files as files again. */
export const restored = <T>(record: T) => unpack(record) as T;

export const isFull = (error: unknown) => error instanceof DOMException && error.name === "QuotaExceededError";

/** The browser takes neither files nor their bytes. */
export class StorageRefused extends Error {}

const CHECK = "cheki-camera-check";

/** Whether this browser stores files at all, tried with one byte. A write can also fail once for other reasons, such as a lost connection. */
const takesFiles = () => new Promise<boolean>((resolve, reject) => {
  const request = indexedDB.open(CHECK, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(CHECK);
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result;
    const settle = (taken: boolean) => {
      db.close();
      indexedDB.deleteDatabase(CHECK);
      resolve(taken);
    };
    try {
      const transaction = db.transaction(CHECK, "readwrite");
      transaction.objectStore(CHECK).put(new Blob(["1"]), "file");
      transaction.oncomplete = () => settle(true);
      transaction.onabort = () => settle(false);
    } catch {
      settle(false);
    }
  };
});

/** Hands `store` the records in a form this browser takes, and tries once more after a failure. A browser that refuses files gets bytes from then on. */
export async function storing<T, R>(records: T[], store: (rows: T[]) => Promise<R>): Promise<R> {
  const packed = async () => await pack(records) as T[];
  if (bytesOnly) return store(await packed());
  try {
    return await store(records);
  } catch (error) {
    if (isFull(error)) throw error;
    console.warn("Could not store, trying again", error);
    if (await takesFiles().catch(() => true)) return store(records);
    const rows = await packed();
    const result = await store(rows).catch((again) => {
      throw isFull(again) ? again : new StorageRefused("This browser stores no photos.");
    });
    bytesOnly = true;
    return result;
  }
}
