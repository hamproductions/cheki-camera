import { erase, read, readAll, revised, rewrite, write } from "./database";
import { files } from "./fileCache";
import { DEFAULT_SETTINGS, Photo } from "./types";

type Patch = Partial<Photo>;
/** `foreign`: another window stored the photo since. Runs once for the screen and once for the stored photo. */
type Change = Patch | ((photo: Photo, foreign: boolean) => Patch);

/** Extra frames are a convenience; they stop at half of what the browser allows, so photos always fit. */
const MAX_STORAGE = 0.5;

export const roomLeft = async (share = MAX_STORAGE) => {
  const { usage = 0, quota = 0 } = await navigator.storage?.estimate?.().catch(() => ({} as StorageEstimate)) ?? {};
  return !quota || usage / quota < share;
};

type Entry = {
  /** The photo as it was last written or read here. */
  stored: Photo;
  /** Changes that are on screen already and still have to be written, in order. */
  waiting: Change[];
  /** The photo without what an open editor did to it so far. */
  draft: Photo | null;
};

/** What the screen shows. Every change is here at once; writing follows, and what can't be written is taken back. */
let photos: Photo[] = [];
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

const byTime = (a: Photo, b: Photo) => a.createdAt - b.createdAt;

function publish(next: Photo[]) {
  photos = next;
  listeners.forEach((listener) => listener());
}

const show = (next: Photo) => publish(photos.map((photo) => photo.id === next.id ? next : photo));

/** Photos whose hidden faces came from another window and were not chosen again here since. A new crop only moves them. */
const hiddenElsewhere = new Set<string>();

function changed(photo: Photo, change: Change, foreign = false): Photo {
  const patch = typeof change === "function" ? change(photo, foreign) : change;
  if (!Object.keys(patch).length) return photo;
  const next = { ...photo, ...patch };
  if (next.censor?.mask !== photo.censor?.mask && !next.censor?.carried) hiddenElsewhere.delete(photo.id);
  return next;
}

/** A stored photo with everything this version of the app expects. */
const opened = (photo: Photo): Photo => ({ ...photo, settings: { ...DEFAULT_SETTINGS, ...photo.settings, upright: photo.settings.upright ?? !photo.settings.turns }, error: "" });

/** The photo this window knows, or the stored one when another window changed it since. */
function newest(known: Photo, stored: Photo): Photo {
  if (known.revision === stored.revision) return known;
  if (stored.censor) hiddenElsewhere.add(known.id);
  return { ...opened(stored), error: known.error };
}

const latestOf = ({ stored, waiting }: Entry) => waiting.reduce<Photo>((photo, change) => changed(photo, change), stored);

/** What an editor that is still open changed. */
const edits = (before: Photo, now: Photo) => Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== before[key as keyof Photo])) as Patch;

/** When both windows worked on a photo, faces hidden in the other one stay hidden as they are, and a new crop asks to check them. */
const besides = (edited: Patch): Change => (latest, foreign) => foreign && latest.censor && "output" in edited ? { ...edited, censor: latest.censor, censorReview: true } : edited;

/** Shows the photo as it follows from what is stored, what waits to be written and what an open editor changed. */
function rebuild(id: string, foreign = false) {
  const entry = entries.get(id), now = store.get(id);
  if (!entry || !now) return;
  const latest = latestOf(entry), edited = entry.draft && edits(entry.draft, now);
  if (entry.draft) entry.draft = latest;
  show(edited ? changed(latest, besides(edited), foreign) : latest);
}

function forget(id: string) {
  void files.drop(id);
  entries.delete(id);
  publish(photos.filter((photo) => photo.id !== id));
}

const GONE = "This photo is no longer available.";

const lines = new Map<string, Promise<void>>();

/** What is written about one photo happens in order. Different photos don't wait for each other. */
function inLine<T>(id: string, task: () => Promise<T>) {
  const result = (lines.get(id) ?? Promise.resolve()).then(task);
  const over = result.then(() => undefined, () => undefined);
  lines.set(id, over);
  void over.then(() => { if (lines.get(id) === over) lines.delete(id); });
  return result;
}

let adding: Promise<unknown> = Promise.resolve();

/** New photos bring their large originals, so they are written one at a time. */
function afterOthers<T>(task: () => Promise<T>) {
  const result = adding.then(task);
  adding = result.catch(() => undefined);
  return result;
}

/** Tells the other windows which photos were stored or deleted here. */
const windows = "BroadcastChannel" in globalThis ? new BroadcastChannel("cheki-camera.photos") : null;
const announce = (...ids: string[]) => windows?.postMessage(ids);

/** Takes over what another window stored or deleted. A photo with an open editor waits until that is closed. */
async function catchUp(id: string) {
  if (entries.get(id)?.draft) return;
  const stored = await read(id), entry = entries.get(id);
  if (!stored) return entry && forget(id);
  if (!entry) {
    const photo = opened(stored);
    entries.set(id, { stored: photo, waiting: [], draft: null });
    return publish([...photos, photo].sort(byTime));
  }
  if (entry.stored.revision === stored.revision) return;
  entry.stored = newest(entry.stored, stored);
  rebuild(id, true);
}

windows?.addEventListener("message", ({ data }: MessageEvent<string[]>) => {
  for (const id of data) void inLine(id, () => catchUp(id)).catch((error) => console.warn("Could not take over a change of another window", error));
});

/** Writes a change that is on screen already, or takes it back when that fails. */
function settle(id: string, entry: Entry, change: Change) {
  entry.waiting.push(change);
  return inLine(id, async () => {
    if (entries.get(id) !== entry) return;
    let foreign = false;
    const done = () => { entry.waiting = entry.waiting.filter((other) => other !== change); };
    try {
      const [stored] = await rewrite(entry.stored, (found) => {
        foreign = entry.stored.revision !== found.revision;
        return [changed(newest(entry.stored, found), change, foreign)];
      });
      done();
      if (entries.get(id) !== entry) return;
      if (!stored) return forget(id);
      entry.stored = stored;
      rebuild(id, foreign);
      announce(id);
    } catch (error) {
      done();
      rebuild(id);
      await catchUp(id).catch(() => undefined);
      throw error;
    }
  });
}

export const store = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  all: () => photos,
  get: (id: string) => photos.find((photo) => photo.id === id),
  /** Ends when everything asked of the store so far is written, for one photo or for all. */
  settled: async (id?: string) => { await (id ? lines.get(id) : Promise.all(lines.values())); },
  /** Whether something on screen is not written yet. */
  writing: () => lines.size > 0,
  /** The photo without the changes of an editor that is still open. */
  saved: (id: string) => entries.get(id)?.draft ?? store.get(id),
  load: async () => {
    const saved = (await readAll()).filter(({ id }) => !entries.has(id)).map(opened);
    for (const photo of saved) entries.set(photo.id, { stored: photo, waiting: [], draft: null });
    publish([...photos, ...saved].sort(byTime));
    await files.load(new Set(photos.filter((photo) => !photo.saved).map(({ id }) => id))).catch((error) => console.warn("Could not open the prepared files", error));
  },
  /** Shows new photos at once. Each promise ends when that photo is stored; one that can't be stored disappears again. */
  addAll: (added: Photo[]) => {
    const stored = added.map((photo) => {
      const entry: Entry = { stored: photo, waiting: [], draft: null };
      entries.set(photo.id, entry);
      return inLine(photo.id, () => afterOthers(async () => {
        if (entries.get(photo.id) !== entry) return;
        const record = revised(entry.stored);
        try {
          await write([record]);
        } catch (error) {
          if (entries.get(photo.id) === entry) forget(photo.id);
          throw error;
        }
        entry.stored = { ...entry.stored, revision: record.revision };
        rebuild(photo.id);
        announce(photo.id);
      }));
    });
    publish([...photos, ...added].sort(byTime));
    return stored;
  },
  add: (photo: Photo) => store.addAll([photo])[0],
  expand: (id: string, build: (photo: Photo) => Photo[]) => inLine(id, async () => {
    const entry = entries.get(id);
    if (!entry) throw new Error(GONE);
    const expanded = await rewrite(entry.stored, (found) => {
      const latest = newest(entry.stored, found), now = store.get(id);
      const built = build(entry.draft && now ? changed(latest, besides(edits(entry.draft, now)), latest !== entry.stored) : latest);
      if (!built.length || built[0].id !== id) throw new Error("The prints couldn't be cropped. Reload the app.");
      const ids = new Set(built.map((photo) => photo.id));
      if (ids.size !== built.length || photos.some((photo) => photo.id !== id && ids.has(photo.id))) throw new Error("The prints couldn't be cropped. Reload the app.");
      return built;
    });
    if (!expanded.length) {
      forget(id);
      throw new Error(GONE);
    }
    const [head, ...others] = expanded;
    entry.stored = head;
    if (entry.draft) entry.draft = head;
    for (const photo of others) entries.set(photo.id, { stored: photo, waiting: [], draft: null });
    publish(photos.flatMap((photo) => photo.id === id ? expanded : [photo]));
    rebuild(id);
    announce(...expanded.map((photo) => photo.id));
  }),
  /** Changes what the screen shows at once. While an editor is open, nothing is written before `commit`. */
  update: async (id: string, change: Change) => {
    const entry = entries.get(id), now = store.get(id);
    if (!entry || !now) return;
    const next = changed(now, change);
    if (next === now) return;
    show(next);
    if (!entry.draft) await settle(id, entry, change);
  },
  /** What an undo puts back. It never takes off what another window hid: that stays, and has to be checked. */
  goingBack: (to: Pick<Photo, "settings" | "formatChosen" | "signature" | "censor" | "censorReview">) => ({ id, censor }: Photo): Patch =>
    censor && censor.mask !== to.censor?.mask && hiddenElsewhere.has(id) ? { ...to, censor, censorReview: true } : to,
  /** Changes a photo for good, even while an editor is open that may still be cancelled. */
  keep: async (id: string, change: Change) => {
    const entry = entries.get(id), now = store.get(id);
    if (!entry || !now) return;
    const before = entry.draft ?? now, next = changed(before, change);
    if (next === before) return;
    const seen = entry.draft ? changed(now, change) : next;
    if (entry.draft) entry.draft = next;
    show(seen);
    await settle(id, entry, change);
  },
  /** Changes what this window shows without writing it. The next write takes it along. */
  note: (id: string, change: Change) => {
    const entry = entries.get(id), now = store.get(id);
    if (!entry || !now) return;
    if (!entry.draft) entry.stored = changed(entry.stored, change);
    show(changed(now, change));
  },
  drafting: (id: string) => !!entries.get(id)?.draft,
  draft: (id: string) => {
    const entry = entries.get(id), now = store.get(id);
    if (entry && now) entry.draft ??= now;
  },
  /** When the changes can't be stored, the photo goes back to its stored version, so that what is shown and what gets saved stay the same. */
  commit: async (id: string) => {
    const entry = entries.get(id), now = store.get(id);
    if (!entry?.draft || !now) return;
    const edited = edits(entry.draft, now);
    entry.draft = null;
    if (Object.keys(edited).length) await settle(id, entry, besides(edited));
    else await inLine(id, () => catchUp(id));
  },
  discard: async (id: string) => {
    const entry = entries.get(id);
    if (!entry?.draft) return;
    entry.draft = null;
    rebuild(id);
    await inLine(id, () => catchUp(id));
  },
  remove: async (id: string) => {
    const entry = entries.get(id), known = store.get(id);
    if (!entry || !known) return;
    entries.delete(id);
    publish(photos.filter((photo) => photo.id !== id));
    try {
      await inLine(id, () => erase(id));
    } catch (error) {
      if (!entries.has(id)) {
        entries.set(id, entry);
        publish([...photos, known].sort(byTime));
      }
      throw error;
    }
    void files.drop(id);
    announce(id);
  }
};
