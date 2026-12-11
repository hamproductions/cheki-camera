import { build } from "esbuild";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const out = join(dist, "qa");
const APP_TAG = '<script type="module" src="/app.js"></script>';
const MANIFEST_TAG = '<link rel="manifest" href="/manifest.webmanifest">';

const html = await readFile(join(dist, "index.html"), "utf8");
if (!html.includes(APP_TAG) || !html.includes(MANIFEST_TAG)) throw new Error("dist/index.html changed shape; update tools/ui-stress.mjs");

const built = (await stat(join(dist, "app.js"))).mtimeMs;
const sources = await Promise.all(["src", "public"].map(async (folder) => (await readdir(join(root, folder), { recursive: true })).map((file) => join(folder, file))));
const newer = [];
for (const file of sources.flat()) {
  const info = await stat(join(root, file));
  if (info.isFile() && info.mtimeMs > built) newer.push(file);
}

await mkdir(out, { recursive: true });
await writeFile(join(out, "index.html"), html
  .replace(APP_TAG, '<script type="module" src="/qa/bootstrap.js"></script>')
  .replace(MANIFEST_TAG, "")
  .replace("<title>", "<title>QA "));
await build({ absWorkingDir: root, entryPoints: ["tools/ui-stress/bootstrap.ts"], outfile: join(out, "bootstrap.js"), bundle: true, format: "esm", target: "es2022", logLevel: "warning" });

if (newer.length) console.warn(`STALE dist: ${newer.length} source files are newer than dist/app.js. Run "bun run build", then rerun this script.`);
console.log("Staged: http://127.0.0.1:3201/qa/index.html?data=worst  (data=demo|worst|empty|one|failed|many, chrome=0 hides the switcher)");
