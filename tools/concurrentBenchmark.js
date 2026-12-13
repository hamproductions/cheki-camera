const LIVE_SIDE = 480;
const IDLE_FRAMES = 30;
const FRAME_MS = 1000 / 30;
const SETTINGS = { format: "cheki", chekiType: "auto", quad: null, turns: 0, photoOnly: false, enhance: true, beauty: false, upscale: true, foil: "none" };

const quantile = (values, q) => values.length ? Math.round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]) : null;
const summary = (values) => ({ n: values.length, medianMs: quantile(values, 0.5), p95Ms: quantile(values, 0.95), maxMs: quantile(values, 1) });

function engine(name) {
  const worker = new Worker("/worker.js", { name });
  const pending = new Map();
  let next = 0;
  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    if (!request || data.progress) return;
    pending.delete(data.id);
    if ("error" in data) request.reject(new Error(data.error));
    else request.resolve(data.result);
  };
  worker.onerror = (event) => pending.forEach((request) => request.reject(new Error(event.message)));
  const call = (body, transfer = []) => new Promise((resolve, reject) => {
    pending.set(++next, { resolve, reject });
    worker.postMessage({ ...body, id: next }, transfer);
  });
  return { call, stop: () => worker.terminate() };
}

async function timed(task) {
  const started = performance.now();
  const result = await task();
  return { result, ms: performance.now() - started };
}

async function measure(split, original, preview) {
  const live = engine(split ? "role=live" : "");
  const still = split ? engine("") : live;
  const frameOnce = async () => {
    const frame = await createImageBitmap(preview);
    return timed(() => live.call({ type: "live", frame }, [frame]));
  };
  try {
    const warm = await timed(() => live.call({ type: "warm" }));
    const first = await frameOnce();
    if (split) await still.call({ type: "warm" });
    const idle = [];
    for (let i = 0; i < IDLE_FRAMES; i++) idle.push((await frameOnce()).ms);
    let done = false;
    const processing = timed(() => still.call({ type: "process", input: { id: crypto.randomUUID(), original, settings: SETTINGS, formatChosen: false, analyses: {} } })).finally(() => { done = true; });
    const during = [];
    let inside = 0;
    while (!done) {
      const { ms } = await frameOnce();
      during.push(ms);
      if (!done) inside++;
      await new Promise((resolve) => setTimeout(resolve, FRAME_MS));
    }
    return {
      liveWarmMs: Math.round(warm.ms),
      firstFrameMs: Math.round(first.ms),
      backend: first.result.backend,
      stillMs: Math.round((await processing).ms),
      liveIdle: summary(idle),
      liveResponsesBeforeStillFinished: inside,
      liveDuringStill: summary(during)
    };
  } finally {
    live.stop();
    if (still !== live) still.stop();
  }
}

export async function run() {
  const names = await (await fetch("/bench/scenes.json")).json();
  const scenes = [];
  for (const name of names) {
    const original = await (await fetch(`/bench/scenes/${name}`)).blob();
    const bitmap = await createImageBitmap(original);
    const scale = LIVE_SIDE / Math.max(bitmap.width, bitmap.height);
    const preview = await createImageBitmap(bitmap, { resizeWidth: Math.round(bitmap.width * scale), resizeHeight: Math.round(bitmap.height * scale) });
    scenes.push({ scene: name.slice(0, 8), sharedWorker: await measure(false, original, preview), isolatedWorkers: await measure(true, original, preview) });
  }
  const report = { note: "Real models on staged photos in this browser. Not phone or live-camera timing. Warm times depend on the HTTP and service worker cache state. sharedWorker reproduces the single queue, not the old UI pause.", crossOriginIsolated, userAgent: navigator.userAgent, scenes };
  globalThis.concurrentReport = report;
  console.log(JSON.stringify(report));
  return report;
}
