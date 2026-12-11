import { carryCensor } from "./censor/carry";
import { engine } from "./engine/client";
import type { Quad } from "./imaging/geometry";
import { store } from "./store";
import { DEFAULT_SETTINGS, Format, Photo, photoState, ProcessResult, renderKey, Stage, StageProgress, Timings } from "./types";
import { failureMessage } from "./ui/modelCheck";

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
    }
  }
};

async function processOne({ id, original, settings, formatChosen, analyses }: Photo, report: (progress: StageProgress) => void) {
  const stale = (photo: Photo) => renderKey(photo.settings) !== renderKey(settings);
  let result: ProcessResult;
  try {
    result = await engine.process({ id, original, settings, formatChosen, analyses }, report);
  } catch (error) {
    return store.fail(id, failureMessage(error), (photo) => !stale(photo));
  }
  const applied = { ...settings, format: result.format };
  report({ stage: "save", fraction: 0.97 });
  const saving = performance.now();
  try {
    const before = store.get(id);
    const censoring = before && await carryCensor(before, result, renderKey(applied)).catch((error) => {
      console.warn("Could not move the censor to the new crop", error);
      return { censorReview: true };
    });
    await store.update(id, (current) => stale(current)
      ? { analyses: { ...current.analyses, ...result.analyses } }
      : { settings: { ...applied, foil: current.settings.foil }, analyses: result.analyses, plain: result.plain, output: result.output, photoWindow: result.photoWindow, frame: result.frame, cropReview: result.cropReview, geometry: result.geometry ?? undefined, thumb: result.thumb ?? current.thumb, renderedKey: renderKey(applied), skipped: result.skipped, error: "", ...(current.censor?.mask === before?.censor?.mask ? censoring : current.censor && { censorReview: true }) });
    timings = { ...result.timings, save: performance.now() - saving };
    report({ stage: "save", fraction: 1 });
    console.info("[timing]", JSON.stringify(timings, (_, value) => typeof value === "number" ? Math.round(value) : value));
  } catch (error) {
    console.warn("Could not save the processed photo", error);
    await store.fail(id, "Couldn't save to this device. Free some storage, then retry.");
  }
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

export type FailedShot = { original: Blob; format?: Format; quad: Quad | null; full: boolean };

export async function addPhotos(blobs: Blob[], format?: Format, quads: (Quad | null)[] = [null]) {
  navigator.storage?.persist?.().catch(() => false);
  const failed: FailedShot[] = [];
  for (const [original, quad] of blobs.flatMap((blob) => quads.map((quad) => [blob, quad] as const))) {
    try {
      await store.add({
        id: crypto.randomUUID(),
        createdAt: Date.now() * 1000 + (added++ % 1000),
        original,
        thumb: await thumbnail(original),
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
      queue.run();
    } catch (error) {
      console.warn("Could not add photo", error);
      failed.push({ original, format, quad, full: error instanceof DOMException && error.name === "QuotaExceededError" });
    }
  }
  return failed;
}
