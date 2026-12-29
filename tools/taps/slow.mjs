/**
 * Slows the page's process down like a weaker processor, workers included, by stopping it for most of every hundredth of
 * a second: slow.mjs <factor> [process numbers]. Only touches pages of the browser that the parent of this process started.
 */
import { pageProcesses } from "./processes.mjs";

const factor = Number(process.argv[2]), known = new Set(process.argv.slice(3).map(Number)), PERIOD = 10, RESCAN_MS = 400;
const nap = new Int32Array(new SharedArrayBuffer(4)), sleep = (ms) => Atomics.wait(nap, 0, 0, ms);

const signal = (pids, name) => { for (const pid of pids) try { process.kill(pid, name); } catch {} };
let found = [], scanned = 0;
const quit = () => { signal(found, "SIGCONT"); process.exit(0); };
process.on("SIGTERM", quit);
process.on("SIGINT", quit);

function turn() {
  if (Date.now() - scanned > RESCAN_MS) {
    signal(found, "SIGCONT");
    found = pageProcesses(process.ppid, known).map(({ pid }) => pid);
    scanned = Date.now();
  }
  for (let i = 0; i < 20; i++) {
    signal(found, "SIGSTOP");
    sleep(PERIOD * (1 - 1 / factor));
    signal(found, "SIGCONT");
    sleep(PERIOD / factor);
  }
  try { process.kill(process.ppid, 0); } catch { quit(); }
  setImmediate(turn);
}
turn();
