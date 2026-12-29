import { execFileSync } from "node:child_process";

const PAGE = /--type=renderer|WebKitWebProcess|WPEWebProcess|WebKit\.WebContent/;

/** The processes in which pages of Playwright's own browsers run that `root` started, with their memory in megabytes. */
export function pageProcesses(root) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { maxBuffer: 2 ** 25 }).toString().split("\n").map((row) => row.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map(([, pid, parent, rss, command]) => ({ pid: Number(pid), parent: Number(parent), megabytes: Number(rss) / 1024, command }));
  const parents = new Map(rows.map(({ pid, parent }) => [pid, parent]));
  const ours = (pid) => { for (let p = pid; p > 1; p = parents.get(p) ?? 0) if (p === root) return true; return false; };
  /** On a Mac the system starts WebKit's pages, so their folder has to tell whose they are. */
  return rows.filter(({ pid, command }) => PAGE.test(command) && (ours(pid) || process.platform === "darwin" && command.includes("ms-playwright/webkit")));
}
