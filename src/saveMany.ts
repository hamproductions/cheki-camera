import { engine } from "./engine/client";
import { ensureLarge, isSaved, looksKey, markSaved, PhotoChanged, printFile, SavedPrint, withGrain } from "./exporting";
import { handOver, sharesToPhotos } from "./handOver";
import { queue } from "./queue";
import { holdSpare } from "./spare";
import { store } from "./store";
import { censorNeedsReview, Photo, photoState } from "./types";

const STORED = "cheki-camera.saving";
/** What one share sheet gets. More would have to be held in memory at once. */
const GROUP = { files: 30, bytes: 250e6 };
const DOWNLOAD_GAP_MS = 400;
const PENDING_MS = 300;

/** Why a photo was left out. */
type Reason = "check" | "failed";
export type Saving = {
  phase: "preparing" | "tap" | "saving" | "done";
  total: number;
  saved: number;
  /** Saved before, unchanged since, and therefore not saved again. */
  before: number;
  check: number;
  failed: number;
  reduced: number;
  /** Saved although the grain could not be removed, so they are not marked as saved. */
  rough: number;
  /** Too large for this device, and with grain on top. */
  coarse: number;
  prepared: number;
  group: number;
  /** Whether the share sheet is used, and how many files went which way. */
  sharing: boolean;
  shared: number;
  downloaded: number;
};

type Item = { id: string; looks: string } & SavedPrint;
/** Photos still to be saved. `again` also saves those that were saved before. */
type Run = { id: string; ids: string[]; again: boolean };
type Job = Run & { left: string[]; group: Item[]; handled: Set<string>; repeated: Set<string>; state: Saving; stopped: boolean };

let job: Job | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

const unfinished = ({ group, left }: Job) => [...group.map(({ id }) => id), ...left];

/** Runs of older versions have no `id`. */
function readRuns(): Run[] {
  try {
    return JSON.parse(localStorage.getItem(STORED) ?? "[]").map((run: Run) => ({ ...run, id: run.id ?? run.ids[0] }));
  } catch {
    return [];
  }
}

/** Writes down what of a run is still to be saved, so that it can go on after the browser cut it off. The runs of other windows stay as they are. */
function remember({ id, again }: Run, ids: string[]) {
  const runs = [...ids.length ? [{ id, ids, again }] : [], ...readRuns().filter((run) => run.id !== id)];
  try {
    if (runs.length) localStorage.setItem(STORED, JSON.stringify(runs));
    else localStorage.removeItem(STORED);
  } catch (error) {
    console.warn("Could not remember what is being saved", error);
  }
}

const lockOf = ({ id }: Run) => `${STORED}.${id}`;
const held = new Map<string, () => void>();

/** Shows other windows that this one works on a run, until it ends or the window is closed. False when another window has it. */
function claim(run: Run) {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    navigator.locks.request(lockOf(run), { ifAvailable: true }, (lock) => {
      resolve(!!lock);
      return lock && new Promise<void>((release) => held.set(run.id, release));
    }).catch((error) => {
      console.warn("Could not mark what is being saved", error);
      resolve(true);
    });
  });
}

function release({ id }: Run) {
  held.get(id)?.();
  held.delete(id);
}

/** Runs the browser cut off earlier and nobody has continued yet. */
let others: Run[] = [];

async function findOthers() {
  const runs = readRuns();
  const locks = runs.length ? await navigator.locks?.query().catch(() => null) : null;
  const busy = new Set(locks?.held?.map(({ name }) => name));
  others = runs.filter((run) => run.id !== job?.id && !busy.has(lockOf(run)));
  emit();
}

void findOthers();
/** Without locks nothing tells a run that goes on from one that was cut off, so then only the start of the app looks for them. */
if (navigator.locks) {
  window.addEventListener("storage", ({ key }) => { if (key === STORED) void findOthers(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void findOthers(); });
}

function change(own: Job, next: Partial<Saving>) {
  own.state = { ...own.state, ...next };
  if (own !== job) return;
  remember(own, unfinished(own));
  queue.first(own.state.phase === "done" ? [] : own.left);
  if (own.state.phase === "done") release(own);
  emit();
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const presentable = (photo: Photo) => photoState(photo) === "ready" && !censorNeedsReview(photo);

/** The photo as it was last confirmed, once it has finished processing. Changes in an open editor don't count. */
async function confirmed(id: string) {
  void queue.run();
  while (store.saved(id) && photoState(store.saved(id)!) === "pending" && (queue.busy() || store.drafting(id))) await pause(PENDING_MS);
  await ensureLarge(id);
  await store.settled(id);
  return store.saved(id);
}

async function prepare(own: Job, id: string): Promise<Item | Reason | "before" | "gone"> {
  const photo = await confirmed(id);
  if (!photo) return "gone";
  if (censorNeedsReview(photo) || photoState(photo) === "corners") return "check";
  if (photoState(photo) !== "ready") return "failed";
  try {
    if ((!own.repeated.has(id) || own.handled.has(id)) && await isSaved(photo)) return "before";
    return { id, ...await printFile(photo) };
  } catch (error) {
    if (error instanceof PhotoChanged) return prepare(own, id);
    console.warn("Could not make the file", error);
    return "failed";
  }
}

/** Only files that still show the photo as it is now may leave the app. A censor may have been added since they were made. */
async function current(own: Job, items: Item[]) {
  const good: Item[] = [], outdated: string[] = [];
  let gone = 0;
  await Promise.all(items.map(({ id }) => store.settled(id)));
  for (const item of items) {
    const photo = store.saved(item.id);
    if (!photo) gone++;
    else if (presentable(photo) && await looksKey(photo).catch(() => "") === item.looks) good.push(item);
    else outdated.push(item.id);
  }
  own.left.unshift(...outdated);
  if (gone || outdated.length) change(own, { total: own.state.total - gone, prepared: own.state.prepared - gone - outdated.length });
  return good;
}

async function finish(own: Job, items: Item[], way: "shared" | "downloaded") {
  for (const { id } of items) own.handled.add(id);
  for (const item of items) if (!withGrain(item)) await markSaved(item.id, item.looks).catch((error) => console.warn("Could not mark the photo as saved", error));
  change(own, { [way]: own.state[way] + items.length, saved: own.state.saved + items.length, reduced: own.state.reduced + items.filter((item) => item.reduced && !item.rough).length, coarse: own.state.coarse + items.filter((item) => item.reduced && item.rough).length, rough: own.state.rough + items.filter(withGrain).length });
}

/** Opens the share sheet for the files that are ready. Without a fresh tap it stays closed and the button asks for one. */
async function shareGroup(own: Job) {
  own.group = await current(own, own.group);
  if (own.stopped) return false;
  if (!own.group.length) return true;
  change(own, { phase: "saving", group: own.group.length });
  const handed = await handOver(own.group);
  if (handed === "closed" || handed === "tap") {
    change(own, { phase: "tap" });
    return false;
  }
  if (handed === "downloaded") change(own, { sharing: false });
  const done = own.group;
  own.group = [];
  await finish(own, done, handed);
  return true;
}

async function work(own: Job) {
  if (!await shareGroup(own)) return;
  change(own, { phase: "preparing" });
  while (own.left.length && !own.stopped) {
    const id = own.left[0], made = await prepare(own, id);
    if (own.stopped) return;
    own.left.shift();
    if (typeof made === "string") {
      const counted = own.handled.has(id);
      own.handled.add(id);
      change(own, made === "gone" || counted && made === "before" ? { total: own.state.total - 1 } : { [made]: own.state[made] + 1 });
      continue;
    }
    own.group.push(made);
    change(own, { prepared: own.state.prepared + 1 });
    if (!own.state.sharing) {
      const items = own.group = await current(own, own.group);
      if (!items.length) continue;
      await handOver(items, false);
      own.group = [];
      await finish(own, items, "downloaded");
      await pause(DOWNLOAD_GAP_MS);
      continue;
    }
    const full = own.group.length >= GROUP.files || own.group.reduce((sum, { blob }) => sum + blob.size, 0) >= GROUP.bytes;
    if ((full || !own.left.length) && !await shareGroup(own)) return;
    if (own.left.length) change(own, { phase: "preparing" });
  }
  if (own.stopped) return;
  if (own.group.length && !await shareGroup(own)) return;
  if (own.left.length) return work(own);
  change(own, { phase: "done" });
}

async function run(own: Job) {
  holdSpare(true);
  try {
    await work(own);
  } finally {
    if (own === job || !job) holdSpare(false);
    void engine.releaseSave();
  }
}

function begin({ id, ids, again }: Run) {
  const own: Job = job = { id, ids, again, left: ids.slice(), group: [], handled: new Set(), repeated: new Set(again ? ids : []), stopped: false, state: { phase: "preparing", total: ids.length, saved: 0, before: 0, check: 0, failed: 0, reduced: 0, rough: 0, coarse: 0, prepared: 0, group: 0, sharing: sharesToPhotos(), shared: 0, downloaded: 0 } };
  remember(own, ids);
  emit();
  void run(own);
}

function beginNew(ids: string[], again: boolean) {
  const run = { id: crypto.randomUUID(), ids, again };
  void claim(run);
  begin(run);
}

export const saving = {
  subscribe: (listener: () => void) => { listeners.add(listener); },
  state: () => job?.state ?? null,
  /** Saves these photos. A run that is still going takes them in, so that nothing it had left is lost. */
  start: (ids: string[]) => {
    if (!job || job.state.phase === "done") return beginNew(ids, false);
    const waiting = new Set(unfinished(job)), added = ids.filter((id) => !waiting.has(id));
    job.ids = [...new Set([...job.ids, ...added])];
    job.left.push(...added);
    change(job, { total: job.state.total + added.length });
  },
  /** Goes on after a tap: with the files that are ready, then with the rest. */
  proceed: () => { if (job?.state.phase === "tap") void run(job); },
  again: () => { if (job) beginNew(job.ids, true); },
  forget: () => {
    const dropped = job ?? others.shift();
    if (job) job.stopped = true;
    job = null;
    holdSpare(false);
    if (dropped) {
      remember(dropped, []);
      release(dropped);
    }
    emit();
  },
  /** How many photos of a run that was cut off are still to be saved. */
  interrupted: () => {
    others = others.map((run) => ({ ...run, ids: run.ids.filter((id) => store.get(id)) })).filter(({ ids }) => ids.length);
    return others[0]?.ids.length ?? 0;
  },
  /** Another window may have gone on with it in the meantime, so what is left is read once more. */
  resume: async () => {
    const [first] = others;
    if (first && await claim(first)) {
      const left = readRuns().find(({ id }) => id === first.id);
      if (left) begin(left);
      else release(first);
    }
    await findOthers();
  }
};
