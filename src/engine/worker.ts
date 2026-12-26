import "./shims";
import { loadOpenCv } from "../imaging/openCvScan";
import { warmUpscale } from "../imaging/upscale";
import { warmBromide, warmPose, warmType } from "../imaging/warm";
import type { EngineRequest, EngineResponse, Format } from "../types";
import { cancelBackground, CANCELLED, inBackground, requestBackground } from "./background";
import { ModelError } from "./errors";
import { renderFullSize } from "./fullSize";
import { hasF16Gpu } from "./gpu";
import { detectLive, processPhoto } from "./pipeline";
import { endTrace, startTrace } from "./progress";
import { LIVE_WORKER, loadSession, withLiveBackend } from "./runtime";
import { findSignature } from "./signature";

const send = (response: EngineResponse, transfer: Transferable[] = []) => self.postMessage(response, { transfer });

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
    await loadOpenCv();
    if (!LIVE_WORKER) await loadSession(mode === "bromide" ? "bromide" : "pose");
    else if (mode === "bromide") await warmBromide();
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
  if (request.type === "full") return renderFullSize(request.input);
  if (request.type === "signature") return findSignature(request.image);
  return warm(request.id, request.mode);
}

self.addEventListener("message", async ({ data }: MessageEvent<EngineRequest>) => {
  if (data.type === "cancel") return cancelBackground();
  if (data.type === "process" && data.input.background) requestBackground();
  try {
    const result = await enqueue<unknown>(() => handle(data));
    send({ id: data.id, result }, result instanceof ImageBitmap ? [result] : []);
    if (data.type === "warm") warmExtras(data.mode).catch((error) => console.warn("Engine warm-up failed", error));
  } catch (error) {
    if (!(error instanceof Error && error.message === CANCELLED)) console.warn("Engine request failed", error);
    send({ id: data.id, error: error instanceof Error ? error.message : String(error), fault: error instanceof ModelError ? error.fault : undefined });
  }
});
