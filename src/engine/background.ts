export const CANCELLED = "Background pass cancelled";

let running = false;
let cancelled = false;

export const requestBackground = () => { cancelled = false; };
export const cancelBackground = () => { cancelled = true; };

function throwIfCancelled() {
  if (cancelled) throw new Error(CANCELLED);
}

export async function inBackground<T>(task: () => Promise<T>) {
  running = true;
  try {
    throwIfCancelled();
    const result = await task();
    throwIfCancelled();
    return result;
  } catch (error) {
    throwIfCancelled();
    throw error;
  } finally {
    running = false;
  }
}

export async function checkpoint() {
  if (!running) return;
  await new Promise((resolve) => setTimeout(resolve));
  throwIfCancelled();
}
