import { build as esbuild } from "esbuild";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { HEADERS } from "./headers.mjs";

const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));
const dist = join(root, "dist");
const VERSION = `${JSON.parse(await readFile(join(root, "package.json"), "utf8")).version} (${(process.env.GITHUB_SHA ?? execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" })).trim().slice(0, 7)})`;
const ORT_DIST = "node_modules/onnxruntime-web/dist";
const ORT_GPU_FILES = [
  "ort.webgpu.min.mjs",
  "ort-wasm-simd-threaded.asyncify.mjs",
  "ort-wasm-simd-threaded.asyncify.wasm"
];
const ORT_FILES = [
  "ort.wasm.min.mjs",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
  ...ORT_GPU_FILES
];
const DOWNLOAD_ORDER = ["onnxruntime/", "models/cheki-pose", "opencv/", "models/bromide", "models/item-type", "models/upscale", "models/", "mediapipe/"];
/** Models rewritten ahead of time replace the shared originals of the same name (`assets/models-web/README.md`). */
const STATIC_FOLDERS = [["assets/vendor/opencv", "opencv"], ["assets/vendor/mediapipe", "mediapipe"], ["assets/models", "models"], ["assets/models-web", "models"]];
const OPENCV = "opencv/4.12.0-release.1/opencv";
/** WebGPU runs the shared original: the prepared copy converts back and forth for processors without 16-bit floats. */
const GPU_MODEL = "cheki-pose.onnx";
const RUNTIME_FOLDERS = ["onnxruntime", ...new Set(STATIC_FOLDERS.map(([, to]) => to))];
const SHELL = ["index.html", "app.js", "worker.js", "face-worker.js", "tokens.css", "styles.css", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "assets.json", "THIRD_PARTY_NOTICES.txt"];
const { "Cache-Control": _, ...SERVED_HEADERS } = HEADERS;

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

/** The vendored OpenCV carries its WebAssembly as text. As a file it is a quarter smaller and compiles while it downloads. The options let the app load it, so that a failed download is noticed. */
async function splitOpenCv() {
  const script = await readFile(join(dist, `${OPENCV}.js`), "latin1");
  const prefix = '"data:application/octet-stream;base64,', start = script.indexOf(`${prefix}AGFzb`), end = script.indexOf('"', start + prefix.length);
  if (start < 0) throw new Error("No embedded WebAssembly in opencv.js");
  const wasm = Buffer.from(script.slice(start + prefix.length, end), "base64");
  await writeFile(join(dist, `${OPENCV}.wasm`), wasm);
  const factory = "return cv(Module);", rest = script.slice(end + 1);
  if (!rest.includes(factory)) throw new Error("No factory call in opencv.js");
  await writeFile(join(dist, `${OPENCV}.js`), `${script.slice(0, start)}"${OPENCV}.wasm"${rest.replace(factory, "return cv(self.openCvOptions || Module);")}`, "latin1");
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
  const files = [];
  for (const url of urls) {
    const bytes = await readFile(join(dist, url));
    hash.update(url).update(bytes);
    files.push({ url, size: bytes.length, hash: createHash("sha256").update(bytes).digest("hex").slice(0, 12) });
  }
  return { hash: hash.digest("hex").slice(0, 12), files };
}

export async function build({ offline = true } = {}) {
  await rm(dist, { recursive: true, force: true });
  await mkdir(join(dist, "onnxruntime"), { recursive: true });
  await copy("public", ".");
  for (const [from, to] of STATIC_FOLDERS) await copy(from, to);
  await splitOpenCv();
  await copy(`assets/models/${GPU_MODEL}`, `models/gpu/${GPU_MODEL}`);
  for (const file of ORT_FILES) await copy(`${ORT_DIST}/${file}`, `onnxruntime/${file}`);

  const modelSizes = Object.fromEntries(await Promise.all((await listFiles("models")).map(async (url) => [url, (await stat(join(dist, url))).size])));
  const inputs = (await Promise.all([
    bundle("main.ts", "app.js", { format: "esm", define: { __VERSION__: JSON.stringify(VERSION) } }),
    bundle("engine/worker.ts", "worker.js", { format: "iife", define: { __MODEL_SIZES__: JSON.stringify(modelSizes) } }),
    bundle("censor/faces.worker.ts", "face-worker.js", { format: "iife" })
  ])).flat();

  const assetUrls = (await Promise.all(RUNTIME_FOLDERS.map(listFiles))).flat();
  const gpuUrls = [...ORT_GPU_FILES.map((file) => `onnxruntime/${file}`), `models/gpu/${GPU_MODEL}`];
  const rank = (url) => DOWNLOAD_ORDER.findIndex((prefix) => url.startsWith(prefix));
  const group = async (name, urls) => {
    const { hash, files } = await digest(urls);
    return { cache: `cheki-camera-${name}-${hash}`, assets: files };
  };
  const core = await group("assets", assetUrls.filter((url) => !gpuUrls.includes(url)).sort((a, b) => rank(a) - rank(b)));
  const gpu = await group("gpu", gpuUrls);
  await writeFile(join(dist, "assets.json"), JSON.stringify({ core, gpu }));
  await writeFile(join(dist, "_headers"), `/*\n${Object.entries(HEADERS).map(([name, value]) => `  ${name}: ${value}\n`).join("")}`);

  const shellCache = `cheki-camera-shell-${(await digest(SHELL)).hash}`;
  inputs.push(...await bundle("sw.ts", "sw.js", {
    format: "iife",
    define: { __SHELL__: JSON.stringify(SHELL), __SHELL_CACHE__: JSON.stringify(shellCache), __ASSET_CACHE__: JSON.stringify(core.cache), __GPU_CACHE__: JSON.stringify(gpu.cache), __HEADERS__: JSON.stringify(SERVED_HEADERS), __OFFLINE__: String(offline) }
  }));

  const megabytes = ({ assets }) => (assets.reduce((sum, asset) => sum + asset.size, 0) / 1e6).toFixed(1);
  console.log(`dist built: ${new Set(inputs).size} source inputs, all inside the project; ${core.assets.length} runtime assets, ${megabytes(core)} MB, plus ${megabytes(gpu)} MB on WebGPU devices`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await build();
