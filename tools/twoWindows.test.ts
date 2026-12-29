import { beforeEach, expect, mock, test } from "bun:test";
import { censorNeedsReview, type Photo } from "../src/types";
import { censored, cropped, disk, file, hideFaces, photo, storage } from "./fakeDatabase";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (is: () => unknown) => {
  for (let i = 0; i < 800 && !is(); i++) await pause(5);
  expect(is()).toBeTruthy();
};

/** The locks and the stored texts that all windows of a browser share. */
const locks = new Set<string>(), texts = new Map<string, string>(), handed: string[] = [];
Object.assign(navigator, {
  locks: {
    request: async (name: string, _options: object, run: (lock: object | null) => unknown) => {
      await pause(1);
      if (locks.has(name)) return run(null);
      locks.add(name);
      await run({ name });
      locks.delete(name);
    },
    query: async () => ({ held: [...locks].map((name) => ({ name })) })
  }
});
const seen = new Set<(event: { key: string }) => void>();
const said = (key: string) => seen.forEach((listener) => listener({ key }));
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => texts.get(key) ?? null,
    setItem: (key: string, text: string) => { texts.set(key, text); setTimeout(said, 0, key); },
    removeItem: (key: string) => { texts.delete(key); setTimeout(said, 0, key); }
  },
  window: { addEventListener: (type: string, listener: (event: { key: string }) => void) => { if (type === "storage") seen.add(listener); } },
  document: { hidden: false, addEventListener: () => {} }
});
mock.module("../src/engine/client", () => ({ engine: { releaseSave: async () => {} } }));
mock.module("../src/queue", () => ({ queue: { busy: () => false, first: () => {}, run: async () => {} } }));
mock.module("../src/spare", () => ({ holdSpare: () => {} }));
mock.module("../src/handOver", () => ({ sharesToPhotos: () => false, handOver: async (files: { name: string }[]) => { handed.push(...files.map(({ name }) => name)); return "downloaded"; } }));
mock.module("../src/exporting", () => ({
  PhotoChanged: class extends Error {},
  ensureLarge: async () => {},
  isSaved: async () => false,
  looksKey: async () => "looks",
  markSaved: async () => {},
  withGrain: () => false,
  printFile: async ({ id }: Photo) => ({ blob: file(id), name: id, looks: "looks" })
}));

const another = (module: string, window = "second") => `../src/${module}?${window}`;
const { store } = await import("../src/store");
const second = (await import(another("store"))).store as typeof store;
const { saving } = await import("../src/saveMany");
const savingSecond = (await import(another("saveMany"))).saving as typeof saving;

const shared = async (id: string) => {
  await store.add(photo(id));
  await until(() => second.get(id));
};

beforeEach(() => {
  handed.length = 0;
  saving.forget();
  savingSecond.forget();
  texts.clear();
});

test("work in one window keeps the hidden faces of the other", async () => {
  await shared("hidden");
  await store.update("hidden", hideFaces);
  await second.update("hidden", { plain: file("before") });
  expect(censored(disk.get("hidden"))).toBe(true);
  expect(disk.get("hidden")!.plain).toBeTruthy();
  expect(censored(second.get("hidden"))).toBe(true);
});

test("a deleted photo stays deleted", async () => {
  await shared("deleted");
  await store.remove("deleted");
  await second.update("deleted", { plain: file("before") });
  expect(disk.has("deleted")).toBe(false);
  expect(second.get("deleted")).toBeUndefined();
});

test("a new crop in one window asks to check the faces hidden in the other", async () => {
  await shared("cropped");
  await second.draft("cropped");
  await second.update("cropped", cropped);
  await store.update("cropped", hideFaces);
  await second.commit("cropped");
  const stored = disk.get("cropped")!;
  expect(stored.settings.turns).toBe(1);
  expect(stored.censor).toBeTruthy();
  expect(censorNeedsReview(stored)).toBe(true);
  expect(second.saved("cropped")!.revision).toBe(stored.revision);
});

const hide = (faces: string, review = false) => (now: Photo) => ({ ...hideFaces(now), censor: { ...hideFaces(now).censor!, mask: file(faces) }, censorReview: review });
/** What a finished crop does with the censor it knows: it moves the marks and asks for a check. */
const cropWithCensor = async (one: typeof store, id: string) => {
  const { censor } = one.get(id)!;
  await one.update(id, (now) => ({ ...cropped(now), ...(censor && { censor: { ...censor, mask: censor.mask.slice(), key: cropped(now).renderedKey, carried: true }, censorReview: true }) }));
};
const hiddenFaces = (id: string) => disk.get(id)!.censor!.mask.text();

for (const [name, review] of [["checked", false], ["waiting for a check", true]] as const) test(`a new crop keeps every face the other window hid (photo ${name})`, async () => {
  const id = `both ${name}`;
  await shared(id);
  await store.update(id, hide("A", review));
  await until(() => second.get(id)!.censor);
  await second.draft(id);
  await store.update(id, hide("A and B"));
  await cropWithCensor(second, id);
  await second.commit(id);
  expect(await hiddenFaces(id)).toBe("A and B");
  expect(censorNeedsReview(disk.get(id)!)).toBe(true);
  expect(censorNeedsReview(second.get(id)!)).toBe(true);
});

test("undo in one window keeps the faces the other one hid, and asks to check them", async () => {
  await shared("undo");
  const { settings, formatChosen, signature, censor, censorReview } = second.get("undo")!, before = { settings, formatChosen, signature, censor, censorReview };
  await second.draft("undo");
  await store.update("undo", hide("A"));
  await cropWithCensor(second, "undo");
  await second.commit("undo");
  await second.update("undo", second.goingBack(before));
  expect(disk.get("undo")!.settings.turns).toBe(0);
  expect(await hiddenFaces("undo")).toBe("A");
  expect(censorNeedsReview(disk.get("undo")!)).toBe(true);
});

test("undoing all changes keeps the faces the other window hid, also after a crop moved their marks", async () => {
  await shared("all undone");
  const opened = { ...second.get("all undone")! };
  await store.update("all undone", hide("A"));
  await until(() => second.get("all undone")!.censor);
  await second.draft("all undone");
  await cropWithCensor(second, "all undone");
  await second.commit("all undone");
  const { settings, formatChosen, signature, censor, censorReview } = opened;
  await second.update("all undone", second.goingBack({ settings, formatChosen, signature, censor, censorReview }));
  expect(await hiddenFaces("all undone")).toBe("A");
  expect(censorNeedsReview(disk.get("all undone")!)).toBe(true);
});

test("undo takes off what this window hid itself", async () => {
  await store.add(photo("own"));
  const before = store.get("own")!;
  await store.update("own", hide("A"));
  await store.update("own", store.goingBack({ ...before, censor: null }));
  expect(disk.get("own")!.censor).toBeNull();
});

test("a crop that could not be stored still shows what the other window hid", async () => {
  await shared("failed");
  await second.draft("failed");
  await store.update("failed", hide("A"));
  await second.update("failed", cropped);
  storage.full = true;
  await expect(second.commit("failed")).rejects.toThrow("full");
  storage.full = false;
  expect(second.saved("failed")!.settings.turns).toBe(0);
  expect(censored(second.saved("failed"))).toBe(true);
});

test("a cancelled crop shows what the other window stored meanwhile", async () => {
  await shared("cancelled");
  await second.draft("cancelled");
  await second.update("cancelled", cropped);
  await store.update("cancelled", hideFaces);
  await pause(30);
  expect(censored(second.get("cancelled"))).toBe(false);
  await second.discard("cancelled");
  expect(second.get("cancelled")!.settings.turns).toBe(0);
  expect(censored(second.get("cancelled"))).toBe(true);
});

test("every window shows what the others stored and deleted", async () => {
  await shared("followed");
  await store.update("followed", hideFaces);
  await until(() => censored(second.get("followed")));
  await second.remove("followed");
  await until(() => !store.get("followed"));
});

test("extra frames that arrive while a crop is open stay after cancelling", async () => {
  await store.add(photo("frames"));
  await store.draft("frames");
  await store.update("frames", cropped);
  await store.keep("frames", { burst: [{ blob: file("frame"), area: [0, 0, 1, 1] }] });
  await store.discard("frames");
  expect(store.get("frames")!.burst).toHaveLength(1);
  expect(store.get("frames")!.settings.turns).toBe(0);
  expect(disk.get("frames")!.burst).toHaveLength(1);
});

test("while one window saves, a window opened meanwhile has nothing to continue", async () => {
  const ids = ["a", "b", "c"];
  for (const id of ids) await store.add(photo(id));
  saving.start(ids);
  await pause(40);
  const later: typeof saving = (await import(another("saveMany", "third"))).saving;
  await pause(20);
  expect(later.interrupted()).toBe(0);
  await later.resume();
  expect(later.state()).toBeNull();
  await until(() => saving.state()?.phase === "done");
  await pause(20);
  expect(later.interrupted()).toBe(0);
  expect(handed).toEqual(ids);
  expect(texts.size).toBe(0);
});

test("a run that was cut off goes on in one window only", async () => {
  const ids = ["d", "e"];
  for (const id of ids) await store.add(photo(id));
  localStorage.setItem("cheki-camera.saving", JSON.stringify([{ ids, again: false }]));
  await until(() => saving.interrupted() === 2 && savingSecond.interrupted() === 2);
  await Promise.all([saving.resume(), savingSecond.resume()]);
  await until(() => [saving, savingSecond].some((one) => one.state()?.phase === "done"));
  await pause(500);
  expect(handed).toEqual(ids);
  expect(saving.interrupted() + savingSecond.interrupted()).toBe(0);
});

test("two windows that save do not forget each other's photos", async () => {
  for (const id of ["f", "g", "h", "i"]) await store.add(photo(id));
  saving.start(["f", "g"]);
  savingSecond.start(["h", "i"]);
  await pause(20);
  const runs: { ids: string[] }[] = JSON.parse(texts.get("cheki-camera.saving")!);
  expect(runs).toHaveLength(2);
  await until(() => saving.state()?.phase === "done" && savingSecond.state()?.phase === "done");
  expect(handed.sort()).toEqual(["f", "g", "h", "i"]);
  expect(texts.size).toBe(0);
});
