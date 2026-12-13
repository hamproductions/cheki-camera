const RELOADED = "cheki-camera-isolation-reload";
const CONTROL_WAIT_MS = 3000;
const FIRST_INSTALL_WAIT_MS = 10_000;

export const pageReady = new Promise<void>((resolve) => {
  const settle = () => {
    console.info(`[isolation] ${self.crossOriginIsolated ? "cross-origin isolated, multi-threaded WASM" : "not isolated, single-threaded WASM"}`);
    resolve();
  };
  const serviceWorker = navigator.serviceWorker;
  if (self.crossOriginIsolated) {
    sessionStorage.removeItem(RELOADED);
    return settle();
  }
  if (!serviceWorker || !window.isSecureContext) return settle();
  const reload = !self.crossOriginIsolated && !sessionStorage.getItem(RELOADED);
  const controlled = () => {
    clearTimeout(timeout);
    serviceWorker.removeEventListener("controllerchange", controlled);
    if (!reload) return settle();
    sessionStorage.setItem(RELOADED, "1");
    location.reload();
  };
  const timeout = setTimeout(() => {
    serviceWorker.removeEventListener("controllerchange", controlled);
    settle();
  }, reload ? FIRST_INSTALL_WAIT_MS : CONTROL_WAIT_MS);
  if (serviceWorker.controller) controlled();
  else serviceWorker.addEventListener("controllerchange", controlled);
});
