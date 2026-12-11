import type { EngineRequest, Photo } from "../../src/types";
import { ERROR_PREFIX, ERRORS, fixtures, HELD_PREFIX, Mode, MODES } from "./fixtures";
import { makePictures } from "./images";
import { mountSwitcher } from "./switcher";

const APP_DB = "cheki-camera";
const APP_SCRIPT = "/app.js";

const params = new URLSearchParams(location.search);
const requested = params.get("data") ?? "";
const mode: Mode = Object.hasOwn(MODES, requested) ? requested as Mode : "demo";
const database = `${APP_DB}-qa-${mode}`;

function isolateDatabase() {
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (name, version) {
    return open.call(this, name === APP_DB ? database : name, version);
  };
  IDBFactory.prototype.deleteDatabase = function () {
    throw new Error("QA harness never deletes databases");
  };
}

function seed(photos: Photo[]) {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(APP_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("photos", { keyPath: "id" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (db.name !== database) return reject(new Error(`Refusing to seed ${db.name}`));
      const transaction = db.transaction("photos", "readwrite");
      const store = transaction.objectStore("photos");
      store.clear();
      for (const photo of photos) store.put(photo);
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onabort = () => reject(transaction.error);
    };
  });
}

function stubFixtureJobs() {
  window.Worker = class extends Worker {
    postMessage(message: EngineRequest, options?: Transferable[] | StructuredSerializeOptions) {
      const id = message.type === "process" ? message.input.id : "";
      const reply = (data: object) => setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: { id: message.id, ...data } })));
      if (id.startsWith(ERROR_PREFIX)) reply({ error: ERRORS[id] });
      else if (id.startsWith(HELD_PREFIX)) reply({ phase: "Cropping and enhancing" });
      else super.postMessage(message, options as StructuredSerializeOptions);
    }
  };
}

async function blockServiceWorker() {
  if (!("serviceWorker" in navigator)) return "";
  Object.defineProperty(navigator.serviceWorker, "register", { value: () => Promise.reject(new Error("excluded in QA harness")) });
  const registrations = await navigator.serviceWorker.getRegistrations();
  return registrations.length ? "WARNING: this origin already has a service worker; use an origin that never opened the app." : "";
}

async function start() {
  isolateDatabase();
  const warning = await blockServiceWorker();
  await seed(fixtures(mode, await makePictures()));
  stubFixtureJobs();
  await import(APP_SCRIPT);
  if (params.get("chrome") !== "0") mountSwitcher(mode, warning);
  document.documentElement.dataset.qa = mode;
}

start().catch((error) => {
  console.error(error);
  document.body.textContent = `QA harness failed: ${error instanceof Error ? error.message : String(error)}`;
});
