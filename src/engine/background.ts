export const CANCELLED = "Background pass cancelled";

let cancels = 0;
let running: number | null = null;

/** Taken when a job arrives. A later cancel makes it void, while jobs that arrive after the cancel stay valid. */
export const backgroundTicket = () => cancels;
export const cancelBackground = () => { cancels++; };

function throwIfCancelled(ticket: number) {
  if (ticket !== cancels) throw new Error(CANCELLED);
}

export async function inBackground<T>(ticket: number, task: () => Promise<T>) {
  running = ticket;
  try {
    throwIfCancelled(ticket);
    const result = await task();
    throwIfCancelled(ticket);
    return result;
  } catch (error) {
    throwIfCancelled(ticket);
    throw error;
  } finally {
    running = null;
  }
}

export async function checkpoint() {
  if (running === null) return;
  const ticket = running;
  await new Promise((resolve) => setTimeout(resolve));
  throwIfCancelled(ticket);
}
