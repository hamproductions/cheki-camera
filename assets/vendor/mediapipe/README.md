Local assets for in-browser face detection (no remote inference).

- `vision_bundle.mjs` and `vision_wasm_internal.*` (SIMD build only; browsers without WASM SIMD report face detection as unavailable): copied from `@mediapipe/tasks-vision/wasm` (keep in sync with the installed version).
- `blaze_face_short_range.tflite`: MediaPipe BlazeFace short-range model (Apache-2.0),
  https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite

## Local patch: telemetry removed

Upstream `vision_bundle.mjs` (SHA-256 `a84921e02321e582484c1f8126d344b5f33b791fa09c640a52e20ee8632068f1`) creates a usage logger for every task, including `FaceDetector`, which POSTs to `https://odml.pa.googleapis.com/v1/log` every 60 seconds and on close. The patched file (SHA-256 `6a7d3d172c98bc07b3552a9ba32c274e828e57016c4da72fcc4f91f46651a3c5`):

- deletes the logger's HTTP transport class (`wh`);
- replaces the logger class (`Nh`) with `Nh=class{constructor(){this.error=!0}close(){}flush(t){t?.()}};`. The set `error` flag stops events from being queued, and no timer is started.

Reapply after every update; `grep -c "odml.pa.googleapis.com" vision_bundle.mjs` must print `0`.
