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

const isFull = (error: unknown) => error instanceof DOMException && error.name === "QuotaExceededError";

/** Hands `store` the records in a form this browser takes. The first refusal of a file switches to bytes for good. */
export async function storing<T, R>(records: T[], store: (rows: T[]) => Promise<R>): Promise<R> {
  const packed = async () => await pack(records) as T[];
  if (bytesOnly) return store(await packed());
  try {
    return await store(records);
  } catch (error) {
    if (isFull(error)) throw error;
    const rows = await packed();
    let result: R;
    try {
      result = await store(rows);
    } catch (again) {
      throw isFull(again) ? again : error;
    }
    console.warn("This browser stores no files, keeping their bytes instead", error);
    bytesOnly = true;
    return result;
  }
}
