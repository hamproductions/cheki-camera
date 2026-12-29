import { execFileSync } from "node:child_process";

const PAGE = /--type=renderer|WebKitWebProcess|WPEWebProcess|WebKit\.WebContent/;

/** The processes in which pages of the browser started by `root` run, with their memory in megabytes. On a Mac the system starts Safari's pages, so there they are only told apart by `known`, the numbers noted once the own page was open. */
export function pageProcesses(root, known) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { maxBuffer: 2 ** 25 }).toString().split("\n").map((row) => row.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map(([, pid, parent, rss, command]) => ({ pid: Number(pid), parent: Number(parent), megabytes: Number(rss) / 1024, command }));
  const parents = new Map(rows.map(({ pid, parent }) => [pid, parent]));
  const ours = (pid) => { for (let p = pid; p > 1; p = parents.get(p) ?? 0) if (p === root) return true; return false; };
  return rows.filter(({ pid, command }) => PAGE.test(command) && (ours(pid) || known?.has(pid)));
}

/** Every page of a test browser that runs on this computer, also those of other people's tests. */
export const allPages = () => execFileSync("ps", ["-axo", "pid=,command="], { maxBuffer: 2 ** 25 }).toString().split("\n").filter((row) => PAGE.test(row) && row.includes("ms-playwright")).map((row) => Number(row.trim().split(/\s+/)[0]));
