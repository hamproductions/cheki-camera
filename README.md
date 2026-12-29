# Cheki Camera

Scan cheki and bromides in the browser: capture or import, correct, enhance, export. Everything runs and stays on the device. No account, no backend.

## Requirements

Node 22 and Bun 1.3 (package install and script runner).

## Commands

```sh
bun install --frozen-lockfile
bun run dev        # watch, rebuild, serve on http://localhost:3200 (offline serving disabled)
bun run build      # typecheck, then static output in dist/
bun run serve      # serve dist/
bun run start      # build, then serve
```

`PORT` and `HOST` override `3200` and `127.0.0.1`.

## Shared imaging changes

The standalone app owns its imaging snapshot. Oshi Diary keeps a checked copy of portable algorithms, with separate web and native pixel adapters. Neither app needs the other checkout to build or run.

From this checkout, with Oshi Diary beside it:

```sh
bun run sync:main          # dry run
bun run sync:main --write  # apply safe shared-source updates
bun run sync:main --check  # compare both checkouts
```

Use `--target /path/to/oshi-diary` for another location. The manifest in Oshi Diary records shared-file hashes and reviewed platform adaptations. Local conflicts, new unclassified imaging files and changed platform adaptations stop writes. Native adapters are never overwritten. Port adaptation changes explicitly, then update their reviewed hashes. Run both projects' checks after synchronization; source equality does not establish device parity.

## Static hosting

Upload `dist/` to any folder of an origin (asset paths are relative). Pushing to `main` deploys to GitHub Pages ([workflow](.github/workflows/pages.yml)).

GitHub Pages cannot set headers, so the service worker adds the isolation and security headers below to everything it serves and reloads the first visit once. Without a service worker the app runs single-threaded. Other hosts should:

- serve over HTTPS (camera, service worker and install require a secure context; `localhost` is exempt);
- send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Without them inference still runs, single-threaded;
- send the `Content-Security-Policy` from `scripts/headers.mjs` on every file, worker scripts included. Without it nothing stops a dependency from contacting another origin;
- send these MIME types: `.js` and `.mjs` as `text/javascript`, `.wasm` as `application/wasm`, `.webmanifest` as `application/manifest+json`;
- not cache files as immutable, because file names are not hashed (`Cache-Control: no-cache`).

`dist/_headers` carries the headers for hosts that read it ([Netlify](https://docs.netlify.com/manage/routing/headers/), [Cloudflare Pages](https://developers.cloudflare.com/pages/configuration/headers/)). Cloudflare Pages caps a file at [25 MiB](https://developers.cloudflare.com/pages/platform/limits/), and the WebGPU runtime `ort-wasm-simd-threaded.asyncify.wasm` is 27.4 MiB, so it cannot be hosted there unchanged.

nginx:

```nginx
location / {
  root /srv/cheki-camera;
  add_header Cross-Origin-Opener-Policy same-origin always;
  add_header Cross-Origin-Embedder-Policy require-corp always;
  add_header Cache-Control no-cache always;
  add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'" always;
  types {
    text/html html;
    text/css css;
    text/javascript js mjs;
    application/json json;
    application/manifest+json webmanifest;
    application/wasm wasm;
    image/png png;
    application/octet-stream onnx tflite;
  }
}
```

## Local only

The Content Security Policy limits network connections to the app's own origin. A worker takes its policy from the headers of its own script ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy#csp_in_workers)), so the headers must cover `worker.js`, `sw.js` and `onnxruntime/*.mjs`. The policy has to allow:

- `'unsafe-eval'`: WebAssembly, and the `Function()` calls in the OpenCV and ONNX Runtime builds and in the app's runtime imports;
- `blob:` and `data:`: photos, textures and runtime workers;
- inline styles: the foil effect injects a `<style>` element.

MediaPipe's usage logging is removed from the vendored bundle ([patch](assets/vendor/mediapipe/README.md)).

## Offline updates

On the first visit the service worker takes control once the shell is cached, then downloads the runtime assets, sharing each download with the app; the WebGPU runtime is fetched only on devices that can use it. An update installs only after its shell and all runtime assets are cached and match the build hashes. An interrupted download resumes on the next visit, and the previous version keeps working until then. A downloaded update applies after every app window is closed. Both versions are stored in the meantime.

Cached files keep the headers they were downloaded with, so a header-only change reaches installed apps only together with a change to a shell file and to a runtime asset.

## Layout

| Path | Contents |
|---|---|
| `src/imaging/` | Imaging algorithms, a maintained source snapshot ([provenance](src/imaging/PROVENANCE.md)) |
| `src/engine/` | Image worker and its browser adapters (codec, model runtime, face detector), full-size rendering, burst merging and the PNG writer |
| `src/live/` | Live outline: model detection plus optical-flow tracking |
| `src/effects/` | Photo gloss, original-color metallic signature reflection and mask editing |
| `src/censor/` | Local face detection, editable circles and brushes, blur/pixelate/mosaic |
| `src/ui/` | Camera, gallery, viewer and editor screens, navigation stack and zoom ([design system](design-system.md)) |
| `assets/models/` | ONNX models |
| `assets/models-web/` | The same models prepared for faster loading in the browser ([how](assets/models-web/README.md)) |
| `assets/vendor/` | OpenCV.js and MediaPipe browser runtimes |
| `public/` | HTML, CSS, manifest, icons |

ONNX Runtime files are copied from `node_modules/onnxruntime-web` at build time. The build fails if any source or asset resolves outside this folder.

## Data

Photos live in IndexedDB (`cheki-camera`): original, extra frames of the shot or the picture merged from them, plain crop, finished output (both for the screen, 1800 px long when cut from a photo), settings, signature mask and editable censor regions. A change appears in the app only after it has been written. Browsers can still evict site storage, so export anything you want to keep.

## Saved files

Save writes a lossless PNG for each print. Nothing on the way from the camera file to it is encoded, and it has no size limit.

1. `src/engine/fullSize.ts` cuts the print out of the original once more, in one resample, at the resolution the camera delivered (`photo.geometry` says where it was).
2. `src/engine/burst.ts` averages the extra frames of the shot into it. The camera keeps two preview frames taken with each photo when they are at least 70% of its size. Each is aligned on the flat print and left out when it does not line up, is blurred, or shows something else. While the app is idle, a burst is merged into one PNG (`photo.negative`) and its frames are deleted.
3. `src/imaging/cleanPrint.ts` takes the noise out with a small network ([how it was made](assets/models/clean-print.md)), or with [a second one](assets/models/clean-dim.md) when there is much of it, then `src/imaging/crispPrint.ts` undoes the softness of the lens. The order matters: sharpening first would sharpen the noise. If the network can't run, it is tried once more in a new worker with the usual network, smaller tiles and without the graphics chip. Only then the simple filter in `src/imaging/clarity.ts` takes over; the photo page and the message after saving say so, and such a photo does not count as saved.
4. `src/engine/saveFile.ts` adds the censor, then the shine, a strip at a time, and `src/engine/png.ts` writes the file.

The PNG carries the capture date, the print's real size as resolution, and Display P3 when the original has it. The location is not copied. JPEG is offered under Other formats for sharing; it is limited to 16.7 megapixels, which is what one canvas may hold in Safari.

A print shown in fewer than 640 px is cleaned first and then enlarged by the upscaler when Upscale is on (`src/imaging/enlarge.ts`), since the upscaler takes grain for texture and draws it out. Its stored output is then the largest version and is what gets saved.

Several prints are saved with one tap, each as its own file (`src/saveMany.ts`, `src/handOver.ts`). iPhone and iPad open the share sheet, whose "Save Images" puts them into Photos; groups hold up to 30 files or 250 MB. All other browsers get a row of downloads, 0.4 s apart. Chrome's share sheet is not used, because it takes 10 files and 50 MB at most and has no entry that saves pictures. A print first appears with the simple filter, because that takes no time. While a finished print is open and nobody touches it, the app makes its file ahead of time and swaps the picture on screen for the cleaner one (`photo.crisp`); all other prints get both when they are saved. The files are kept (`src/fileCache.ts`, a database of its own) as long as storage is at most 30% full; those files are dropped first when a photo no longer fits. `photo.saved` holds the key of the version that was saved; the key covers everything a person can change, so an edited print counts as unsaved again and one the app merely upscaled does not. Right before files are handed over each one is checked against the photo, so a censor added meanwhile is never missed.

File names are `cheki-<day taken>-<time taken>-<number>.png`. The number and its four last characters belong to the photo, so saving again gives the same name.

RAW files are opened through the JPEG the camera stored inside them (`openRaw` in `src/photoFile.ts`). Some cameras only store a small one, and the app says so.

## Processing progress

`queue` (`src/queue.ts`) is the only API the UI needs.

```ts
queue.subscribe(listener: () => void)   // called on every change
queue.progress(): Progress | null       // null when idle
queue.busy(): boolean                   // photos are waiting or being made
queue.working(): boolean                // one is being made right now

type Progress = {
  stage: Stage;
  phase: string;     // English label for the stage
  fraction: number;  // 0–1 for the current photo, starts again when the photo was stopped for another one
  photoId: string;
  done: number;      // photos finished in this batch
  total: number;     // photos in this batch, grows when more are added
  download?: { file: string; loaded: number; total: number | null }; // bytes, model files only
};
type Stage = "load" | "decode" | "detect" | "crop" | "upscale" | "beauty" | "denoise" | "balance" | "sharpen" | "encode" | "save";
```

- Overall batch fraction is `(done + fraction) / total`.
- Stages that do not apply are skipped, so `fraction` can jump. `upscale` advances per tile.
- `load` appears when a model or runtime is first needed. `download` is set on model file events; `total` is null if the server sends no `Content-Length`. The OpenCV, MediaPipe and ONNX Runtime files report no bytes.
- The engine preloads OpenCV, the pose and item-type models when the app is idle, and the upscaler on devices with a fast GPU. A photo added during preload waits for at most the step in flight.

## Model errors

A model or runtime that cannot be used makes the engine request reject with `ModelError` (`src/engine/errors.ts`). No fallback crop is produced.

The item-type and upscale models are optional. Without them the photo is still saved: `ProcessResult.skipped` and `Photo.skipped` list `"type"` and/or `"upscale"`, and the viewer shows the skipped step with Retry, which analyses and renders the photo again.

```ts
class ModelError extends Error {
  fault: { reason: "unavailable" | "load"; file: string; detail: string };
}
```

| `reason` | Meaning |
|---|---|
| `unavailable` | The file could not be downloaded (network error or HTTP status in `detail`): ONNX models, `opencv.js`, `opencv.wasm`, the ONNX Runtime module |
| `load` | The file arrived but could not be started; `detail` is the cause. Face detection failures report this reason |

`src/ui/modelCheck.ts` turns it into the message stored on the photo. Retry processes the photo again in a fresh worker. A WebGPU failure other than a missing file falls back to WASM without an error. Face detection used only to turn a print upright stays optional.

## Frame colour

Every Cheki print is judged before Enhance: is the frame white? A white frame under coloured light counts as white.

```ts
photo.frame?: { kind: "white" | "coloured"; confidence: number } | null  // src/imaging/frameDecision.ts
```

| `frame` | Enhance does |
|---|---|
| `white` | White balance from the frame, plus noise reduction and sharpening |
| `coloured` | Noise reduction and sharpening only; colours are left as photographed |
| `null` or missing | No photo window (Bromide, Free, not found), or a photo rendered before this field existed. No white balance |

`confidence` runs from 0.5 (at a limit) to 1. The decision is stored even when Enhance is off.

The decision looks at the frame without ink, glare and clipped pixels (the signature model runs only when pen strokes could change the answer). A frame is `coloured` when it is dark next to the rest of the print, when its colour is far from any plausible light (daylight warm to cool, cyan, pink) after allowing for the cast seen in the photo itself, or when its colour varies like a printed pattern. One image cannot tell pale pink paper from white paper under pink light, so pale tints count as white. Checked patterns on a white base can also count as white.

The same light falls on the frame and on the photo, so the photo gets the full correction of the frame around it, also in the dark (up to 30 times brighter, linear). Skin on 29 prints shot under tinted and dim light ended 2.9 Lab units from the original print on average, 5.6 when the correction was held back inside the photo. Highlights roll off softly above 90% instead of clipping. Bromides and Free pictures have no white frame, so `src/imaging/pictureGain.ts` reads the light from the picture's own greys and whites. That is less exact: on five prints in tinted dim light skin ended 7.9 Lab units off in colour, 14.1 without it.

## Performance

Cleaning and upscaling run on WebGPU when the adapter has `shader-f16`, and cleaning always runs in the background or while a file is made. Without it both run on WASM. A small print is then shown at its own size first and enlarged when it is opened and left alone for a moment, or at the latest when it is saved. Everything that decides crop geometry stays on WASM, so corners are the same on every device.

### Every tap answers at once

The rule: a tap shows its effect within 100 ms and the page is never blocked for more than 200 ms, also while 23 photos of 12 and 24 megapixels are being made on a processor four times slower. What it rests on:

- `src/store.ts` shows every change first and writes it afterwards, in order for each photo. A change that can't be written is taken back on the screen, and only that one.
- `src/looks.ts` has a worker draw the tiles and the picture for the screen. The page never opens a photo at full size.
- `src/queue.ts` makes the open photo first, then its neighbours, then those being saved, then the oldest. A print in work is stopped between two steps when another one is wanted first, when its settings changed, or while somebody is shooting (`src/cameraUse.ts`). The corners it found are kept.
- `src/spare.ts` cleans, enlarges and looks for the signature ahead of time for the open photo only. All others get that when they are opened or saved.
- `src/ui/ownSwipes.ts` takes swipes over photos and the viewfinder for the app. Without it Chrome on Android plays a quick swipe out for about a second and swallows every tap in that time (seen on a Pixel 3a XL: 6 of 6 taps lost, with it 0 of 6).
- Safari runs the models on one thread (`ONE_THREAD` in `src/engine/runtime.ts`), because its WebAssembly compiler closed 6 of 40 pages with three.

Two tests check the rule in the running app, with made-up photos. They tap at their own time, without asking the page whether it is ready, and slow the whole process of the page down, workers included:

```sh
PLAYWRIGHT=<folder of playwright-core> node tools/taps/run.mjs <url> --engine chromium --photos 23 --slow 4   # or webkit
PLAYWRIGHT=<folder of playwright-core> node tools/taps/shots.mjs <url>                                       # ten shots in a row
```

## Live outline benchmark

Live and still processing use separate persistent workers. Camera startup warms the live model ahead of optional enhancement models, and photo processing does not pause detection. Hosts already providing cross-origin isolation headers start model warm-up immediately; other hosts retain service-worker isolation negotiation. The first visit still needs local runtime/model downloads.


```sh
bun run build
node tools/stageBenchmark.mjs <folder of .jpg scene photos>
```

Then, in the running app's console: `(await import('/bench/live.js')).run()`.

## Censoring

Save shows a preview and a Censor before saving entry. Face detection runs locally in a worker; each circle follows the detected face size, with adjustable radius. Circles remain editable after saving. Add, move, remove, brush and erase are available with Blur, Pixelate and Mosaic.

Censor edits apply to previews and to every saved PNG and JPEG. Original downloads are explicitly unedited and uncensored. A changed crop moves the censor with the picture and blocks the viewer and edited exports until it is reviewed. Detection can miss faces; inspect the preview before exporting.

### The censor rule

Nothing on screen or in an export reads a photo's pixels directly. `safeBase(photo)` (`src/safeBase.ts`) returns the only thing renderers accept:

- `image`: the photo with the censor applied;
- `signature`: the ink mask with every censored area cut out;
- `shield`: the censored areas, over which no gloss or reflection is drawn.

`safeSave(photo)` hands the worker everything a saved file is made of; the censor always travels with the original and is drawn before anything else. New viewers, previews and exports take a `SafeBase` or `safeSave`; they must not use `photo.output` or `photo.plain`. The exceptions are the Crop and Censor editors, which need the uncensored picture to edit it, and the explicitly labelled Original download.

### When the crop changes

The censor belongs to the scene in the original photo, not to one crop. Every crop records where its pixels came from (`src/imaging/origin.ts`, `photo.geometry`). On rotate, new corners, Photo only or a format change, `src/censor/carry.ts` lifts the censor into original-photo space, lays it onto the new crop and holds the photo for review; areas that fall outside a crop are remembered and come back with a wider one. When only the app's rendering changed (`PIPELINE_VERSION` in `src/types.ts`), saved photos re-render in the background and the censor moves without asking, unless the new render shows noticeably more of the scene. The review screen shows the moved areas and looks for faces that are still uncovered. If a censor can't be moved (for example one saved before this existed), the photo stays blocked until reviewed.

A new image operation on the crop path must call `derive` from `origin.ts`; without it the crop has no geometry and censored photos are held for review.

