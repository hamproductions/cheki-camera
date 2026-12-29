const REST_MS = 3000;

let used = -Infinity;
const listeners = new Set<() => void>();

/** The next shot comes before everything else: nothing is made while somebody is shooting. */
export const cameraUse = {
  subscribe: (listener: () => void) => { listeners.add(listener); },
  /** The camera was opened or its shutter pressed. */
  touch: () => {
    used = performance.now();
    listeners.forEach((listener) => listener());
  },
  open: () => !!document.querySelector<HTMLVideoElement>("#video")?.srcObject,
  /** How long everything else still has to wait. */
  busyFor: () => cameraUse.open() ? Math.max(0, used + REST_MS - performance.now()) : 0
};

document.addEventListener("loadstart", ({ target }) => { if (target instanceof HTMLVideoElement) cameraUse.touch(); }, true);
