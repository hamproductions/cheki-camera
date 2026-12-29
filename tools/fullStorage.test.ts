import { beforeEach, expect, test } from "bun:test";
import { censorOf, DEFAULT_SETTINGS, type Photo, renderKey, type Settings } from "../src/types";

const disk = new Map<string, Photo>();
let full = false;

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
              get: (id: string) => after(() => disk.get(id)),
              delete: (id: string) => after(() => disk.delete(id)),
              put: (photo: Photo) => after(() => {
                if (full) transaction.error = new DOMException("full", "QuotaExceededError");
                else disk.set(photo.id, photo);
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

const { store } = await import("../src/store");

const file = (text: string) => new Blob([text]);
const photo = (id: string): Photo => ({ id, createdAt: 1, original: file("original"), thumb: file("thumb"), settings: DEFAULT_SETTINGS, formatChosen: true, analyses: {}, plain: null, output: file("crop"), signature: null, renderedKey: renderKey(DEFAULT_SETTINGS), error: "" });
const cropped = ({ settings }: Photo) => {
  const turned: Settings = { ...settings, turns: 1 };
  return { settings: turned, output: file("turned crop"), renderedKey: renderKey(turned) };
};
const hideFaces = ({ renderedKey }: Photo) => ({ censor: { mask: file("mask"), style: "pixelate", strength: 1, key: renderedKey } as Photo["censor"], censorReview: false });

const cropWithFullStorage = async (id: string) => {
  await store.add(photo(id));
  await store.draft(id);
  await store.update(id, cropped);
  full = true;
  await expect(store.commit(id)).rejects.toThrow("full");
  full = false;
};

beforeEach(() => { full = false; });

test("a crop that could not be stored is undone on the screen too", async () => {
  await cropWithFullStorage("undone");
  expect(store.get("undone")!.settings.turns).toBe(0);
  expect(store.saved("undone")).toBe(store.get("undone")!);
  expect(disk.get("undone")).toBe(store.get("undone")!);
});

test("faces hidden after a failed crop are hidden in what gets saved", async () => {
  await cropWithFullStorage("hidden");
  await store.update("hidden", hideFaces);
  for (const version of [store.get("hidden"), store.saved("hidden"), disk.get("hidden")]) expect(censorOf(version!)).toBeTruthy();
});

test("the next crop is stored again", async () => {
  await cropWithFullStorage("again");
  await store.draft("again");
  await store.update("again", cropped);
  expect(store.saved("again")!.settings.turns).toBe(0);
  await store.commit("again");
  expect(store.saved("again")!.settings.turns).toBe(1);
  expect(disk.get("again")!.settings.turns).toBe(1);
});

test("cancelling after prints were extracted keeps the stored version", async () => {
  await store.add(photo("extracted"));
  await store.draft("extracted");
  await store.expand("extracted", (current) => [{ ...current, extracted: true }]);
  await store.discard("extracted");
  expect(store.get("extracted")).toBe(disk.get("extracted")!);
});

test("who waits for the store never gets the version from before Done", async () => {
  await store.add(photo("closing"));
  await store.draft("closing");
  await store.update("closing", cropped);
  const closing = store.commit("closing");
  expect(store.saved("closing")!.settings.turns).toBe(0);
  await store.settled();
  expect(store.saved("closing")).toBe(store.get("closing")!);
  expect(store.saved("closing")!.settings.turns).toBe(1);
  await closing;
});
