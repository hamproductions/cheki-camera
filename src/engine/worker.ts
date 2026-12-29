import "./shims";
import { loadOpenCv } from "../imaging/openCvScan";
import { warmUpscale } from "../imaging/upscale";
import { warmType } from "../imaging/warm";
import type { EngineRequest, EngineResponse, Format } from "../types";
import { backgroundTicket, cancelBackground, CANCELLED, interruptible, stopJob } from "./background";
import { toPng } from "./codec";
import { carryOver, censorEffect, composeBase, cut, develop, look, picture } from "./desk";
import { ModelError } from "./errors";
import { mergeNegative } from "./fullSize";
import { hasF16Gpu } from "./gpu";
import { detectLive, processPhoto } from "./pipeline";
import { endTrace, SAVE_SPAN, startTrace } from "./progress";
import { quickCrop } from "./quick";
import { LIVE_WORKER, loadLiveSession, loadSession, prepareSession } from "./runtime";
import { releaseSave, saveFile, sendPicture } from "./saveFile";
import { bringInk, stopWriting, writePng } from "./strips";
import { findSignature } from "./signature";

const send = (response: EngineResponse) => self.postMessage(response, { transfer: "result" in response && response.result instanceof ImageBitmap ? [response.result] : [] });

let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>) {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
}

const EXTRAS_DELAY_MS = 1000;

/** Without a fast GPU the upscaler runs in the background only, and loads when it is needed. */
const prepareUpscale = async () => { if (await hasF16Gpu().catch(() => false)) await warmUpscale(); };

/** Loading for a graphics chip mostly waits, so it fits beside the work on the first print. On the processor it would only slow that down. */
const prepareCleaning = () => void hasF16Gpu().then((fast) => fast ? prepareSession("clean") : undefined).catch((error) => console.warn("Could not prepare the cleaning", error));

async function warmExtras() {
  await new Promise<void>((resolve) => setTimeout(resolve, EXTRAS_DELAY_MS));
  for (const step of [warmType, prepareUpscale]) {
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

function handle(request: Exclude<EngineRequest, { type: "cancel" | "stop" | "unwrite" | "write" | "ink" }>, ticket: number) {
  if (request.type === "process") {
    const process = () => processPhoto(request.input, (progress) => send({ id: request.id, progress }));
    if (!request.input.background) prepareCleaning();
    return interruptible(request.id, request.input.background ? ticket : null, process);
  }
  if (request.type === "live") return detectLive(request.frame, request.mode, request.calm);
  if (request.type === "quick") return quickCrop(request.frame, request.quad);
  if (request.type === "save") startTrace((progress) => send({ id: request.id, progress }), SAVE_SPAN);
  if (request.type === "save") {
    const { input, port, job = 0 } = request, make = () => (port ? sendPicture(input, port, job) : saveFile(input)).finally(endTrace);
    return input.background || input.cancellable ? interruptible(request.id, ticket, make) : make();
  }
  if (request.type === "release") return releaseSave();
  if (request.type === "merge") return mergeNegative(request.input);
  if (request.type === "cut") return cut(request.source, request.area);
  if (request.type === "png") return toPng(request.frame);
  if (request.type === "look") return look(request.original, request.sides);
  if (request.type === "develop") return develop(request.file);
  if (request.type === "picture") return picture(request.source, request.side);
  if (request.type === "effect") return censorEffect(request.photo, request.style, request.strength);
  if (request.type === "base") return composeBase(request.source, request.edit, request.ink);
  if (request.type === "carry") return carryOver(request.photo, request.result, request.key);
  if (request.type === "signature") return findSignature(request.image, request.window, request.asked);
  return warm(request.id, request.mode);
}

let writing: Promise<unknown> = Promise.resolve();

/** Files are written one after the other, in the order their pictures are made, but beside everything else, since a file mostly waits for its rows. */
function write({ input, port, job }: Extract<EngineRequest, { type: "write" }>) {
  const written = writing.then(() => writePng(input, port, job));
  writing = written.catch(() => undefined);
  return written;
}

self.addEventListener("message", async ({ data }: MessageEvent<EngineRequest>) => {
  if (data.type === "cancel") return cancelBackground();
  if (data.type === "stop") return stopJob(data.id);
  if (data.type === "unwrite") return stopWriting(data.job);
  if (data.type === "ink") return bringInk(data.job, data.signature);
  const ticket = backgroundTicket();
  try {
    send({ id: data.id, result: await (data.type === "write" ? write(data) : enqueue<unknown>(() => handle(data, ticket))) });
    if (data.type === "warm" && data.mode !== "ink" && !LIVE_WORKER) warmExtras().catch((error) => console.warn("Engine warm-up failed", error));
  } catch (error) {
    if (!(error instanceof Error && error.message === CANCELLED)) console.warn("Engine request failed", error);
    send({ id: data.id, error: error instanceof Error ? error.message : String(error), fault: error instanceof ModelError ? error.fault : undefined });
  }
});
