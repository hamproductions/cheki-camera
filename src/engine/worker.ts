import "./shims";
import { loadOpenCv } from "../imaging/openCvScan";
import { warmUpscale } from "../imaging/upscale";
import { warmType } from "../imaging/warm";
import type { EngineRequest, EngineResponse, Format } from "../types";
import { cancelBackground, CANCELLED, inBackground, requestBackground } from "./background";
import { ModelError } from "./errors";
import { hasF16Gpu } from "./gpu";
import { detectLive, processPhoto } from "./pipeline";
import { endTrace, startTrace } from "./progress";
import { loadSession } from "./runtime";
import { findSignature } from "./signature";

const send = (response: EngineResponse) => self.postMessage(response);

let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>) {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
}

const EXTRAS_DELAY_MS = 1000;

let extras: Promise<void> | undefined;

const prepareUpscale = async () => await hasF16Gpu().catch(() => false) ? warmUpscale() : loadSession("upscale");

async function warmExtras() {
  await new Promise((resolve) => setTimeout(resolve, EXTRAS_DELAY_MS));
  for (const step of [warmType, prepareUpscale]) await enqueue<unknown>(step);
}

async function warm(id: number, mode?: Format) {
  startTrace((progress) => send({ id, progress }));
  try {
    await loadOpenCv();
    await loadSession(mode === "bromide" ? "bromide" : "pose");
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
  if (request.type === "live") return detectLive(request.frame, request.mode);
  if (request.type === "signature") return findSignature(request.image);
  return warm(request.id, request.mode);
}

self.addEventListener("message", async ({ data }: MessageEvent<EngineRequest>) => {
  if (data.type === "cancel") return cancelBackground();
  if (data.type === "process" && data.input.background) requestBackground();
  try {
    send({ id: data.id, result: await enqueue<unknown>(() => handle(data)) });
    if (data.type === "warm") extras ??= warmExtras().catch((error) => {
      extras = undefined;
      console.warn("Engine warm-up failed", error);
    });
  } catch (error) {
    if (!(error instanceof Error && error.message === CANCELLED)) console.warn("Engine request failed", error);
    send({ id: data.id, error: error instanceof Error ? error.message : String(error), fault: error instanceof ModelError ? error.fault : undefined });
  }
});
