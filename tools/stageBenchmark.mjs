import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const tools = dirname(fileURLToPath(import.meta.url));
const bench = join(tools, "../dist/bench");
if (!process.argv[2]) throw new Error("Usage: node tools/stageBenchmark.mjs <folder of .jpg scene photos>");
const scenes = resolve(process.argv[2]);

await mkdir(bench, { recursive: true });
await cp(join(tools, "liveBenchmark.js"), join(bench, "live.js"));
await cp(join(tools, "concurrentBenchmark.js"), join(bench, "concurrent.js"));
await cp(scenes, join(bench, "scenes"), { recursive: true });
await writeFile(join(bench, "scenes.json"), JSON.stringify((await readdir(scenes)).filter((name) => name.endsWith(".jpg")).sort()));
console.log("Benchmark staged. In the app tab run: (await import('/bench/live.js')).run() or (await import('/bench/concurrent.js')).run()");
