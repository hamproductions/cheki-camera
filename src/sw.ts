import { hasF16Gpu } from "./engine/gpu";

declare const __SHELL__: string[];
declare const __SHELL_CACHE__: string;
declare const __ASSET_CACHE__: string;
declare const __GPU_CACHE__: string;
declare const __HEADERS__: Record<string, string>;
declare const __OFFLINE__: boolean;

type ExtendableEvent = Event & { waitUntil: (work: Promise<unknown>) => void };
type FetchLikeEvent = ExtendableEvent & { request: Request; respondWith: (response: Promise<Response>) => void };
type MessageLikeEvent = ExtendableEvent & { data: { type?: string } };
type Asset = { url: string; size: number; hash: string };
type Group = { cache: string; assets: Asset[] };
type Manifest = { core: Group; gpu: Group };

const worker = self as unknown as {
  location: Location;
  registration: ServiceWorkerRegistration;
  skipWaiting: () => Promise<void>;
  clients: {
    claim: () => Promise<void>;
    matchAll: (options: { includeUncontrolled: boolean }) => Promise<{ postMessage: (message: unknown) => void }[]>;
  };
  addEventListener: <T extends Event>(type: string, listener: (event: T) => void) => void;
};

const COMPLETE = "cache-complete";
const CACHES = [__SHELL_CACHE__, __ASSET_CACHE__, __GPU_CACHE__];

const inflight = new Map<string, Promise<void>>();
const received = new Map<string, number>();
let wanted: Asset[] = [];
let reported = -1;
let filling: Promise<void> | null = null;

async function broadcast(message: unknown) {
  for (const client of await worker.clients.matchAll({ includeUncontrolled: true })) client.postMessage(message);
}

const errorMessage = (error: unknown) => ({ type: "offline-error", message: error instanceof Error ? error.message : String(error) });

function report() {
  const total = wanted.reduce((sum, asset) => sum + asset.size, 0);
  const done = wanted.reduce((sum, asset) => sum + (received.get(asset.url) ?? 0), 0);
  const step = Math.floor(done / 1_000_000);
  if (!total || step === reported) return;
  reported = step;
  broadcast({ type: "offline-progress", done, total });
}

const counter = (url: string) => new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
  transform: (chunk, controller) => {
    received.set(url, (received.get(url) ?? 0) + chunk.length);
    report();
    controller.enqueue(chunk);
  }
});

function save(name: string, url: string, share?: (response: Response) => void) {
  const done = (async () => {
    received.delete(url);
    const response = await fetch(url, { cache: "reload" });
    if (!response.ok || !response.body) throw new Error(`Couldn't load ${url} (error ${response.status})`);
    const { headers } = response;
    let body = response.body.pipeThrough(counter(url));
    if (share) {
      const [kept, shared] = body.tee();
      body = kept;
      share(new Response(shared, { headers }));
    }
    await (await caches.open(name)).put(url, new Response(body, { headers }));
  })().catch((error) => {
    received.delete(url);
    throw error;
  }).finally(() => inflight.delete(url));
  inflight.set(url, done);
  return done;
}

async function sha(parts: BlobPart[]) {
  const hash = await crypto.subtle.digest("SHA-256", await new Blob(parts).arrayBuffer());
  return Array.from(new Uint8Array(hash, 0, 6), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Takes a file over from an earlier version when it is the same, so that an update only downloads what changed. */
async function reuse(name: string, url: string, hash: string) {
  for (const other of await caches.keys()) {
    if (other === name || !other.startsWith("cheki-camera-")) continue;
    const hit = await (await caches.open(other)).match(url);
    const blob = await hit?.blob();
    if (!hit || !blob || await sha([blob]) !== hash) continue;
    await (await caches.open(name)).put(url, new Response(blob, { headers: hit.headers }));
    return true;
  }
  return false;
}

async function fill(name: string, files: { url: string; hash?: string }[], intact: (blobs: BlobPart[]) => Promise<boolean> = async () => true) {
  const cache = await caches.open(name);
  if (await cache.match(COMPLETE)) return;
  const parts: BlobPart[] = [];
  for (const { url, hash } of files) {
    if (!await cache.match(url) && !(hash && !inflight.has(url) && await reuse(name, url, hash).catch(() => false))) await (inflight.get(url) ?? save(name, url));
    const blob = await (await cache.match(url))!.blob();
    if (hash && await sha([blob]) !== hash) {
      await cache.delete(url);
      throw new Error("The app was updated during the download. Try again.");
    }
    if (!hash) parts.push(url, blob);
    received.set(url, blob.size);
    report();
  }
  if (!await intact(parts)) {
    await caches.delete(name);
    throw new Error("The app was updated during the download. Try again.");
  }
  await cache.put(COMPLETE, new Response());
}

let manifest: Promise<Manifest> | null = null;

function readManifest() {
  return manifest ??= caches.open(__SHELL_CACHE__)
    .then(async (cache) => (await cache.match("assets.json"))!.json() as Promise<Manifest>)
    .catch((error) => {
      manifest = null;
      throw error;
    });
}

function fillAssets() {
  return filling ??= (async () => {
    const { core, gpu } = await readManifest();
    const groups = await hasF16Gpu().catch(() => false) ? [core, gpu] : [core];
    wanted = groups.flatMap((group) => group.assets);
    reported = -1;
    for (const group of groups) await fill(group.cache, group.assets);
  })().finally(() => { filling = null; });
}

async function install() {
  await fill(__SHELL_CACHE__, __SHELL__.map((url) => ({ url })), async (parts) => __SHELL_CACHE__.endsWith(`-${await sha(parts)}`));
  if (worker.registration.active) await fillAssets();
  else await worker.skipWaiting();
}

async function fromCache(request: RequestInfo) {
  for (const name of CACHES) {
    const hit = await (await caches.open(name)).match(request, { ignoreSearch: true });
    if (hit) return hit;
  }
}

async function respond(event: FetchLikeEvent) {
  const { request } = event;
  const hit = await fromCache(request.mode === "navigate" ? "index.html" : request);
  if (hit) return hit;
  const { core, gpu } = await readManifest().catch(() => ({ core: null, gpu: null }));
  const requested = request.url.split("?")[0];
  const matches = (asset: Asset) => new URL(asset.url, worker.location.href).href === requested;
  const group = [core, gpu].find((candidate) => candidate?.assets.some(matches));
  if (!group) return fetch(request);
  const { url } = group.assets.find(matches)!;
  const pending = inflight.get(url);
  if (pending) {
    await pending.catch(() => undefined);
    return await fromCache(url) ?? fetch(request);
  }
  return new Promise<Response>((resolve, reject) => event.waitUntil(save(group.cache, url, resolve).catch(reject)));
}

function isolated(response: Response) {
  if (!response.status) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(__HEADERS__)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

worker.addEventListener<ExtendableEvent>("install", (event) => {
  if (!__OFFLINE__) return event.waitUntil(worker.skipWaiting());
  event.waitUntil(install().catch(async (error) => {
    await broadcast(errorMessage(error));
    throw error;
  }));
});

worker.addEventListener<ExtendableEvent>("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith("cheki-camera-") && !CACHES.includes(name)).map((name) => caches.delete(name))))
    .then(() => worker.clients.claim()));
});

worker.addEventListener<MessageLikeEvent>("message", (event) => {
  if (event.data.type === "skip-waiting") return event.waitUntil(worker.skipWaiting());
  if (event.data.type !== "offline-fill") return;
  event.waitUntil((__OFFLINE__ ? fillAssets() : Promise.resolve())
    .then(() => broadcast({ type: "offline-ready" }), (error) => broadcast(errorMessage(error))));
});

worker.addEventListener<FetchLikeEvent>("fetch", (event) => {
  const { request } = event;
  if (!__OFFLINE__ || request.method !== "GET" || new URL(request.url).origin !== worker.location.origin) return;
  event.respondWith(respond(event).then(isolated));
});
