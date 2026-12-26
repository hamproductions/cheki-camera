import "./shims";
import { loadOpenCv } from "../imaging/openCvScan";
import { warmUpscale } from "../imaging/upscale";
import { warmBromide, warmPose, warmType } from "../imaging/warm";
import type { EngineRequest, EngineResponse, Format } from "../types";
import { cancelBackground, CANCELLED, inBackground, requestBackground } from "./background";
import { toPng } from "./codec";
import { ModelError } from "./errors";
import { mergeNegative } from "./fullSize";
import { hasF16Gpu } from "./gpu";
import { detectLive, processPhoto } from "./pipeline";
import { endTrace, startTrace } from "./progress";
import { LIVE_WORKER, loadSession, withLiveBackend } from "./runtime";
import { releaseSave, saveFile } from "./saveFile";
import { findSignature } from "./signature";

const send = (response: EngineResponse) => self.postMessage(response);

let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>) {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
}

const EXTRAS_DELAY_MS = 1000;

let framed = () => {};
const firstFrame = new Promise<void>((resolve) => { framed = resolve; });

const prepareUpscale = async () => await hasF16Gpu().catch(() => false) ? warmUpscale() : loadSession("upscale");

async function warmExtras(mode?: Format) {
  const delay = new Promise<void>((resolve) => setTimeout(resolve, EXTRAS_DELAY_MS));
  await (LIVE_WORKER ? Promise.race([firstFrame, delay]) : delay);
  const steps = !LIVE_WORKER ? [warmType, prepareUpscale] : mode ? [] : [warmBromide, warmType];
  for (const step of steps) await enqueue<unknown>(step);
}

async function warm(id: number, mode?: Format) {
  startTrace((progress) => send({ id, progress }));
  try {
    if (!LIVE_WORKER) {
      await loadOpenCv();
      await loadSession(mode === "bromide" ? "bromide" : "pose");
    } else if (mode === "bromide") await warmBromide();
    else await withLiveBackend(warmPose);
  } finally {
    endTrace();
  }
  return null;
}

function handle(request: Exclude<EngineRequest, { type: "cancel" }>) {
  if (request.type === "process") {
    const process = () => processPhoto(request.input, (progress) => send({ id: request.id, progress }));
    return request.input.background ? inBackground(process) : process();
  }
  if (request.type === "live") return detectLive(request.frame, request.mode).finally(framed);
  if (request.type === "save") return request.input.background ? inBackground(() => saveFile(request.input)) : saveFile(request.input);
  if (request.type === "release") return releaseSave();
  if (request.type === "merge") return mergeNegative(request.input);
  if (request.type === "png") return toPng(request.frame);
  if (request.type === "signature") return findSignature(request.image);
  return warm(request.id, request.mode);
}

self.addEventListener("message", async ({ data }: MessageEvent<EngineRequest>) => {
  if (data.type === "cancel") return cancelBackground();
  if ((data.type === "process" || data.type === "save") && data.input.background) requestBackground();
  try {
    send({ id: data.id, result: await enqueue<unknown>(() => handle(data)) });
    if (data.type === "warm") warmExtras(data.mode).catch((error) => console.warn("Engine warm-up failed", error));
  } catch (error) {
    if (!(error instanceof Error && error.message === CANCELLED)) console.warn("Engine request failed", error);
    send({ id: data.id, error: error instanceof Error ? error.message : String(error), fault: error instanceof ModelError ? error.fault : undefined });
  }
});
