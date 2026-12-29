import type { Photo } from "../src/types";
import { censorOf, DEFAULT_SETTINGS, renderKey, type Settings } from "../src/types";

export const disk = new Map<string, Photo>();
export const storage = { full: false };

/** A real database hands out copies, never the object that was stored. */
const copy = (value: any): any => value instanceof Blob ? new Blob([value], { type: value.type })
  : Array.isArray(value) ? value.map(copy)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, part]) => [key, copy(part)])) : value;

/** Just enough of the browser's database for one table that can be full. */
Object.assign(globalThis, {
  indexedDB: {
    open: () => {
      const opening: any = {};
      setTimeout(() => {
        opening.result = {
          transaction: () => {
            const transaction: any = { error: null };
            const after = (run: () => unknown) => {
              const request: any = {};
              setTimeout(() => {
                request.result = run();
                request.onsuccess?.();
                setTimeout(() => transaction.error ? transaction.onabort?.() : transaction.oncomplete?.());
              });
              return request;
            };
            transaction.objectStore = () => ({
              get: (id: string) => after(() => copy(disk.get(id))),
              delete: (id: string) => after(() => disk.delete(id)),
              put: (photo: Photo) => after(() => {
                if (storage.full) transaction.error = new DOMException("full", "QuotaExceededError");
                else disk.set(photo.id, copy(photo));
              })
            });
            return transaction;
          }
        };
        opening.onsuccess();
      });
      return opening;
    }
  }
});

export const file = (text: string) => new Blob([text]);
export const photo = (id: string): Photo => ({ id, createdAt: 1, original: file("original"), thumb: file("thumb"), settings: DEFAULT_SETTINGS, formatChosen: true, analyses: {}, plain: null, output: file("crop"), signature: null, renderedKey: renderKey(DEFAULT_SETTINGS), error: "" });
export const cropped = ({ settings }: Photo) => {
  const turned: Settings = { ...settings, turns: 1 };
  return { settings: turned, output: file("turned crop"), renderedKey: renderKey(turned) };
};
export const hideFaces = ({ renderedKey }: Photo) => ({ censor: { mask: file("mask"), style: "pixelate", strength: 1, key: renderedKey } as Photo["censor"], censorReview: false });
export const censored = (version?: Photo) => !!version && !!censorOf(version);
