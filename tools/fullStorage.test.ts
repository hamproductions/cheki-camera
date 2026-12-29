import { beforeEach, expect, test } from "bun:test";
import type { Photo } from "../src/types";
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

const turnOnce = ({ settings }: Photo) => ({ settings: { ...settings, turns: settings.turns + 1 } });

test("a change shows before it is written, and quick ones add up", async () => {
  await store.add(photo("quick"));
  const writing = [store.update("quick", turnOnce), store.update("quick", turnOnce)];
  expect(store.get("quick")!.settings.turns).toBe(2);
  expect(disk.get("quick")!.settings.turns).toBe(0);
  await Promise.all(writing);
  expect(store.get("quick")!.settings.turns).toBe(2);
  expect(disk.get("quick")!.settings.turns).toBe(2);
});

test("only the change that could not be written is taken back", async () => {
  await store.add(photo("half"));
  storage.full = true;
  const first = store.update("half", turnOnce);
  await expect(first).rejects.toThrow("full");
  storage.full = false;
  await store.update("half", { formatChosen: false });
  expect(store.get("half")!.settings.turns).toBe(0);
  expect(disk.get("half")!.formatChosen).toBe(false);
});

test("a change made while an earlier one fails stays", async () => {
  await store.add(photo("later"));
  storage.full = true;
  const first = store.update("later", turnOnce), second = store.update("later", { formatChosen: false });
  await expect(first).rejects.toThrow("full");
  storage.full = false;
  await second;
  expect(store.get("later")!.settings.turns).toBe(0);
  expect(store.get("later")!.formatChosen).toBe(false);
  expect(disk.get("later")!.formatChosen).toBe(false);
});

test("new photos are there at once, and one that can't be stored goes again", async () => {
  const [kept] = store.addAll([photo("kept")]);
  expect(store.get("kept")).toBeTruthy();
  await kept;
  storage.full = true;
  const [lost] = store.addAll([photo("lost")]);
  expect(store.get("lost")).toBeTruthy();
  await expect(lost).rejects.toThrow("full");
  expect(store.get("lost")).toBeUndefined();
  expect(disk.has("lost")).toBe(false);
});

test("a photo deleted while its changes wait stays deleted", async () => {
  await store.add(photo("gone"));
  const writing = store.update("gone", turnOnce), removing = store.remove("gone");
  expect(store.get("gone")).toBeUndefined();
  await Promise.all([writing, removing]);
  expect(disk.has("gone")).toBe(false);
  expect(store.get("gone")).toBeUndefined();
});
