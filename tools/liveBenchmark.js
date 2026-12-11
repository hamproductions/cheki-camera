const LIVE_SIDE = 480;
const REPEATS = 3;
const REPLAY_FRAMES = 90;
const FRAME_MS = 1000 / 30;
const IDLE_RESET_MS = 600;
const SHORT_HIDE_MS = 300;
const LONG_HIDE_MS = 1100;
const SAME_PRINT_SHIFT = 0.25;

const round = (value) => value === null ? null : Math.round(value * 100) / 100;
const quantile = (values, q) => values.length ? round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]) : null;
const summary = (values) => ({ n: values.length, median: quantile(values, 0.5), p95: quantile(values, 0.95), max: quantile(values, 1) });
const cornerError = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const center = (quad) => ({ x: quad.reduce((sum, p) => sum + p.x, 0) / 4, y: quad.reduce((sum, p) => sum + p.y, 0) / 4 });

function samePrint(quad, truth) {
  const a = center(quad), b = center(truth);
  const side = Math.min(...truth.map((p, i) => Math.hypot(p.x - truth[(i + 1) % 4].x, p.y - truth[(i + 1) % 4].y)));
  return Math.hypot(a.x - b.x, a.y - b.y) <= side * SAME_PRINT_SHIFT;
}

async function fetchOk(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} returned ${response.status}. Run stageBenchmark.mjs after building.`);
  return response;
}

function engine(flags) {
  const worker = new Worker("/worker.js", { name: flags });
  const pending = new Map();
  let next = 0;
  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    if (!request || "phase" in data) return;
    pending.delete(data.id);
    if ("error" in data) request.reject(new Error(data.error));
    else request.resolve(data.result);
  };
  worker.onerror = (event) => pending.forEach((request) => request.reject(new Error(event.message)));
  const call = (body, transfer = []) => new Promise((resolve, reject) => {
    pending.set(++next, { resolve, reject });
    worker.postMessage({ ...body, id: next }, transfer);
  });
  return {
    warm: () => call({ type: "warm" }),
    live: async (source) => {
      const frame = await createImageBitmap(source);
      const sent = performance.now();
      const result = await call({ type: "live", frame }, [frame]);
      return { ...result, roundTrip: performance.now() - sent };
    },
    stop: () => worker.terminate()
  };
}

async function loadScenes() {
  const names = await (await fetchOk("/bench/scenes.json")).json();
  return Promise.all(names.map(async (name) => {
    const bitmap = await createImageBitmap(await (await fetchOk(`/bench/scenes/${name}`)).blob());
    const scale = LIVE_SIDE / Math.max(bitmap.width, bitmap.height);
    return { name: name.slice(0, 8), image: await createImageBitmap(bitmap, { resizeWidth: Math.round(bitmap.width * scale), resizeHeight: Math.round(bitmap.height * scale) }) };
  }));
}

async function neural(backend, scenes) {
  const client = engine(`live=${backend}&track=0`);
  await client.warm();
  const first = await client.live(scenes[0].image);
  const times = [], quads = {};
  let used = first.backend;
  for (let repeat = 0; repeat < REPEATS; repeat++) {
    for (const { name, image } of scenes) {
      const result = await client.live(image);
      times.push(result.roundTrip);
      quads[name] = result.quad;
      used = result.backend;
    }
  }
  client.stop();
  return { backend: used, firstCallMs: round(first.roundTrip), roundTripMs: summary(times), quads };
}

function motion({ width, height }, i) {
  const t = i / REPLAY_FRAMES * Math.PI * 4;
  return new DOMMatrix()
    .translate(width / 2 + 25 * Math.sin(t), height / 2 + 18 * Math.sin(t * 0.7))
    .rotate(5 * Math.sin(t * 0.8))
    .scale(1 + 0.08 * Math.sin(t * 0.6))
    .translate(-width / 2, -height / 2);
}

function stage(client, image) {
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  return async (matrix, hidden) => {
    const tick = performance.now();
    context.resetTransform();
    context.fillStyle = "#727272";
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (matrix) {
      context.setTransform(matrix);
      context.drawImage(image, 0, 0);
      if (hidden) {
        context.fillStyle = "#727272";
        context.strokeStyle = "#727272";
        context.lineWidth = 8;
        context.beginPath();
        hidden.forEach((p) => context.lineTo(p.x, p.y));
        context.closePath();
        context.fill();
        context.stroke();
      }
    }
    const result = await client.live(canvas);
    await delay(FRAME_MS - (performance.now() - tick));
    return result;
  };
}

async function during(ms, step) {
  const results = [];
  const until = performance.now() + ms;
  while (performance.now() < until) results.push(await step());
  return results;
}

async function replay(client, { name, image }) {
  const show = stage(client, image);
  await delay(IDLE_RESET_MS);
  const rows = [];
  let reference = null;
  let locked = null;
  const truthAt = (matrix) => reference.map((p) => matrix.transformPoint(p));
  const started = performance.now();
  for (let i = 0; i < REPLAY_FRAMES; i++) {
    const matrix = motion(image, i);
    const result = await show(matrix);
    if (!reference && result.quad) {
      reference = result.quad.map((p) => matrix.inverse().transformPoint(p));
      locked = result.target;
    }
    const truth = result.quad && truthAt(matrix);
    rows.push({ ...result, error: truth ? cornerError(result.quad, truth) : null, wrong: !!truth && (!samePrint(result.quad, truth) || result.target !== locked) });
  }
  const seconds = (performance.now() - started) / 1000;
  if (!reference) return { name, failures: ["no print detected in any frame"] };

  const still = motion(image, 0), truth = truthAt(still);
  const isLocked = (result) => !!result.quad && result.target === locked && samePrint(result.quad, truth);
  await show(still);
  const blank = await show(null);
  const afterBlank = await show(still);
  const hidden = await during(SHORT_HIDE_MS, () => show(still, truth));
  const afterHide = await show(still);
  const gone = await during(LONG_HIDE_MS, () => show(still, truth));
  const elsewhere = gone.filter((result) => result.quad && !samePrint(result.quad, truth));
  const afterGone = await show(still);

  const of = (method) => rows.filter((row) => row.method === method);
  const errors = (method) => summary(of(method).filter((row) => row.error !== null).map((row) => row.error));
  const wrongFrames = rows.filter((row) => row.wrong).length;
  const jumped = hidden.filter((result) => result.quad && !samePrint(result.quad, truth)).length;
  const failures = [
    wrongFrames && `${wrongFrames} replay frames on another print or target`,
    blank.quad && "blank frame returned a quad",
    !isLocked(afterBlank) && "target not recovered after a blank frame",
    jumped && `${jumped} frames jumped to another print while target was briefly hidden`,
    !isLocked(afterHide) && "target not recovered after a brief hide",
    !afterGone.quad && "nothing acquired after a long loss"
  ].filter(Boolean);
  return {
    name,
    failures,
    updatesPerSecond: round(REPLAY_FRAMES / seconds),
    framesWithQuad: `${rows.filter((row) => row.quad).length}/${REPLAY_FRAMES}`,
    wrongTargetFrames: wrongFrames,
    trackedMs: summary(of("tracked").map((row) => row.roundTrip)),
    detectedMs: summary(of("detected").map((row) => row.roundTrip)),
    allMs: summary(rows.map((row) => row.roundTrip)),
    trackedErrorPx: errors("tracked"),
    detectedErrorPx: errors("detected"),
    shortHide: { frames: hidden.length, jumped },
    longLoss: { frames: gone.length, otherPrintAcquired: elsewhere.length > 0, afterReturn: isLocked(afterGone) ? "original target" : afterGone.quad ? "new target" : "none" },
    backend: afterGone.backend
  };
}

export async function run() {
  const scenes = await loadScenes();
  const wasm = await neural("wasm", scenes);
  const auto = await neural("auto", scenes);
  const agreementPx = Object.fromEntries(scenes.map(({ name }) => {
    const a = wasm.quads[name], b = auto.quads[name];
    return [name, a && b ? round(cornerError(a, b)) : !a && !b ? "both none" : "ONE MISSING"];
  }));
  const client = engine("live=auto");
  await client.warm();
  await client.live(scenes[0].image);
  const replays = [];
  for (const scene of scenes) replays.push(await replay(client, scene));
  client.stop();
  const report = {
    note: "Still photos and generated similarity-transform replay at 480px. Not live camera or phone proof. The target is the first neural quad of each scene, moved by the known transform; it is not a hand label.",
    crossOriginIsolated,
    userAgent: navigator.userAgent,
    wasm: { ...wasm, quads: undefined },
    auto: { ...auto, quads: undefined },
    gpuVsWasmCornerPx: agreementPx,
    replays
  };
  globalThis.liveReport = report;
  console.log(JSON.stringify(report));
  const failures = replays.flatMap(({ name, failures }) => failures.map((failure) => `${name}: ${failure}`));
  if (failures.length) throw new Error(`Live benchmark failed:\n${failures.join("\n")}`);
  return report;
}
