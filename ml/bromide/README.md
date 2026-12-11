# Bromide corner detector

Learned multi-instance detector: one pass returns every print in a camera image with its four corners. YOLO11n-pose, 4 keypoints, 2 classes (`bromide`, `cheki`), warm-started from the Cheki pose weights (`oshi-diary/ml/data/ckpt/pose_ft_best.pt`, which descend from the public Ultralytics `yolo11n-pose.pt` pretrained weights, like the shipped Cheki model).

**The app runs the round 3 model with a selection guard. On two real owner photos it finds the print but places corners inside it (2.6% and 6.7% of the diagonal). Round 4 was rejected: 2.5–3.1% on the second photo against a limit of 2%. See `model/PROVENANCE.md`.**

## Runtime contract

Input `images`: `float16 [1, 3, 640, 640]`, RGB, planar, `value / 255`.
Letterbox: long side scaled to 480, centred in 640x640, padding value 114. Identical to `letterbox()` and `packTensor()` in `src/imaging/chekiModel.ts`.

Output `output0`: `float16 [1, 18, 8400]`, row-major, anchor `i` at `data[row * 8400 + i]`. Opset 17, no NMS in the graph.

| Row | Value |
|---|---|
| 0–3 | box `cx, cy, w, h` in 640-input pixels |
| 4 | `bromide` score, already sigmoid |
| 5 | `cheki` score, already sigmoid |
| 6–17 | four `(x, y, visibility)` keypoints in 640-input pixels |

Keypoint order is top-left, top-right, bottom-right, bottom-left of the print's own upright orientation. A corner outside the camera frame can fall in the padding, so unletterboxed coordinates can be negative or exceed the image size.

Decode (reference implementation `decode.py`):

1. `score = max(row4, row5)`, `class = argmax`; keep `score > 0.5`.
2. Sort by score; greedy class-agnostic NMS on the **quad polygon IoU**, drop at `>= 0.5`. Box IoU is wrong here: rotated or stacked prints have heavily overlapping boxes.
3. `x = (x - left) / scale`, `y = (y - top) / scale`.

API for the app:

```ts
type PrintDetection = { kind: "bromide" | "cheki"; quad: Quad; confidence: number };
function decodePrints(data: ModelOutput, box: Letterbox): PrintDetection[];
```

Bromide mode takes every `kind === "bromide"` detection as a separate editable crop.

## Data

- Textures: the owner's 70 Bromide crops (`oshi-diary/ml/data/types`, `type == "bromide"` in its manifest, pulled owner-only by `pull_prod_images.py`) and 209 Cheki cards from the pose manifest.
- Split by print identity before synthesis, near-identical designs grouped by perceptual hash: Bromide 54/8/8, Cheki 167/22/20 (train/val/test). `evidence/split_index.json`.
- Scenes (`synth.py`, `layouts.py`, `surfaces.py`, `bags.py`, `held.py`): scatter 20%, one hand-held borderless print with fingers over its edges, sticker, handwriting, specular streaks and hotspots 20%, grid 13%, overlapping stack 10%, large bordered prints on a steeply tilted table 9%, prints in loose crinkled bags 7%, hand-held fan 7%, one print filling the frame 4%, pure empty-label background 10% ([0–10% recommended](https://docs.ultralytics.com/yolov5/tutorials/tips_for_best_training_results/)).
- Backgrounds and hard negatives (`backgrounds.py`): [COCO 2017](https://cocodataset.org/), 4,000 train2017 and 600 val2017 images, 80% rectangle-rich (tv, laptop, book, table, phone, sign, clock, appliances by category; window, poster, picture frame, painting, screen, shelf by caption). Used for 70% of positive scenes and 95% of negatives; the rest are procedural or blurred owner crops. The owner approved public backgrounds on 2026-12-11, for backgrounds only: every print texture is the owner's.

## Evaluation sets

| Set | What it is | What it proves |
|---|---|---|
| `synthetic_test` | 800 generated scenes from held-out prints | pipeline health only |
| `real_cheki_scenes` | 9 hand-labelled real camera photos, 13 Cheki | real-camera transfer on Cheki |
| `public_proxy_prints` | 4 openly licensed real photos, 14 hand-labelled photo prints and postcards | real multi-print perspective transfer, not idol Bromides |

Each set is reported separately. The public proxy is never training data.

Apart from the two single-print photos in `real_owner/`, there is no real photo of the owner's Bromides in any of these, and none with several. The model stays a proposal until real multi-Bromide camera photos are labelled and scored.

Public proxy sources: [WLM Tuscany 2025 table with prints 1](https://commons.wikimedia.org/wiki/File:WLM_Tuscany_2025_table_with_prints_1.jpg), [2](https://commons.wikimedia.org/wiki/File:WLM_Tuscany_2025_table_with_prints_2.jpg), [3](https://commons.wikimedia.org/wiki/File:WLM_Tuscany_2025_table_with_prints_3.jpg) by Lombres (CC BY 4.0); [Wiki Loves Monuments postcards](https://commons.wikimedia.org/wiki/File:Wiki_loves_monuments_2023_winners_postcards_on_exchange_table_at_Wikimania_2024_in_Katowice_by_Rina.sl_03.jpg) by Rina.sl (CC BY-SA 4.0). Evaluation only, never training, images not committed.

## Exit criteria for the 2026-12-11 retrain

Fixed before any code change. `evaluate.py`, confidence 0.5, all three must pass or the model is rejected.

| Set | Criterion | Rejected model | Reference |
|---|---|---|---|
| `real_cheki_scenes` (9 photos) | false positives ≤ 6 | 20 | shipped Cheki model: 6 |
| `public_proxy_prints` | Bromide found > 3/14 | 3/14 | |
| `synthetic_test` (the same 800 scenes, previous generator, seed 2) | Bromide found ≥ 1568/1711 | 1568/1711 | |

The public proxy is a gate only for this retrain. It stays evaluation-only. The new layouts were designed after looking at the rejected model's failures on it, so it is no longer independent evidence.

## Exit criteria, round 3

Same checks and thresholds, fixed before training; the proxy floor is the round 2 result.

| Set | Criterion | Round 2 |
|---|---|---|
| `real_cheki_scenes` | false positives ≤ 6 | 0 |
| `public_proxy_prints` | Bromide found ≥ 9/14 | 9/14 |
| `synthetic_test` (round 1 generator, `data/v1_code`, seed 2) | Bromide found ≥ 1568/1711 | 1550/1711 |

Also reported, not gated: signed corner offset on the real photos (negative means inside the print). Round 2: median -1.42% of the diagonal on Cheki, -1.76% on the proxy.

## Exit criteria, round 4

Fixed before any round 4 result. `evaluate.py`, confidence 0.5, with the app's selection guard (`decode.py`). All must pass.

| Set | Criterion | Round 3 |
|---|---|---|
| `real_cheki_scenes` | false positives ≤ 6 | 3 |
| `public_proxy_prints` | Bromide found ≥ 10/14 | 10/14 |
| `synthetic_test` (round 1 generator, seed 2) | Bromide found ≥ 1590/1711 | 1590/1711 |
| `owner` (`real_owner/`, local only), case 1 | the Bromide found, mean corner error ≤ 2% of the diagonal, no other detection | found, 2.6%, none |
| `owner`, case 2 | same | found, 6.7%, none |

`owner` is two real camera photos of a held borderless Bromide, rebuilt from app screenshots by `real_owner/prepare.py` (overlay removed) and also scored as captured; both renderings must pass. Both cases must also be found in the app, on import and on the live camera. Two photos are not a population. A signed copy of the case 1 design was in the training textures of rounds 1–3; round 4 removes it.

## Selection guard

Applied after the model, in `src/imaging/bromideModel.ts` and mirrored in `decode.py`:

- A detection covering ≥ 70% of the image with every edge within 16% of the frame means the input is already a tight print: the whole image is returned, so nothing is cut. Owner's 70 tight Bromides keeping ≥ 98% of their area: 18/70 before, 70/70 after (`ml/proportions/harness.ts`).
- A quad inside a larger one (sticker, name plate) is dropped.
- If only tiny shapes (< 6% of the frame) are found, the classical single-quad method is offered too.
- In Auto, when the Cheki model finds nothing, or only a tiny shape inside a detected Bromide, the photo is treated as a Bromide. Import and the live camera share this decision (`chekiMissed`, `enclosingPrint`).

## Method

- [Ultralytics pose](https://docs.ultralytics.com/tasks/pose/), [label format](https://docs.ultralytics.com/datasets/pose/), [export](https://docs.ultralytics.com/modes/export/). Ultralytics is AGPL-3.0, as is the existing Cheki pose model.
- Rejected: oriented bounding boxes (a rotated rectangle cannot express a perspective trapezoid); OpenCV contour detection (rejected by the owner); YOLO26n-pose (higher COCO score, nothing measured on this task, and its ONNX head default [differs between versions](https://github.com/davidamacey/OpenProcessor/issues/447), while the YOLO11 raw head already runs in this app).

## Run

```bash
python3 pack.py --oshi-ml ~/code/oshi-diary/ml --out data/pack
bash fetch_public_eval.sh
python3 synth.py --pack data/pack --out data/preview --count 64
python3 preview.py --data data/preview --out evidence/synth_preview.jpg
```

Generate scenes locally (CPU only), then train on Colab T4. Remote layout `/content/bromide/{code,synth,init.pt}`; the remote job only trains and exports:

```bash
python3 backgrounds.py
python3 synth.py --pack data/pack --out data/synth --split train --count 8000 --seed 0 --workers 8
python3 synth.py --pack data/pack --out data/synth --split val --count 400 --seed 1 --workers 8
python3 synth.py --pack data/pack --out data/synth --split test --count 800 --seed 2 --workers 8
```

Round 3 trained on 7,500 train and 400 val scenes from this generator (seeds 0, 1) plus 2,500 train and 200 val scenes from the round 1 generator in `data/v1_code` (seeds 7, 8), file names prefixed `old_`, with the round 2 `best.pt` uploaded as `init.pt`.

```bash
LIMIT=2h nohup bash code/colab_job.sh --train 10000 --val 600 --test 800 --hours 1.5 --batch 48 --name pose > train.log 2>&1 &
bash watch_colab.sh <session> data/run1
```

Evaluation runs locally after download (needs only `onnxruntime`, `opencv`):

```bash
python3 evaluate.py --model <model.onnx> --synthetic data/synth --split test --real real_cheki_scenes=~/code/oshi-diary/ml/data/scenes public_proxy_prints=data/public_eval --out evidence/eval.json --sheets evidence
```
