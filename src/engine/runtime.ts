import type { InferenceSession } from "onnxruntime-web";
import type { ModelOutput } from "../imaging/chekiModel";
import { ModelError, modelError } from "./errors";
import { report, timed } from "./progress";

export type ChekiModelName = "pose" | "ink" | "type" | "upscale";
export type LiveBackend = "webgpu" | "wasm";
type Runtime = typeof import("onnxruntime-web");
type Gpu = { requestAdapter: () => Promise<{ features: Set<string>; info?: { isFallbackAdapter?: boolean } } | null> };

const ASSET_BASE = "/onnxruntime";
const MAX_THREADS = 4;
const GPU_ALLOWED = new URLSearchParams(self.name).get("live") !== "wasm";

export const MODEL_FILES: Record<ChekiModelName, string> = {
  pose: "/models/cheki-pose.onnx",
  ink: "/models/cheki-ink-seg.onnx",
  type: "/models/item-type.onnx",
  upscale: "/models/esrgan-x4v3-dn02.onnx"
};

const nativeImport = new Function("u", "return import(u)") as (u: string) => Promise<unknown>;

let runtime: Promise<Runtime> | undefined;
let gpuRuntime: Promise<Runtime | null> | undefined;
let live = false;
export let liveBackend: LiveBackend = "wasm";
const sessions: Partial<Record<ChekiModelName, Promise<InferenceSession>>> = {};
const gpuSessions: Partial<Record<ChekiModelName, Promise<{ ort: Runtime; session: InferenceSession } | null>>> = {};

async function importRuntime(bundle: string) {
  const ort = (await nativeImport(new URL(`${ASSET_BASE}/${bundle}`, self.location.origin).href)) as Runtime;
  ort.env.wasm.wasmPaths = `${ASSET_BASE}/`;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(MAX_THREADS, Math.ceil(navigator.hardwareConcurrency / 2) || 1) : 1;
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
  const adapter = GPU_ALLOWED ? await (navigator as { gpu?: Gpu }).gpu?.requestAdapter() : null;
  if (!adapter?.features.has("shader-f16") || adapter.info?.isFallbackAdapter) {
    console.info("[model] using WASM only: no hardware WebGPU with shader-f16");
    return null;
  }
  return importRuntime("ort.webgpu.min.mjs");
}

async function fetchModel(url: string) {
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
    report("load", 0, { file, loaded, total });
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function createSession(ort: Runtime, model: ChekiModelName, provider: LiveBackend) {
  const file = MODEL_FILES[model];
  const bytes = await fetchModel(file).catch((error) => { throw modelError("unavailable", file, error); });
  const started = performance.now();
  const session = await ort.InferenceSession.create(bytes, { executionProviders: [provider] }).catch((error) => { throw modelError("load", file, error); });
  console.info(`[model] ${model} loaded on ${provider} in ${Math.round(performance.now() - started)} ms, threads ${ort.env.wasm.numThreads}, crossOriginIsolated ${self.crossOriginIsolated}`);
  return session;
}

function dropGpu(model: ChekiModelName, error: unknown) {
  console.warn(`WebGPU ${model} failed, using WASM`, error);
  gpuSessions[model] = Promise.resolve(null);
  return null;
}

function loadGpuSession(model: ChekiModelName) {
  return gpuSessions[model] ??= timed("load", async () => {
    const ort = await (gpuRuntime ??= createGpuRuntime());
    return ort && { ort, session: await createSession(ort, model, "webgpu") };
  }).catch((error) => {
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

async function run(ort: Runtime, session: InferenceSession, input: Uint16Array, dims: number[]) {
  const output = await session.run({ [session.inputNames[0]]: new ort.Tensor("float16", input, dims) });
  return output[session.outputNames[0]].data as ModelOutput;
}

export function loadSession(model: ChekiModelName) {
  return sessions[model] ??= timed("load", async () => createSession(await loadRuntime(), model, "wasm")).catch((error) => {
    delete sessions[model];
    throw error;
  });
}

export async function runChekiModel(model: ChekiModelName, input: Uint16Array, dims: number[]): Promise<ModelOutput> {
  if (model === "upscale" || (live && model === "pose")) {
    const gpu = await loadGpuSession(model);
    const output = gpu && await run(gpu.ort, gpu.session, input, dims).catch((error) => dropGpu(model, error));
    if (output) {
      if (live) liveBackend = "webgpu";
      return output;
    }
  }
  if (live) liveBackend = "wasm";
  const [ort, session] = await Promise.all([loadRuntime(), loadSession(model)]);
  return run(ort, session, input, dims);
}
