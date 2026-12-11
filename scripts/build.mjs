import { build as esbuild } from "esbuild";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HEADERS } from "./headers.mjs";

const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));
const dist = join(root, "dist");
const ORT_DIST = "node_modules/onnxruntime-web/dist";
const ORT_FILES = [
  "ort.wasm.min.mjs",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
  "ort.webgpu.min.mjs",
  "ort-wasm-simd-threaded.asyncify.mjs",
  "ort-wasm-simd-threaded.asyncify.wasm"
];
const STATIC_FOLDERS = [["assets/vendor/opencv", "opencv"], ["assets/vendor/mediapipe", "mediapipe"], ["assets/models", "models"]];
const RUNTIME_FOLDERS = ["onnxruntime", ...STATIC_FOLDERS.map(([, to]) => to)];
const SHELL = ["/index.html", "/app.js", "/worker.js", "/face-worker.js", "/tokens.css", "/styles.css", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/assets.json", "/THIRD_PARTY_NOTICES.txt"];

function inside(path) {
  const real = realpathSync(resolve(root, path));
  if (!real.startsWith(root + sep)) throw new Error(`Build input is outside the project: ${path} -> ${real}`);
  return real;
}

async function copy(from, to) {
  await cp(inside(from), join(dist, to), {
    recursive: true,
    filter: (path) => !!inside(path) && !path.endsWith(".md")
  });
}

async function bundle(entry, outfile, options) {
  const { metafile } = await esbuild({
    absWorkingDir: root,
    entryPoints: [`src/${entry}`],
    outfile: join(dist, outfile),
    bundle: true,
    minify: true,
    metafile: true,
    target: "es2022",
    logLevel: "warning",
    ...options
  });
  return Object.keys(metafile.inputs).filter((input) => !input.startsWith("<define:")).map(inside);
}

async function listFiles(folder) {
  const entries = await readdir(join(dist, folder), { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => entry.isDirectory() ? listFiles(`${folder}/${entry.name}`) : [`${folder}/${entry.name}`]));
  return nested.flat().sort();
}

async function digest(urls) {
  const hash = createHash("sha256");
  const sizes = [];
  for (const url of urls) {
    const bytes = await readFile(join(dist, url));
    hash.update(url).update(bytes);
    sizes.push(bytes.length);
  }
  return { hash: hash.digest("hex").slice(0, 12), sizes };
}

export async function build({ offline = true } = {}) {
  await rm(dist, { recursive: true, force: true });
  await mkdir(join(dist, "onnxruntime"), { recursive: true });
  await copy("public", ".");
  for (const [from, to] of STATIC_FOLDERS) await copy(from, to);
  for (const file of ORT_FILES) await copy(`${ORT_DIST}/${file}`, `onnxruntime/${file}`);

  const inputs = (await Promise.all([
    bundle("main.ts", "app.js", { format: "esm" }),
    bundle("engine/worker.ts", "worker.js", { format: "iife" }),
    bundle("censor/faces.worker.ts", "face-worker.js", { format: "iife" })
  ])).flat();

  const assetUrls = (await Promise.all(RUNTIME_FOLDERS.map(listFiles))).flat().map((file) => `/${file}`);
  const assets = await digest(assetUrls);
  const assetCache = `cheki-camera-assets-${assets.hash}`;
  await writeFile(join(dist, "assets.json"), JSON.stringify({ assetCache, assets: assetUrls.map((url, i) => ({ url, size: assets.sizes[i] })) }));
  await writeFile(join(dist, "_headers"), `/*\n${Object.entries(HEADERS).map(([name, value]) => `  ${name}: ${value}\n`).join("")}`);

  const shellCache = `cheki-camera-shell-${(await digest(SHELL)).hash}`;
  inputs.push(...await bundle("sw.ts", "sw.js", {
    format: "iife",
    define: { __SHELL__: JSON.stringify(SHELL), __SHELL_CACHE__: JSON.stringify(shellCache), __ASSET_CACHE__: JSON.stringify(assetCache), __OFFLINE__: String(offline) }
  }));

  const total = assets.sizes.reduce((a, b) => a + b, 0);
  console.log(`dist built: ${new Set(inputs).size} source inputs, all inside the project; ${assetUrls.length} runtime assets, ${(total / 1e6).toFixed(1)} MB`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await build();
