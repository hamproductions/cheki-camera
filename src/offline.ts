import { $, errorText, notify } from "./ui/dom";

declare const __VERSION__: string;

const UPDATE_CHECK_MS = 15 * 60_000;

type InstallEvent = Event & { prompt: () => Promise<void> };
type WorkerMessage = { type: "offline-progress"; done: number; total: number } | { type: "offline-error"; message: string } | { type: "offline-ready" };

const KEEP_ALIVE_MS = 30_000;

const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(0);

let failure = "The download was interrupted.";
let progress: { done: number; total: number } | null = null;
let requestedAt = 0;
const listeners = new Set<() => void>();

export const modelDownload = {
  get: () => progress,
  subscribe: (listener: () => void) => { listeners.add(listener); }
};

function track(next: typeof progress) {
  progress = next;
  listeners.forEach((listener) => listener());
}

function say(state: "loading" | "ready" | "update" | "failed", text: string) {
  if (state !== "loading") track(null);
  const status = $("offline-status");
  status.dataset.state = state;
  status.textContent = text;
  $("offline-details").hidden = state !== "failed";
  $("offline-detail").textContent = failure;
  $("offline-progress").hidden = $("offline-download").hidden = true;
  $("offline-retry").hidden = state !== "failed";
}

function failed(registration?: ServiceWorkerRegistration) {
  say("failed", registration?.active ? "Works offline, but the update failed. Try again." : "Couldn't set up offline use. Try again.");
}

async function requestAssets() {
  requestedAt = performance.now();
  (await navigator.serviceWorker.ready).active?.postMessage({ type: "offline-fill" });
}

let applying = false;

function offerUpdate(next: ServiceWorker) {
  say("update", "Update ready.");
  $("update-status").textContent = "Update ready.";
  const button = $<HTMLButtonElement>("offline-update");
  button.hidden = false;
  button.onclick = () => {
    applying = true;
    button.disabled = true;
    next.postMessage({ type: "skip-waiting" });
  };
  notify("Update ready. Open Settings to update.");
}

function follow(registration: ServiceWorkerRegistration) {
  const next = registration.installing ?? registration.waiting;
  if (!next) return registration.active ? undefined : failed();
  const update = () => {
    if (next.state === "redundant") failed(registration);
    else if (next.state === "activated") return;
    else if (next.state === "installed" && registration.active && registration.active !== next) offerUpdate(next);
    else say("loading", "Setting up offline use…");
  };
  next.onstatechange = update;
  update();
}

function showProgress({ data }: MessageEvent<WorkerMessage>) {
  if (data.type === "offline-ready") {
    if ($("offline-status").dataset.state !== "update") say("ready", "Ready to use offline");
    return;
  }
  if (data.type === "offline-error") {
    failure = data.message;
    track(null);
    notify("Couldn't download for offline use. Open Settings to try again.");
    return;
  }
  say("loading", `Downloading… ${megabytes(data.done)} of ${megabytes(data.total)} MB`);
  const bar = $<HTMLProgressElement>("offline-progress");
  bar.value = data.done / data.total;
  bar.hidden = $("offline-download").hidden = false;
  track(data.done < data.total ? { done: data.done, total: data.total } : null);
  if (performance.now() - requestedAt > KEEP_ALIVE_MS) requestAssets();
}

async function prepare() {
  $("app-version").textContent = __VERSION__;
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    say("failed", "Offline use only works on a secure page (https://).");
    $("offline-retry").hidden = $("offline-details").hidden = true;
    return;
  }
  say("loading", "Setting up offline use…");
  try {
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (applying) location.reload(); });
    const registration = await navigator.serviceWorker.register("sw.js");
    registration.onupdatefound = () => follow(registration);
    follow(registration);
    requestAssets();
    const check = () => { if (registration.active && !registration.installing && !registration.waiting) registration.update().catch((error) => console.warn("Update check failed", error)); };
    const status = $("update-status");
    $("check-update").onclick = async () => {
      if (registration.waiting) return offerUpdate(registration.waiting);
      status.textContent = "Checking…";
      try {
        await registration.update();
        const next = registration.installing ?? registration.waiting;
        status.textContent = next ? "Downloading update…" : "Up to date";
      } catch (error) {
        status.textContent = navigator.onLine ? "Couldn't check. Try again." : "You're offline.";
        console.warn("Update check failed", error);
      }
    };
    check();
    setInterval(check, UPDATE_CHECK_MS);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
  } catch (error) {
    console.warn("Offline preparation failed", error);
    failure = errorText(error);
    failed();
  }
}

export function setUpOffline() {
  const install = $<HTMLButtonElement>("install");
  let prompt: InstallEvent | null = null;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    prompt = event as InstallEvent;
    install.hidden = false;
  });
  window.addEventListener("appinstalled", () => { install.hidden = true; });
  install.addEventListener("click", async () => {
    install.hidden = true;
    await prompt?.prompt();
    prompt = null;
  });
  $("offline-retry").addEventListener("click", prepare);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", showProgress);
    navigator.serviceWorker.startMessages();
  }
  prepare();
}
