import { carryCensor, sameGeometry } from "./censor/carry";
import { CANCELLED } from "./engine/background";
import { engine } from "./engine/client";
import type { Quad } from "./imaging/geometry";
import { colorSpaceOf, openRaw } from "./photoFile";
import { crispKey } from "./fileCache";
import { isPrivate, StorageRefused } from "./storable";
import { store } from "./store";
import { DEFAULT_SETTINGS, Format, Photo, photoState, ProcessResult, renderKey, signatureKey, signatureOf, Stage, StageProgress, Timings } from "./types";
import { failureMessage } from "./ui/modelCheck";
import { notify } from "./ui/dom";
import { nav } from "./ui/nav";

export type Progress = StageProgress & { photoId: string; done: number; total: number; phase: string };

const PHASES: Record<Stage, string> = {
  load: "Loading models",
  decode: "Opening photo",
  detect: "Finding print",
  crop: "Cropping",
  upscale: "Upscaling",
  denoise: "Reducing noise",
  balance: "White balance",
  sharpen: "Sharpening",
  beauty: "Smoothing skin",
  encode: "Encoding",
  save: "Saving"
};

let progress: Progress | null = null;
let timings: Timings = {};
let running = false;
let upscaling = false;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());
const nextPending = () => store.all().find((photo) => photoState(photo) === "pending");
const pendingCount = () => store.all().filter((photo) => photoState(photo) === "pending").length;

export const queue = {
  subscribe: (listener: () => void) => { listeners.add(listener); },
  progress: () => progress,
  timings: () => timings,
  busy: () => running,
  run: async () => {
    if (upscaling && nextPending()) engine.cancelBackground();
    if (running) return;
    running = true;
    let done = 0;
    try {
      for (let photo = nextPending(); photo; photo = nextPending()) {
        const total = done + pendingCount();
        const report = (next: StageProgress) => { progress = { ...next, photoId: photo!.id, done, total, phase: PHASES[next.stage] }; emit(); };
        report({ stage: "decode", fraction: 0 });
        await processOne(photo, report);
        done++;
      }
    } finally {
      running = false;
      progress = null;
      emit();
      void upscaleWhenIdle();
    }
  }
};

const UPSCALE_CHECK_MS = 3000;
const EDITORS = ["crop-view", "enhance-view", "signature-view", "censor-view"];

/** With cores to spare, prints are also prepared behind the open camera, once it has been open for a while without a new photo. */
const SPARE_CORES = 6, CAMERA_REST_MS = 5000;
let cameraUsed = -Infinity;
/** The camera was opened or its shutter pressed: background work rests. */
export const useCamera = () => { cameraUsed = performance.now(); };
export const cameraOpen = () => !!document.querySelector<HTMLVideoElement>("#video")?.srcObject;
const cameraActive = () => cameraOpen() && (navigator.hardwareConcurrency < SPARE_CORES || performance.now() - cameraUsed < CAMERA_REST_MS);
let held = false;
/** An editor works on the stored crop, which must not be swapped under it. */
export const editing = () => EDITORS.includes(nav.screen());
/** Nobody is waiting for anything, so the engine is free for work that can wait. */
export const mayUpscale = () => !running && !held && !document.hidden && !cameraActive() && !nextPending() && !editing() && !document.querySelector("dialog[open]");

/** Somebody now waits for what is being prepared, so it runs on although they are doing something. */
let kept = false;
export function keepSpare(on: boolean) {
  if (kept === on) return;
  kept = on;
  if (!on) void upscaleWhenIdle();
}
export const mayContinue = () => kept || mayUpscale();

/** What is left to do once nobody is waiting: signatures first, since they show, then upscaling, then merging bursts. */
async function upscaleWhenIdle() {
  if (upscaling) {
    if (!mayContinue()) engine.cancelBackground();
    return;
  }
  if (!mayUpscale()) return;
  /** With cores to spare the signatures are looked for beside the cleaning, otherwise before it. */
  const beside = navigator.hardwareConcurrency >= SPARE_CORES;
  if (inking && !beside) return;
  if (store.all().some(inkDue)) {
    if (!beside) return inkBacklog();
    void inkBacklog();
  }
  const photo = store.all().find((candidate) => candidate.upscaleDue && photoState(candidate) === "ready");
  /** Averaging frames can't be interrupted, so a new shot would have to wait for it. */
  if (!photo) return !cameraOpen() && await mergeOne() || spare?.();
  upscaling = true;
  try {
    await processOne(photo, () => {}, true);
  } finally {
    upscaling = false;
  }
}

let spare: (() => Promise<unknown>) | null = null;

/** Work for when really nothing else is left, repeated for as long as it finds something. A new photo cancels it. */
export function whenSpare(work: () => Promise<boolean>) {
  spare = async () => {
    let more = false;
    upscaling = true;
    try {
      more = await work();
    } finally {
      upscaling = false;
    }
    if (more) void upscaleWhenIdle();
  };
}

/** Keeps the engine free while photos are being saved. */
export function holdSpare(on: boolean) {
  held = on;
  if (on && upscaling) engine.cancelBackground();
}

/** Bursts that could not be merged or stored. They stay as they are and are averaged when the photo is saved. */
const unmerged = new Set<string>();

/** Turns one burst into a single lossless picture, since the frames fill the storage. */
async function mergeOne() {
  const photo = store.all().find(({ id, burst, geometry }) => burst && geometry && !unmerged.has(id));
  if (!photo?.burst || !photo.geometry) return false;
  const { id, original, burst, geometry } = photo;
  upscaling = true;
  try {
    const colorSpace = await colorSpaceOf(original);
    const negative = await engine.merge({ original, burst, geometry, colorSpace });
    await store.keep(id, (current) => current.burst && String(current.geometry) === String(geometry) ? { burst: undefined, negative } : {});
  } catch (error) {
    unmerged.add(id);
    console.warn("Could not merge the extra frames", error);
  } finally {
    upscaling = false;
  }
  return true;
}

setInterval(upscaleWhenIdle, UPSCALE_CHECK_MS);
document.addEventListener("loadstart", () => {
  useCamera();
  void upscaleWhenIdle();
}, true);

async function processOne({ id, original, settings, formatChosen, analyses }: Photo, report: (progress: StageProgress) => void, background = false) {
  const stale = (photo: Photo) => renderKey(photo.settings) !== renderKey(settings);
  let result: ProcessResult;
  if (!background) engine.warmWriter();
  try {
    result = await engine.process({ id, original, settings, formatChosen, analyses, background }, report);
  } catch (error) {
    if (background) {
      if (error instanceof Error && error.message === CANCELLED) return;
      console.warn("Background upscale failed", error);
      return store.update(id, { upscaleDue: false });
    }
    return store.fail(id, failureMessage(error), (photo) => !stale(photo));
  }
  const applied = { ...settings, format: result.format };
  report({ stage: "save", fraction: 0.97 });
  const saving = performance.now();
  try {
    const before = store.get(id), whole = !result.thumb && before?.quick ? await thumbnail(original) : null;
    const keptSignature = before?.signature && signatureOf(before) && before.geometry && result.geometry && sameGeometry(before.geometry, result.geometry)
      ? { ...before.signature, key: renderKey(applied) } : null;
    const moved = !!before?.geometry && !!result.geometry && !sameGeometry(before.geometry, result.geometry);
    const censoring = before && await carryCensor(before, result, renderKey(applied)).catch((error) => {
      console.warn("Could not move the censor to the new crop", error);
      return { censorReview: true };
    });
    await store.update(id, (current) => stale(current)
      ? { analyses: { ...current.analyses, ...result.analyses } }
      : { settings: { ...applied, foil: current.settings.foil }, analyses: result.analyses, plain: result.plain, output: result.output, photoWindow: result.photoWindow, frame: result.frame, gain: result.gain, size: result.size, cropReview: result.cropReview, geometry: result.geometry ?? undefined, thumb: result.thumb ?? whole ?? current.thumb, quick: undefined, renderedKey: renderKey(applied), skipped: result.skipped, upscaleDue: result.upscaleDue, crisp: result.enlarged ? crispKey(renderKey(applied)) : undefined, error: "", ...(moved && { inkChecked: undefined, ...(before && signatureOf(before) && signatureOf({ ...current, renderedKey: renderKey(applied) }) && { signature: null }) }), ...(keptSignature && current.signature?.blob === before?.signature?.blob && { signature: keptSignature }), ...(current.censor?.mask === before?.censor?.mask ? censoring : current.censor && { censorReview: true }) });
    timings = { ...result.timings, save: performance.now() - saving };
    report({ stage: "save", fraction: 1 });
    console.info("[timing]", JSON.stringify(timings, (_, value) => typeof value === "number" ? Math.round(value) : value));
    if (!background && !nextPending()) void findInk(id);
  } catch (error) {
    console.warn("Could not save the processed photo", error);
    await store.fail(id, "Couldn't save to this device. Free some storage, then retry.");
  }
}

const needsInk = (photo: Photo | undefined): photo is Photo & { output: Blob } =>
  !!photo?.output && photoState(photo) === "ready" && photo.settings.format === "cheki" && photo.inkChecked !== signatureKey(photo.settings) && !signatureOf(photo);

const CLEAR_INK = 0.05;
const MIN_PLAIN_INK = 0.008;
let inking = false;
const searches = new Map<string, Promise<void>>();
/** Photos whose result could not be stored. Trying again would repeat the search for nothing. */
const unstored = new Set<string>();

/** Whether the signature of this photo still has to be looked for. */
export const inkDue = (photo: Photo | undefined): photo is Photo & { output: Blob } => needsInk(photo) && !unstored.has(photo.id);

/** Signatures wait until every print of a stack is done, then follow one after the other. */
async function inkBacklog() {
  if (inking) return;
  inking = true;
  try {
    for (let photo = store.all().find(inkDue); photo && mayUpscale(); photo = store.all().find(inkDue)) await findInk(photo.id);
  } finally {
    inking = false;
  }
  if (!store.all().some(inkDue)) void upscaleWhenIdle();
}

/** Before a print is saved its signature has to be known, or the file would miss the ink's shine. */
export async function ensureInk(id: string) {
  if (inkDue(store.get(id))) await findInk(id);
}

async function signedInk({ output, plain, photoWindow, settings }: Photo & { output: Blob }) {
  const window = settings.photoOnly ? null : photoWindow;
  const found = await engine.signature(output, window);
  if (!found || found.coverage >= CLEAR_INK) return found;
  const { coverage } = plain ? await engine.signature(plain, window) ?? { coverage: 0 } : found;
  return coverage >= MIN_PLAIN_INK ? found : null;
}

/** One search per photo at a time, shared by everyone who waits for it. It never fails: a print can be saved without. */
function findInk(id: string) {
  const running = searches.get(id) ?? searchInk(id).catch((error) => {
    unstored.add(id);
    console.warn("Could not store the signature", error);
  }).finally(() => searches.delete(id));
  searches.set(id, running);
  return running;
}

async function searchInk(id: string) {
  const photo = store.get(id);
  if (!needsInk(photo)) return;
  const found = await signedInk(photo).catch((error) => {
    console.warn("Ink detection failed", error);
    return null;
  });
  await store.keep(id, (current) => current.renderedKey !== photo.renderedKey || !needsInk(current)
    ? {}
    : { inkChecked: signatureKey(current.settings), ...(found && { signature: { key: current.renderedKey, blob: found.blob } }) });
}

async function thumbnail(blob: Blob) {
  const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const scale = Math.min(1, 240 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Thumbnail failed")), "image/jpeg", 0.8));
}

const idle = window.requestIdleCallback ?? ((task: () => void) => setTimeout(task, 200));

idle(() => {
  engine.warm(({ download }) => {
    if (!progress || !download) return;
    progress = { ...progress, stage: "load", phase: PHASES.load, download };
    emit();
  }).catch((error) => console.warn("Engine warm-up failed", error));
});

let added = 0;

export type FailedShot = { original: Blob; format?: Format; quad: Quad | null; full: boolean; /** Why a photo that could be read is not there: the browser stores none, or something went wrong. */ unstored?: "refused" | "failed" };

/** The quick crop when it is there before the photo's own thumbnail, so that the picture never jumps back. */
async function firstLook(original: Blob, quick: Promise<Blob | null>) {
  const whole = thumbnail(original);
  whole.catch(() => undefined);
  const crop = await Promise.race([quick.then((found) => found ?? whole.then(() => null)), whole.then(() => null)]);
  return crop ? { thumb: crop, quick: crop } : { thumb: await whole };
}

export async function addPhotos(blobs: Blob[], format?: Format, quads: (Quad | null)[] = [null], ids: string[] = [], quick: Promise<Blob | null> = Promise.resolve(null)) {
  navigator.storage?.persist?.().catch(() => false);
  useCamera();
  const failed: FailedShot[] = [];
  for (const [file, quad] of blobs.flatMap((blob) => quads.map((quad) => [blob, quad] as const))) {
    const id = crypto.randomUUID();
    let original = file, opened = false;
    try {
      original = await openRaw(file, () => notify("This RAW file only holds a small picture. For full quality, import the camera's JPEG."));
      const look = await firstLook(original, quick);
      opened = true;
      const known = isPrivate();
      await store.add({
        id,
        createdAt: Date.now() * 1000 + (added++ % 1000),
        original,
        ...look,
        settings: { ...DEFAULT_SETTINGS, ...(format && { format }), quad },
        formatChosen: !!format || !!quad,
        extracted: !!quad,
        analyses: {},
        plain: null,
        output: null,
        signature: null,
        renderedKey: "",
        error: ""
      });
      if (isPrivate() && !known) notify("Private browsing deletes these photos when you close it.");
      ids.push(id);
      queue.run();
    } catch (error) {
      console.warn("Could not add photo", error);
      failed.push({ original, format, quad, full: error instanceof DOMException && error.name === "QuotaExceededError", unstored: error instanceof StorageRefused ? "refused" : opened ? "failed" : undefined });
    }
  }
  return failed;
}
