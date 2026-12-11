declare const __SHELL__: string[];
declare const __SHELL_CACHE__: string;
declare const __ASSET_CACHE__: string;
declare const __OFFLINE__: boolean;

type ExtendableEvent = Event & { waitUntil: (work: Promise<unknown>) => void };
type FetchLikeEvent = Event & { request: Request; respondWith: (response: Promise<Response>) => void };
type Manifest = { assets: { url: string; size: number }[] };

const worker = self as unknown as {
  location: Location;
  skipWaiting: () => Promise<void>;
  clients: {
    claim: () => Promise<void>;
    matchAll: (options: { includeUncontrolled: boolean }) => Promise<{ postMessage: (message: unknown) => void }[]>;
  };
  addEventListener: <T extends Event>(type: string, listener: (event: T) => void) => void;
};

const COMPLETE = "/cache-complete";

async function broadcast(message: unknown) {
  for (const client of await worker.clients.matchAll({ includeUncontrolled: true })) client.postMessage(message);
}

async function download(url: string, onBytes: (count: number) => void) {
  const response = await fetch(url, { cache: "reload" });
  if (!response.ok || !response.body) throw new Error(`${url} returned ${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    chunks.push(part.value as Uint8Array<ArrayBuffer>);
    onBytes(part.value.length);
  }
  return new Response(new Blob(chunks), { headers: response.headers });
}

async function digest(cache: Cache, urls: string[]) {
  const parts: BlobPart[] = [];
  for (const url of urls) parts.push(url, await (await cache.match(url))!.blob());
  const hash = await crypto.subtle.digest("SHA-256", await new Blob(parts).arrayBuffer());
  return Array.from(new Uint8Array(hash, 0, 6), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fill(name: string, urls: string[], onBytes: (count: number) => void = () => {}) {
  const cache = await caches.open(name);
  if (await cache.match(COMPLETE)) return;
  for (const url of urls) {
    const hit = await cache.match(url);
    if (hit) onBytes((await hit.blob()).size);
    else await cache.put(url, await download(url, onBytes));
  }
  if (!name.endsWith(`-${await digest(cache, urls)}`)) {
    await caches.delete(name);
    throw new Error("Files changed during download");
  }
  await cache.put(COMPLETE, new Response());
}

async function install() {
  await fill(__SHELL_CACHE__, __SHELL__);
  const list = await (await caches.open(__SHELL_CACHE__)).match("/assets.json");
  const { assets } = (await list!.json()) as Manifest;
  const total = assets.reduce((sum, asset) => sum + asset.size, 0);
  let done = 0, reported = -1;
  await fill(__ASSET_CACHE__, assets.map((asset) => asset.url), (bytes) => {
    done += bytes;
    const step = Math.floor(done / 1_000_000);
    if (step === reported) return;
    reported = step;
    broadcast({ type: "offline-progress", done, total });
  });
}

async function fromCache(request: RequestInfo) {
  for (const name of [__SHELL_CACHE__, __ASSET_CACHE__]) {
    const hit = await (await caches.open(name)).match(request, { ignoreSearch: true });
    if (hit) return hit;
  }
}

worker.addEventListener<ExtendableEvent>("install", (event) => {
  if (!__OFFLINE__) return event.waitUntil(worker.skipWaiting());
  event.waitUntil(install().catch(async (error) => {
    await broadcast({ type: "offline-error", message: error instanceof Error ? error.message : String(error) });
    throw error;
  }));
});

worker.addEventListener<ExtendableEvent>("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith("cheki-camera-") && name !== __SHELL_CACHE__ && name !== __ASSET_CACHE__).map((name) => caches.delete(name))))
    .then(() => worker.clients.claim()));
});

worker.addEventListener<FetchLikeEvent>("fetch", (event) => {
  const { request } = event;
  if (!__OFFLINE__ || request.method !== "GET" || new URL(request.url).origin !== worker.location.origin) return;
  event.respondWith(fromCache(request.mode === "navigate" ? "/index.html" : request).then((hit) => hit ?? fetch(request)));
});
