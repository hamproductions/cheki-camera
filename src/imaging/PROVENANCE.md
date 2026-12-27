# Imaging source snapshot

Copied on 2026-12-10 from the Oshi Diary repository: commit `14e2c05b4dc067cec61c2ea182ae37bd5a160a9d` plus its uncommitted imaging changes. This copy is maintained here; nothing at build or run time reads the source repository.

`innerModel.ts` is local code, not a copy: it reads the photo window from the pose model's inner corners. Two files are local adapters, not copies: `chekiRuntime.ts` re-exports `engine/runtime.ts`, and `cropState.ts` keeps only the `ChekiTypeSetting` type the app uses. Model files in `assets/models/` and the vendored runtimes in `assets/vendor/` come from the same snapshot.

| File | Source path | Source SHA-256 (first 12) | Change |
|---|---|---|---|
| `autoCropper.ts` | `src/utils/AutoCropper.web.ts` | `10af8ce82022` | import paths changed; adapted 1 |
| `chekiAnalysis.ts` | `src/imaging/chekiAnalysis.ts` | `dc6145c528dc` | verbatim |
| `chekiMatte.ts` | `src/imaging/chekiMatte.web.ts` | `3202ef0d1938` | verbatim |
| `chekiModel.ts` | `src/imaging/chekiModel.ts` | `118c81e64937` | verbatim |
| `chekiRefine.ts` | `src/imaging/chekiRefine.ts` | `78bef903a1e5` | verbatim |
| `chekiStrips.ts` | `src/imaging/chekiStrips.web.ts` | `d0ae21ca30c0` | verbatim |
| `chekiVision.ts` | `src/imaging/chekiVision.web.ts` | `f14d92586a04` | verbatim |
| `contourQuad.ts` | `src/imaging/contourQuad.ts` | `9e421e20f5c3` | verbatim |
| `cropModes.ts` | `src/imaging/cropModes.ts` | `c5457bae06f8` | verbatim |
| `edgeTrim.ts` | `src/imaging/edgeTrim.ts` | `1a1a4f90ac09` | verbatim |
| `finishPrint.ts` | `src/imaging/finishPrint.ts` | `6c3b97a448fe` | verbatim |
| `frameSupport.ts` | `src/imaging/frameSupport.ts` | `c1d629f106ff` | verbatim |
| `geometry.ts` | `src/imaging/geometry.ts` | `b324358f3087` | verbatim |
| `innerPhoto.ts` | `src/imaging/innerPhoto.ts` | `673a7468cc33` | adapted 2 |
| `itemType.ts` | `src/imaging/itemType.ts` | `465c711d2faf` | verbatim |
| `lineQuad.ts` | `src/imaging/lineQuad.ts` | `4d0e2c44feb6` | verbatim |
| `openCvLines.ts` | `src/imaging/openCvLines.ts` | `ff227dde17cd` | verbatim |
| `openCvScan.ts` | `src/imaging/openCvScan.web.ts` | `262a4936a0c4` | adapted 3 |
| `photoDetect.ts` | `src/imaging/photoDetect.web.ts` | `cd11835a4180` | verbatim |
| `pickPrint.ts` | `src/imaging/pickPrint.ts` | `99ca521e4c9d` | verbatim |
| `printDetect.ts` | `src/imaging/printDetect.ts` | `d941a1b19e73` | verbatim |
| `printEnhance.ts` | `src/imaging/printEnhance.ts` | `310d36e2e3a3` | verbatim |
| `printFilters.ts` | `src/imaging/printFilters.web.ts` | `d5f5bd2f1f1a` | import paths changed |
| `profiles.ts` | `src/imaging/profiles.ts` | `8ee420a344ad` | verbatim |
| `quadOverlap.ts` | `src/imaging/quadOverlap.ts` | `077271bbecc6` | verbatim |
| `raster.ts` | `src/imaging/raster.ts` | `28c0e174f572` | verbatim |
| `referenceDetector.d.ts` | `src/imaging/referenceDetector.d.ts` | `dbdc9225d692` | verbatim |
| `referenceDetector.js` | `src/imaging/referenceDetector.js` | `d8656e33cb82` | verbatim |
| `scan.ts` | `src/imaging/scan.ts` | `dc2327127a50` | verbatim |
| `skinMask.ts` | `src/imaging/skinMask.ts` | `068a97e3013d` | verbatim |
| `upscale.ts` | `src/imaging/upscale.ts` | `60f6e0a0c35d` | verbatim |

## Local adaptations

2026-12-10: the photo window inside a cheki print comes from the pose model, not from edge or film-profile heuristics. The model runs once on the finished print; its inner corners are mapped through its own outer corners onto the print bounds. When no detection fills the print, the window is unknown and nothing is substituted.

| # | File | Change | Local SHA-256 (first 12) |
|---|---|---|---|
| 1 | `autoCropper.ts` | `modelInnerPhoto` replaces `detectInnerPhoto`; `cropVariants` returns the window and honours `enhance: false` | `acb3b6c8e28a` |
| 2 | `innerPhoto.ts` | `InnerPhoto.source` accepts `"model"`; its detectors remain only for the unused `scan.ts` paths | `aece78971907` |
| 3 | `openCvScan.ts` | removed the unused `inner` results | `19f169bd8c1d` |

2026-12-11, speed and enhancement changes. These files now differ from the source hashes above:

- `raster.ts`: `warpQuad` samples without per-pixel allocations; output is bit-identical.
- `upscale.ts`: per-tile progress, a one-entry result cache that expires after 60 s, warm-up. The model is 4xLSDIRCompactC3 (Philip Hofmann, CC BY 4.0), replacing Real-ESRGAN x4v3: on the owner's prints reduced to 400 px it was 2.5 dB closer to the originals with a quarter of the ringing, and did not repaint eyes.
- `printEnhance.ts`: white-balance gain may go down to 0.8, so a channel brighter than the target is pulled down. Frame chroma over 207 cheki crops: median 0.38 to 0.26, maximum 7.4 to 2.8, none above 4 (was 11).
- `skinMask.ts`, `printFilters.ts`: skin smoothing runs on a copy at most 1200 px long, strength 0.8. Stage timing hooks.
- `autoCropper.ts`: removed the unused `detect`, `detectQuad`, `warpCrop`, `cropQuad`, `enhanceImage` and `crop`.
- `chekiVision.ts`: no extra pixel copy. `openCvScan.ts`, `finishPrint.ts`: stage timing hooks.
- `warm.ts`: local file, not a copy.

2026-12-11, red cast on dim prints:

- `printEnhance.ts`: when a gain exceeds 2.5, all three channels are scaled together instead of clipping each one, and the fitted frame colour is limited to the colours observed on the frame. Over 209 cheki crops given a red cast and dimmed, median frame chroma went from 16.5 to 0.63; on the untouched crops the 90th percentile went from 1.26 to 0.61.
- `innerModel.ts`: a second window pass with a 15% margin when the first finds nothing. Windows found: 207 to 208 of 209, and 199 to 206 with the cast.
- `engine/pipeline.ts`: automatic format stays Cheki when the pose model scores the print at 0.85 or more and finds its photo window, whatever the item-type model says. Highest score on 70 Bromide crops: 0.83.

2026-12-11, white or coloured frame:

- `frameColor.ts`, `frameDecision.ts` (local files): coloured frames get no white balance. 209 real cheki are all judged white; painted solid, dark and multicolour frames 72 of 72 coloured; two-tone checks 11 of 16.
- `photoNeutral.ts` (local): inside the photo window the correction stops before the photo's neutrals cross grey. Prints overshooting by more than 1 Lab unit: 120 of 209 before, 0 now.
- `highlights.ts` (local): soft shoulder from 230 to 252 after the gain. Mean share of clipped pixels over the 209: 12.96% before, 0.06% now.
- `printEnhance.ts`: the frame sample excludes pen strokes; gains are blended into the photo window.

2026-12-11, photo window edges:

- `innerSnap.ts` (local file): each side of the model's window is moved onto the visible frame-to-photo step, as a line with a slight bow because real prints are not flat. A side without a step along at least 45% of its length keeps the model line. Photo only warps along the bowed sides. Against `ml/inner/labels.json` (36 prints, 144 sides): mean error 7.70 to 0.67 px, 90th percentile 13.87 to 1.25, maximum 26.4 to 1.9; on the 12 prints held out from tuning 8.02 to 0.71.

2026-12-12, output-preserving inference overhead changes:

- `autoCropper.ts`: accepts decoded pixels and reuses Bromide results within one processing request, including an empty result.
- `bromideModel.ts`, `chekiModel.ts`: pack the existing resized letterbox directly into planar FP16 input; resize, padding, model input and decoder outputs are unchanged.
- `chekiModel.ts`: native Float16 ink logits use a bounded Uint16 view and the existing exact probability lookup. Float32 decoding is unchanged.
- Bromide r4 and ink r15 weights remain unchanged. Experimental replacement weights and learned matte were rejected for accuracy regressions.

2026-12-12, Bromide corner alignment:

- `bromideModel.ts`, `chekiVision.ts`: use low smoothing for Bromide model input to match the camera downsample. Skip resampling at input size. Map the refined points back with the actual width and height ratios. The final warp still reads the original resolution.
- `outerSnap.ts`: fit each side on the model input, first near the predicted side and then farther out only when the near fit fails. Require agreement at 65% of usable samples. Keep the model geometry below 40 pixels in geometric mean size, or if the result is nonconvex or out of bounds. Score line candidates without allocating a map per trial.
- `autoCropper.ts`: skip a second full-resolution edge fit for trusted Bromide detections. The classical fallback retains its previous refinement. No new weights, inference passes or changes to class confidence thresholds.

## Shared outer-edge refinement (2026-12-13)

`outerSnapCore.ts` holds common Cheki/Bromide edge-fitting logic. `outerSnap.ts` re-exports it, and `outerProfile.ts` supplies browser RGBA sampling. Oshi Diary keeps the same core with separate native OpenCV and web sampling adapters. `chekiBoundary.ts` guards pale, low-contrast Cheki edges using the learned inner/outer geometry; overlapping candidates retain previous behavior. Weights and confidence thresholds are unchanged.

Use `bun run sync:main` to inspect changes, `bun run sync:main --write` to apply safe portable updates and `bun run sync:main --check` to compare snapshots. Oshi Diary's `scripts/camera-imaging.manifest.json` supersedes the historical table above as the current synchronization hash authority. Neither project imports the other at runtime or build time.

## Bromide border preservation (2026-12-13)

Bromide crops now retain the selected outer quad without automatic sleeve/white-strip removal. A uniform light margin can be intentional print content; its colour and an inner image step alone do not establish that it is a sleeve. Cheki, L and 2L cleanup are unchanged.

Shared `refineBromides` samples all candidate profiles within one adapter lifetime. For isolated prints, pale low-contrast sides reject inward line fits beyond half a model-input pixel; outward refinement remains available. Candidates with intersecting bounds retain the previous fitting behavior because their surrounding pixels can belong to another print. No model weights or confidence thresholds changed.

Controlled border compositions reproduce both inward snapping and destructive post-crop trimming. They are development/regression evidence, not a held-out real-white-background model-accuracy result. Raw learned corners can still land inside an invisible white border. The fix prevents subsequent processing from erasing an already selected margin; it does not infer arbitrary border width.

2026-12-13, landscape prints came out sideways:

- `faceOrientation.ts` (shared with Oshi Diary): the pose model was trained with landscape prints turned to portrait, so it reports them as portrait. Eye and mouth direction inside the photo window, read at 8 tilts, now turns such a print by 90 degrees; up or down stays with the margins. 209 owner cheki at 4 physical rotations: 13 landscape prints went from 0 of 52 correct to 43 of 52, 196 portrait prints stay upright. The thresholds were chosen on this same set.
- Bromide crops had no orientation step and came out as sideways as the print lay (188 of 280 correct over 70 owner Bromide at 4 rotations). `photoTurns` reads six crops of the print. Opposing direction votes keep ambiguous group images unchanged; the current same-set result is266/280, with the other279outputs unchanged from the265/280candidate.
- `autoCropper.ts`, `engine/faces.ts`: `uprightPrint` applies the turn to automatic crops only. `Settings.upright` is false for saved photos that carry a manual turn, so that turn is not applied twice. Mask keys include this geometry behavior. Saved ink is retained across migration when the sampled geometry is unchanged; an old mask is not applied to a newly oriented crop.

2026-12-27, cleaning and sharpening of the full size:

- `cleanPrint.ts`, `crispPrint.ts` (local files): a small network takes the noise out, then the softness of the lens is undone in brightness only. They replace `enhancePrint` in the saved file and in the picture made again while the app is idle; `clarity.ts` and `printFilters.ts` stay for the first quick picture and as the fallback.
- `printFilters.ts`: `applyGain`, `smoothSkin` and their types are exported for `crispPrint.ts`. No change in behaviour.

2026-12-27, skin tones and dark prints:

- `printEnhance.ts`: the photo gets the full correction of the frame, up to 30 times brighter. The earlier limits (`colorStrength`, 5 and 2.5 times) kept half of a cast on skin and left prints from dark rooms dark. Measured in the app against the original prints made neutral: colour of skin off by 5.6 before and 2.9 now over 29 prints, in dark light 11.7 and 3.1, brightness 40.6 and 3.2.
- `photoNeutral.ts`: `scaleColor` and `colorStrength` removed, nothing uses them any more.
- `pictureGain.ts` (local): colour and brightness for Bromides and Free pictures, which have no frame, from `photoNeutrals`.

2026-12-27, white prints on a white table:

- `filmFit.ts`, `paperWindow.ts` (local files): the frame is calculated from the photo in it, because film has fixed measurements, and confirmed by edges averaged along the whole side, which shows steps of half a level. `autoCropper.ts` uses it when the four edges are not plain to see. On 60 unseen white-on-white cheki 51 needed no correction, 36 before; wrong types 1, 6 before. 78 photos on other backgrounds gave the same result.
- `outerSnapCore.ts`: `snapQuad` takes its search bands as an option. No change without them.
