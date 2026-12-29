export const CANCELLED = "Background pass cancelled";

let cancels = 0;
/** What the current job may be stopped by: a cancel of all idle work, or a stop for this one alone. */
let running: { ticket: number | null; id: number } | null = null;
const stopped = new Set<number>();

/** Taken when a job arrives. A later cancel makes it void, while jobs that arrive after the cancel stay valid. */
export const backgroundTicket = () => cancels;
export const cancelBackground = () => { cancels++; };
/** Gives up one job, whether it runs or still waits. */
export const stopJob = (id: number) => { stopped.add(id); };

function throwIfCancelled({ ticket, id }: NonNullable<typeof running>) {
  if (stopped.has(id) || ticket !== null && ticket !== cancels) throw new Error(CANCELLED);
}

/** Without a `ticket` only `stopJob` ends it early. */
export async function interruptible<T>(id: number, ticket: number | null, task: () => Promise<T>) {
  const own = running = { ticket, id };
  try {
    throwIfCancelled(own);
    const result = await task();
    throwIfCancelled(own);
    return result;
  } catch (error) {
    throwIfCancelled(own);
    throw error;
  } finally {
    running = null;
    stopped.delete(id);
  }
}

export async function checkpoint() {
  if (running === null) return;
  const own = running;
  await new Promise((resolve) => setTimeout(resolve));
  throwIfCancelled(own);
}
