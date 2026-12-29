import type { InferenceSession } from "onnxruntime-web";
import type { ModelOutput } from "../imaging/chekiModel";
import { checkpoint } from "./background";
import { ModelError, modelError } from "./errors";
import { hasF16Gpu } from "./gpu";
import { report, timed } from "./progress";

export type ChekiModelName = "face" | "pose" | "bromide" | "ink" | "type" | "upscale" | "clean" | "cleanDim";
export type LiveBackend = "webgpu" | "wasm";
type Runtime = typeof import("onnxruntime-web");

const ASSET_BASE = "onnxruntime";
const PARAMS = new URLSearchParams(self.name);
export const LIVE_WORKER = PARAMS.get("role") === "live";
/** Runs beside the worker that cleans prints, so it takes fewer cores. */
const WRITE_WORKER = PARAMS.get("role") === "write";
const MAX_THREADS = /Android|Mobi/.test(navigator.userAgent) ? 3 : 4;
/** Safari closes the page now and then when several threads run the same WebAssembly for the first time: its compiler stops with an error (WebKit 27.2, 6 of 40 pages). On one thread it never did, in 145. */
const ONE_THREAD = /AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent);
const THREADS = ONE_THREAD ? 1 : LIVE_WORKER || WRITE_WORKER
  ? Math.min(2, Math.floor(navigator.hardwareConcurrency / 4) || 1)
  : Math.min(MAX_THREADS, Math.ceil(navigator.hardwareConcurrency / 2) || 1);
const GPU_ALLOWED = PARAMS.get("live") !== "wasm";

export const MODEL_FILES: Record<ChekiModelName, string> = {
  pose: "models/cheki-pose.onnx",
  bromide: "models/bromide-pose.onnx",
  ink: "models/cheki-ink-seg.onnx",
  type: "models/item-type.onnx",
  face: "models/face-yunet.onnx",
  upscale: "models/upscale-lsdir-c3.onnx",
  clean: "models/clean-print.onnx",
  cleanDim: "models/clean-dim.onnx"
};

/** Their graphs were optimised ahead of time for the processor (`assets/models-web`). */
const PREPARED: ChekiModelName[] = ["pose", "bromide", "ink", "type"];
/** Runs faster on WebGPU from its original in `models/gpu`. The signature model must not: in 16 bits it marks a tenth of the ink differently. */
const GPU_ORIGINAL: ChekiModelName[] = ["pose"];

/** They change pixels, one tile after the other. */
const PICTURE_MODELS: ChekiModelName[] = ["upscale", "clean", "cleanDim"];
/** They never decide the crop, so they may run on WebGPU. */
const GPU_MODELS: ChekiModelName[] = [...PICTURE_MODELS, "ink"];

const nativeImport = new Function("u", "return import(u)") as (u: string) => Promise<unknown>;

let runtime: Promise<Runtime> | undefined;
let gpuRuntime: Promise<Runtime | null> | undefined;
let live = false;
export let liveBackend: LiveBackend = "wasm";
/** One graphics runtime does one thing at a time. */
let gpuTurn: Promise<unknown> = Promise.resolve();

function onGpu<T>(task: () => Promise<T>) {
  const result = gpuTurn.then(task);
  gpuTurn = result.catch(() => undefined);
  return result;
}

const sessions: Partial<Record<ChekiModelName, Promise<InferenceSession>>> = {};
const gpuSessions: Partial<Record<ChekiModelName, Promise<{ ort: Runtime; session: InferenceSession } | null>>> = {};

async function importRuntime(bundle: string) {
  const ort = (await nativeImport(new URL(`${ASSET_BASE}/${bundle}`, self.location.href).href)) as Runtime;
  ort.env.wasm.wasmPaths = new URL(`${ASSET_BASE}/`, self.location.href).href;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? THREADS : 1;
  ort.env.wasm.proxy = !("importScripts" in self);
  return ort;
}

function loadRuntime() {
  return runtime ??= importRuntime("ort.wasm.min.mjs").catch((error) => {
    runtime = undefined;
    throw modelError("unavailable", "ort.wasm.min.mjs", error);
  });
}

async function createGpuRuntime() {
  if (!GPU_ALLOWED || !await hasF16Gpu()) {
    console.info("[model] using WASM only: no hardware WebGPU with shader-f16");
    return null;
  }
  return importRuntime("ort.webgpu.min.mjs");
}

async function fetchModel(url: string, quiet: boolean) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const total = Number(response.headers.get("Content-Length")) || null;
  const file = url.slice(url.lastIndexOf("/") + 1);
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    chunks.push(chunk.value);
    loaded += chunk.value.length;
    if (!quiet) report("load", 0, { file, loaded, total });
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function createSession(ort: Runtime, model: ChekiModelName, provider: LiveBackend, quiet = false) {
  const original = provider === "webgpu" && GPU_ORIGINAL.includes(model), prepared = PREPARED.includes(model) && !original, file = original ? MODEL_FILES[model].replace("models/", "models/gpu/") : MODEL_FILES[model];
  const bytes = await fetchModel(file, quiet).catch((error) => { throw modelError("unavailable", file, error); });
  const started = performance.now();
  const create = () => ort.InferenceSession.create(bytes, { executionProviders: [provider], ...(prepared && { graphOptimizationLevel: "disabled" as const }) });
  const session = await (provider === "webgpu" ? onGpu(create) : create()).catch((error) => { throw modelError("load", file, error); });
  console.info(`[model] ${model} loaded on ${provider} in ${Math.round(performance.now() - started)} ms, threads ${ort.env.wasm.numThreads}, crossOriginIsolated ${self.crossOriginIsolated}`);
  return session;
}

function dropGpu(model: ChekiModelName, error: unknown) {
  console.warn(`WebGPU ${model} failed, using WASM`, error);
  gpuSessions[model] = Promise.resolve(null);
  return null;
}

/** `quiet` when it happens beside other work, whose progress is the one to show. */
function loadGpuSession(model: ChekiModelName, quiet = false) {
  const load = async () => {
    const ort = await (gpuRuntime ??= createGpuRuntime());
    return ort && { ort, session: await createSession(ort, model, "webgpu", quiet) };
  };
  return gpuSessions[model] ??= (quiet ? load() : timed("load", load)).catch((error) => {
    if (!(error instanceof ModelError) || error.fault.reason !== "unavailable") return dropGpu(model, error);
    delete gpuSessions[model];
    throw error;
  });
}

export async function withLiveBackend<T>(task: () => Promise<T>) {
  live = true;
  try {
    return await task();
  } finally {
    live = false;
  }
}

type ModelInput = Uint16Array | Float32Array;

async function run(ort: Runtime, session: InferenceSession, input: ModelInput, dims: number[]) {
  const output = await session.run({ [session.inputNames[0]]: input instanceof Float32Array ? new ort.Tensor("float32", input, dims) : new ort.Tensor("float16", input, dims) });
  return output[session.outputNames[0]].data as ModelOutput;
}

export function loadSession(model: ChekiModelName) {
  return sessions[model] ??= timed("load", async () => createSession(await loadRuntime(), model, "wasm")).catch((error) => {
    delete sessions[model];
    throw error;
  });
}

/** Gets a model ready for the live outline without running it, so that the first real frame is the first to be looked at. */
export async function loadLiveSession(model: ChekiModelName) {
  if (model === "pose" && await loadGpuSession(model)) return;
  await loadSession(model);
}

/** Loads a model to where it will run, so that the first save doesn't wait for it. */
export async function prepareSession(model: ChekiModelName) {
  if (GPU_MODELS.includes(model) && await loadGpuSession(model, true)) return;
  await loadSession(model);
}

/** `careful` stays off the graphics chip, for the second try after something went wrong there. */
export async function runChekiModel(model: ChekiModelName, input: ModelInput, dims: number[], careful = false): Promise<ModelOutput> {
  await checkpoint();
  if (!careful && GPU_MODELS.includes(model) || (live && model === "pose")) {
    const gpu = await loadGpuSession(model);
    const output = gpu && await onGpu(() => run(gpu.ort, gpu.session, input, dims)).catch((error) => dropGpu(model, error));
    if (output) {
      if (live) liveBackend = "webgpu";
      return output;
    }
  }
  if (live) liveBackend = "wasm";
  const [ort, session] = await Promise.all([loadRuntime(), loadSession(model)]);
  return run(ort, session, input, dims).catch((error) => { throw PICTURE_MODELS.includes(model) ? modelError("run", MODEL_FILES[model], error) : error; });
}
