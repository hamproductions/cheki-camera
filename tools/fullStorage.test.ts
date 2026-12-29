import { beforeEach, expect, test } from "bun:test";
import { censored, cropped, disk, hideFaces, photo, storage } from "./fakeDatabase";

const { store } = await import("../src/store");

const cropWithFullStorage = async (id: string) => {
  await store.add(photo(id));
  await store.draft(id);
  await store.update(id, cropped);
  storage.full = true;
  await expect(store.commit(id)).rejects.toThrow("full");
  storage.full = false;
};

beforeEach(() => { storage.full = false; });

test("a crop that could not be stored is undone on the screen too", async () => {
  await cropWithFullStorage("undone");
  expect(store.get("undone")!.settings.turns).toBe(0);
  expect(store.saved("undone")).toBe(store.get("undone")!);
  expect(disk.get("undone")!.settings).toEqual(store.get("undone")!.settings);
  expect(disk.get("undone")!.revision).toBe(store.get("undone")!.revision);
});

test("faces hidden after a failed crop are hidden in what gets saved", async () => {
  await cropWithFullStorage("hidden");
  await store.update("hidden", hideFaces);
  for (const version of [store.get("hidden"), store.saved("hidden"), disk.get("hidden")]) expect(censored(version)).toBe(true);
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
  expect(store.get("extracted")!.extracted).toBe(true);
  expect(disk.get("extracted")!.extracted).toBe(true);
});

test("what an editor changed counts as soon as it is closed, before it is written", async () => {
  await store.add(photo("closing"));
  await store.draft("closing");
  await store.update("closing", cropped);
  const closing = store.commit("closing");
  expect(store.saved("closing")!.settings.turns).toBe(1);
  expect(disk.get("closing")!.settings.turns).toBe(0);
  await store.settled("closing");
  expect(store.saved("closing")).toBe(store.get("closing")!);
  expect(disk.get("closing")!.settings.turns).toBe(1);
  await closing;
});
