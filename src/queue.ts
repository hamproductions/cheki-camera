import { attention } from "./attention";
import { cameraUse } from "./cameraUse";
import { sameGeometry } from "./censor/geometry";
import { CANCELLED } from "./engine/background";
import { engine } from "./engine/client";
import { crispKey } from "./fileCache";
import { store } from "./store";
import { BLANK, Photo, photoState, ProcessResult, renderKey, signatureOf, Stage, StageProgress } from "./types";
import { failureMessage } from "./ui/modelCheck";

export type Progress = StageProgress & { photoId: string; done: number; total: number; phase: string };

const PHASES: Record<Stage, string> = {
  load: "Getting ready",
  decode: "Opening photo",
  detect: "Finding print",
  crop: "Cropping",
  upscale: "Upscaling",
  denoise: "Reducing grain",
  balance: "Adjusting white balance",
  sharpen: "Sharpening",
  beauty: "Smoothing skin",
  encode: "Creating file",
  save: "Saving"
};

let progress: Progress | null = null;
let running = false;
/** The photo being made, as it was asked for. */
let current: { id: string; key: string; stop: AbortController } | null = null;
/** Somebody waits for something else from the engine, such as a file. */
const urgent = new Set<Promise<unknown>>();
/** Photos that are to be saved come before those nobody asked for. */
let saving = new Set<string>();
const listeners = new Set<() => void>(), emptied = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());
const isPending = (photo: Photo | undefined): photo is Photo => !!photo && photoState(photo) === "pending";
const pendingCount = () => store.all().filter(isPending).length;

/** The open photo comes first, then the ones beside it, where the next swipe goes, then the ones being saved, then the oldest. */
const NEIGHBOURS = [0, 1, -1, 2, -2];

function nextPending() {
  const all = store.all(), at = all.findIndex(({ id }) => id === attention.viewed());
  return at >= 0 && NEIGHBOURS.map((step) => all[at + step]).find(isPending) || all.find((photo) => saving.has(photo.id) && isPending(photo)) || all.find(isPending);
}

/** Gives up what is being made when it is no longer wanted that way, or when the open photo has to wait for it. */
function reconsider() {
  if (!current || current.stop.signal.aborted) return;
  const { id, key, stop } = current, photo = store.get(id), viewed = attention.viewed();
  if (!photo || renderKey(photo.settings) !== key || id !== viewed && isPending(store.get(viewed)) || cameraUse.busyFor()) stop.abort();
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const CAMERA_CHECK_MS = 250;

/** The next photo to make, once nobody is shooting and nobody waits for a file. */
async function nextTurn() {
  if (progress && nextPending() && (urgent.size || cameraUse.busyFor())) {
    progress = null;
    emit();
  }
  while (nextPending() && (urgent.size || cameraUse.busyFor())) await (urgent.size ? Promise.allSettled(urgent) : pause(Math.min(CAMERA_CHECK_MS, cameraUse.busyFor())));
  return nextPending();
}

export const queue = {
  subscribe: (listener: () => void) => { listeners.add(listener); },
  /** Runs whenever everything that was asked for is done. */
  whenEmpty: (listener: () => void) => { emptied.add(listener); },
  progress: () => progress,
  busy: () => running,
  /** A print is being made right now, so the processor is not free. */
  working: () => !!current,
  waiting: () => !!nextPending(),
  /** Photos that are being saved and therefore made before the others. */
  first: (ids: Iterable<string>) => { saving = new Set(ids); },
  /** Lets a job for which somebody waits go first. */
  yieldTo: (job: Promise<unknown>) => {
    if (urgent.has(job)) return;
    urgent.add(job);
    current?.stop.abort();
    const over = () => { urgent.delete(job); };
    job.then(over, over);
  },
  run: async () => {
    reconsider();
    if (running) return;
    running = true;
    let done = 0;
    try {
      for (let photo = await nextTurn(); photo; photo = await nextTurn()) {
        const { id } = photo;
        const report = (next: StageProgress) => {
          if (next.analyses) store.note(id, ({ analyses }) => ({ analyses: { ...analyses, ...next.analyses } }));
          progress = { ...next, photoId: id, done, total: done + pendingCount(), phase: PHASES[next.stage] };
          emit();
        };
        report({ stage: "decode", fraction: 0 });
        if (await makePrint(photo, report)) done++;
      }
    } finally {
      running = false;
      progress = null;
      emit();
      emptied.forEach((listener) => listener());
    }
  }
};

store.subscribe(reconsider);
attention.subscribe(() => void queue.run());
cameraUse.subscribe(reconsider);

const idle = window.requestIdleCallback ?? ((task: () => void) => setTimeout(task, 200));

idle(() => {
  engine.warm(({ download }) => {
    if (!progress || !download) return;
    progress = { ...progress, stage: "load", phase: PHASES.load, download };
    emit();
  }).catch((error) => console.warn("Engine warm-up failed", error));
});

const isStopped = (error: unknown) => error instanceof Error && error.message === CANCELLED;

/** `enlarge`: a small print is made again at its larger size, `spare` when nobody waits for that. False when it was given up. */
export async function makePrint({ id, original, settings, formatChosen, analyses }: Photo, report: (progress: StageProgress) => void = () => {}, { spare = false, enlarge = spare, signal }: { spare?: boolean; enlarge?: boolean; signal?: AbortSignal } = {}) {
  const key = renderKey(settings), stop = new AbortController();
  const stale = (photo: Photo) => renderKey(photo.settings) !== key;
  let result: ProcessResult;
  if (!enlarge) {
    current = { id, key, stop };
    engine.warmWriter();
  }
  try {
    result = await engine.process({ id, original, settings, formatChosen, analyses, background: spare, enlarge }, report, signal ?? stop.signal);
  } catch (error) {
    if (isStopped(error)) return false;
    if (enlarge) {
      console.warn("Could not enlarge this print", error);
      store.note(id, { upscaleDue: false });
    } else store.note(id, (photo) => stale(photo) ? {} : { error: failureMessage(error) });
    return true;
  } finally {
    if (current?.stop === stop) current = null;
  }
  const applied = { ...settings, format: result.format }, renderedKey = renderKey(applied);
  report({ stage: "save", fraction: 0.97 });
  try {
    const before = store.get(id);
    const keptSignature = before?.signature && signatureOf(before) && before.geometry && result.geometry && sameGeometry(before.geometry, result.geometry)
      ? { ...before.signature, key: renderedKey } : null;
    const moved = !!before?.geometry && !!result.geometry && !sameGeometry(before.geometry, result.geometry);
    const censoring = before?.censor && await engine.carry({ censor: before.censor, geometry: before.geometry, renderedKey: before.renderedKey }, { geometry: result.geometry, output: result.output }, renderedKey).catch((error) => {
      console.warn("Could not move the censor to the new crop", error);
      return { censorReview: true };
    });
    /** An editor that is open keeps its own version, but the larger one is the same print and stays. */
    const stored = (enlarge ? store.keep : store.update)(id, (now) => stale(now)
      ? { analyses: { ...now.analyses, ...result.analyses } }
      : { settings: { ...applied, foil: now.settings.foil }, analyses: result.analyses, plain: result.plain, output: result.output, photoWindow: result.photoWindow, frame: result.frame, gain: result.gain, size: result.size, cropReview: result.cropReview, geometry: result.geometry ?? undefined, thumb: result.thumb ?? (now.quick ? BLANK : now.thumb), quick: undefined, renderedKey, skipped: result.skipped, upscaleDue: result.upscaleDue, crisp: result.enlarged ? crispKey(renderedKey) : undefined, error: "", ...(moved && { inkChecked: undefined, ...(before && signatureOf(before) && signatureOf({ ...now, renderedKey }) && { signature: null }) }), ...(keptSignature && now.signature?.blob === before?.signature?.blob && { signature: keptSignature }), ...(now.censor?.mask === before?.censor?.mask ? censoring : now.censor && { censorReview: true }) });
    stored.catch((error) => {
      console.warn("Could not save the processed photo", error);
      /** The smaller version is still there and can be saved. */
      store.note(id, enlarge ? { upscaleDue: false } : { error: "Couldn't save to this device. Free up some space, then try again." });
    });
    if (enlarge) await stored.catch(() => undefined);
    console.info("[timing]", JSON.stringify(result.timings, (_, value) => typeof value === "number" ? Math.round(value) : value));
    return true;
  } catch (error) {
    console.warn("Could not take over the finished print", error);
    store.note(id, { error: failureMessage(error) });
    return true;
  }
}
