export const CANCELLED = "Given up";

/** The job in work, and the ones nobody wants any more. A job may be given up before its turn has come. */
let running: number | null = null;
const stopped = new Set<number>();
export const stopJob = (id: number) => { stopped.add(id); };

function throwIfStopped(id: number) {
  if (stopped.has(id)) throw new Error(CANCELLED);
}

export async function interruptible<T>(id: number, task: () => Promise<T>) {
  running = id;
  try {
    throwIfStopped(id);
    const result = await task();
    throwIfStopped(id);
    return result;
  } catch (error) {
    throwIfStopped(id);
    throw error;
  } finally {
    running = null;
    stopped.delete(id);
  }
}

/** A place between two steps where a job can end early. */
export async function checkpoint() {
  if (running === null) return;
  const id = running;
  await new Promise((resolve) => setTimeout(resolve));
  throwIfStopped(id);
}
