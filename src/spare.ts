import { attention } from "./attention";
import { cameraUse } from "./cameraUse";
import { engine } from "./engine/client";
import { colorSpaceOf } from "./photoFile";
import { makePrint, queue } from "./queue";
import { findInk, inkDue } from "./signatures";
import { store } from "./store";
import { Photo, photoState } from "./types";
import { nav } from "./ui/nav";

const CHECK_MS = 1000;
/** Heavy work starts once the open photo was left alone for this long, so that it isn't begun and dropped with every swipe. */
const REST_MS = 1200;
/** With fewer cores the signature is looked for before the cleaning instead of beside it. */
const ENOUGH_CORES = 6;
const EDITORS = ["crop-view", "enhance-view", "signature-view", "censor-view"];

/** What is being done while nobody waits for anything. */
let own: { id: string; stop: AbortController; done: Promise<unknown> } | null = null;
let held = false;
/** Somebody now waits for what is being prepared, so it runs on although they are doing something. */
let kept = false;

/** An editor works on the stored crop, which must not be swapped under it. */
export const editing = () => EDITORS.includes(nav.screen());

const free = () => !held && !document.hidden && !cameraUse.open() && !queue.busy() && !queue.waiting() && !editing() && !document.querySelector("dialog[open]");
export const mayContinue = () => kept || free() && (!own || own.id === attention.viewed());
/** Ends with what is being done for this photo right now, if anything is. */
export const spareOn = (id: string) => own?.id === id ? own.done : null;
/** Gives up what is being done in spare time, as soon as somebody wants something else. */
export const stopSpare = () => own?.stop.abort();
const reconsider = () => { if (own && !mayContinue()) stopSpare(); };

export function keepSpare(on: boolean) {
  if (kept === on) return;
  kept = on;
  reconsider();
}

/** Keeps the engine free while photos are being saved. */
export function holdSpare(on: boolean) {
  held = on;
  reconsider();
}

let prepare: ((photo: Photo, signal: AbortSignal) => Promise<boolean>) | null = null;

/** Work for when nothing else is left to do for the open photo, repeated for as long as it finds something. */
export const whenSpare = (task: typeof prepare) => { prepare = task; };

/** Bursts that could not be merged or stored. They stay as they are and are averaged when the photo is saved. */
const unmerged = new Set<string>();

/** Turns a burst into a single lossless picture, since the frames fill the storage. */
async function merge({ id, original, burst, geometry }: Photo) {
  if (!burst || !geometry) return false;
  try {
    const negative = await engine.merge({ original, burst, geometry, colorSpace: await colorSpaceOf(original) });
    await store.keep(id, (now) => now.burst && String(now.geometry) === String(geometry) ? { burst: undefined, negative } : {});
  } catch (error) {
    unmerged.add(id);
    console.warn("Could not merge the extra frames", error);
  }
  return true;
}

/** The open photo gets its signature, its larger and cleaner picture and its file ahead of time. All others get them when they are opened or saved. */
async function work() {
  if (own) return reconsider();
  const photo = store.get(attention.viewed());
  if (!photo || photoState(photo) !== "ready" || !free()) return;
  if (inkDue(photo)) {
    const found = findInk(photo.id);
    if (navigator.hardwareConcurrency < ENOUGH_CORES) return void found.then(work);
  }
  if (!attention.resting(REST_MS)) return;
  const stop = new AbortController(), { signal } = stop;
  let over = () => {};
  own = { id: photo.id, stop, done: new Promise<void>((resolve) => { over = resolve; }) };
  let more = false;
  try {
    if (photo.upscaleDue) more = await makePrint(photo, undefined, { spare: true, signal });
    else if (photo.burst && !unmerged.has(photo.id)) more = await merge(photo);
    else more = !!await prepare?.(photo, signal);
  } finally {
    own = null;
    kept = false;
    over();
  }
  if (more) void work();
}

setInterval(work, CHECK_MS);
queue.whenEmpty(work);
store.subscribe(reconsider);
attention.subscribe(work);
document.addEventListener("visibilitychange", reconsider);
