import "./shims";
import { loadOpenCv } from "../imaging/openCvScan";
import { warmUpscale } from "../imaging/upscale";
import { warmType } from "../imaging/warm";
import type { EngineRequest, EngineResponse, Format } from "../types";
import { backgroundTicket, cancelBackground, CANCELLED, inBackground } from "./background";
import { toPng } from "./codec";
import { ModelError } from "./errors";
import { mergeNegative } from "./fullSize";
import { hasF16Gpu } from "./gpu";
import { detectLive, processPhoto } from "./pipeline";
import { endTrace, SAVE_SPAN, startTrace } from "./progress";
import { quickCrop } from "./quick";
import { LIVE_WORKER, loadLiveSession, loadSession, prepareSession } from "./runtime";
import { releaseSave, saveFile, sendPicture } from "./saveFile";
import { stopWriting, writePng } from "./strips";
import { findSignature } from "./signature";

const send = (response: EngineResponse) => self.postMessage(response);

let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>) {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
}

const EXTRAS_DELAY_MS = 1000;

/** Without a fast GPU the upscaler runs in the background only, and loads when it is needed. */
const prepareUpscale = async () => { if (await hasF16Gpu().catch(() => false)) await warmUpscale(); };

async function warmExtras() {
  await new Promise<void>((resolve) => setTimeout(resolve, EXTRAS_DELAY_MS));
  for (const step of [warmType, () => prepareSession("clean"), prepareUpscale]) {
    await queue;
    await enqueue<unknown>(step);
  }
}

async function warm(id: number, mode?: Format | "ink") {
  if (mode === "ink") return prepareSession("ink").then(() => null);
  startTrace((progress) => send({ id, progress }));
  try {
    if (!LIVE_WORKER) {
      await loadOpenCv();
      await loadSession(mode === "bromide" ? "bromide" : "pose");
    } else await loadLiveSession(mode === "bromide" ? "bromide" : "pose");
  } finally {
    endTrace();
  }
  return null;
}

function handle(request: Exclude<EngineRequest, { type: "cancel" }>, ticket: number) {
  if (request.type === "process") {
    const process = () => processPhoto(request.input, (progress) => send({ id: request.id, progress }));
    return request.input.background ? inBackground(ticket, process) : process();
  }
  if (request.type === "live") return detectLive(request.frame, request.mode, request.calm);
  if (request.type === "quick") return quickCrop(request.frame, request.quad);
  if (request.type === "save") startTrace((progress) => send({ id: request.id, progress }), SAVE_SPAN);
  if (request.type === "save") {
    const { input, port } = request, make = () => (port ? sendPicture(input, port) : saveFile(input)).finally(endTrace);
    return input.background || input.cancellable ? inBackground(ticket, make) : make();
  }
  if (request.type === "write") return writePng(request.input, request.port);
  if (request.type === "release") return releaseSave();
  if (request.type === "merge") return mergeNegative(request.input);
  if (request.type === "png") return toPng(request.frame);
  if (request.type === "signature") return findSignature(request.image, request.window);
  return warm(request.id, request.mode);
}

self.addEventListener("message", async ({ data }: MessageEvent<EngineRequest>) => {
  if (data.type === "cancel") {
    stopWriting(CANCELLED);
    return cancelBackground();
  }
  const ticket = backgroundTicket();
  try {
    send({ id: data.id, result: await enqueue<unknown>(() => handle(data, ticket)) });
    if (data.type === "warm" && data.mode !== "ink" && !LIVE_WORKER) warmExtras().catch((error) => console.warn("Engine warm-up failed", error));
  } catch (error) {
    if (!(error instanceof Error && error.message === CANCELLED)) console.warn("Engine request failed", error);
    send({ id: data.id, error: error instanceof Error ? error.message : String(error), fault: error instanceof ModelError ? error.fault : undefined });
  }
});
