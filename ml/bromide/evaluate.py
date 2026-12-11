import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

from decode import CLASSES, PAD_VALUE, SIZE, decode, detect, quad_iou

MATCH_IOU = 0.5


def synthetic_cases(root, split):
    for path in sorted((root / "images" / split).glob("*.jpg")):
        truth = []
        for line in (root / "labels" / split / f"{path.stem}.txt").read_text().splitlines():
            values = [float(v) for v in line.split()]
            points = np.float32(values[5:]).reshape(4, 3)
            truth.append({"cls": int(values[0]), "quad": points[:, :2] * SIZE, "labelled": points[:, 2] > 0})
        yield path.stem, cv2.imread(str(path)), truth, []


def real_cases(root):
    for image_id, cards in json.loads((root / "labels.json").read_text()).items():
        image = cv2.imread(str(root / "images" / f"{image_id}.jpg"))
        default = CLASSES.index("cheki")
        truth = [{"cls": CLASSES.index(c["class"]) if "class" in c else default, "quad": np.float32(c["corners"]), "labelled": np.ones(4, bool)} for c in cards if not c.get("ignore")]
        ignored = [np.float32(c["corners"]) for c in cards if c.get("ignore")]
        yield image_id, image, truth, ignored


def run_synthetic(session, image):
    feed = session.get_inputs()[0]
    dtype = np.float16 if "float16" in feed.type else np.float32
    x = (image[..., ::-1].transpose(2, 0, 1)[None] / 255.0).astype(dtype)
    return decode(session.run(None, {feed.name: x})[0].astype(np.float32))


def match(detections, truth):
    pairs = sorted(((quad_iou(d["quad"], t["quad"]), i, j) for i, d in enumerate(detections) for j, t in enumerate(truth)), reverse=True)
    used, out = set(), {}
    for value, i, j in pairs:
        if value >= MATCH_IOU and i not in used and j not in out:
            used.add(i)
            out[j] = i
    return out


def is_ignored(quad, ignored):
    hull = cv2.convexHull(np.float32(quad))
    area = cv2.contourArea(hull) + 1e-9
    return sum(cv2.intersectConvexConvex(hull, cv2.convexHull(region))[0] for region in ignored) / area > 0.5


def corner_errors(prediction, target):
    quad = target["quad"]
    diagonal = np.linalg.norm(quad.max(0) - quad.min(0))
    errors = [np.linalg.norm(np.roll(prediction, -r, 0) - quad, axis=1) / diagonal for r in range(4)]
    turn = int(np.argmin([e[target["labelled"]].mean() for e in errors]))
    return turn, errors[turn][target["labelled"]]


def percent(values):
    if not len(values):
        return None
    values = 100 * np.asarray(values)
    return {"n": len(values), "mean": round(float(values.mean()), 2), "median": round(float(np.median(values)), 2), "p90": round(float(np.percentile(values, 90)), 2), "max": round(float(values.max()), 2)}


def evaluate(session, cases, runner):
    report = {name: {"truth": 0, "found": 0, "right_class": 0, "right_order": 0, "errors": []} for name in CLASSES}
    images = exact = false_positives = negatives = negatives_fired = multi = multi_complete = 0
    rows = []
    for name, image, truth, ignored in cases:
        detections = runner(session, image)
        pairs = match(detections, truth)
        matched = set(pairs.values())
        detections = [d for i, d in enumerate(detections) if i in matched or not is_ignored(d["quad"], ignored)]
        pairs = match(detections, truth)
        images += 1
        extra = len(detections) - len(pairs)
        false_positives += extra
        exact += extra == 0 and len(pairs) == len(truth)
        if not truth:
            negatives += 1
            negatives_fired += bool(detections)
        if len(truth) > 1:
            multi += 1
            multi_complete += len(pairs) == len(truth)
        for j, target in enumerate(truth):
            bucket = report[CLASSES[target["cls"]]]
            bucket["truth"] += 1
            if j not in pairs:
                continue
            found = detections[pairs[j]]
            turn, errors = corner_errors(found["quad"], target)
            bucket["found"] += 1
            bucket["right_class"] += found["cls"] == target["cls"]
            bucket["right_order"] += turn == 0
            bucket["errors"] += errors.tolist()
        rows.append({"image": name, "truth": len(truth), "matched": len(pairs), "extra": extra, "detections": [{"cls": CLASSES[d["cls"]], "score": round(d["score"], 3), "quad": np.round(d["quad"], 1).tolist()} for d in detections]})
    summary = {name: {k: v for k, v in b.items() if k != "errors"} | {"corner_error_pct_of_diagonal": percent(b["errors"])} for name, b in report.items() if b["truth"]}
    summary |= {"images": images, "images_exact_count": exact, "false_positives": false_positives, "negative_images_fired": f"{negatives_fired}/{negatives}", "multi_images_all_found": f"{multi_complete}/{multi}"}
    return summary, rows


def overlay(cases, rows, out, height=440, columns=3):
    tiles = []
    for (name, image, truth, _), row in zip(cases, rows):
        for target in truth:
            cv2.polylines(image, [target["quad"].astype(np.int32)], True, (255, 255, 255), max(2, image.shape[0] // 200))
        for d in row["detections"]:
            quad = np.int32(d["quad"])
            color = (0, 220, 0) if d["cls"] == "bromide" else (255, 140, 0)
            cv2.polylines(image, [quad], True, color, max(2, image.shape[0] // 260))
            cv2.circle(image, tuple(int(v) for v in quad[0]), max(4, image.shape[0] // 100), color, -1)
            cv2.putText(image, f"{d['cls']} {d['score']:.2f}", tuple(int(v) for v in quad.mean(0) - [60, 0]), cv2.FONT_HERSHEY_SIMPLEX, image.shape[0] / 900, color, 2)
        scale = height / image.shape[0]
        tile = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        cv2.putText(tile, name[:8], (6, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 255), 2)
        tiles.append(tile)
    width = max(t.shape[1] for t in tiles)
    tiles = [cv2.copyMakeBorder(t, 0, 6, 0, width - t.shape[1] + 6, cv2.BORDER_CONSTANT, value=(PAD_VALUE,) * 3) for t in tiles]
    tiles += [np.full_like(tiles[0], PAD_VALUE)] * (-len(tiles) % columns)
    cv2.imwrite(str(out), np.vstack([np.hstack(tiles[i:i + columns]) for i in range(0, len(tiles), columns)]))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--synthetic")
    parser.add_argument("--split", default="test")
    parser.add_argument("--real", nargs="*", default=[], help="name=directory holding images/ and labels.json")
    parser.add_argument("--out", required=True)
    parser.add_argument("--sheets")
    args = parser.parse_args()
    session = ort.InferenceSession(args.model, providers=["CPUExecutionProvider"])
    result = {}
    if args.synthetic:
        result["synthetic_" + args.split], _ = evaluate(session, synthetic_cases(Path(args.synthetic), args.split), run_synthetic)
    for entry in args.real:
        name, root = entry.split("=", 1)
        result[name], rows = evaluate(session, real_cases(Path(root)), detect)
        result[name + "_rows"] = rows
        if args.sheets:
            overlay(real_cases(Path(root)), rows, Path(args.sheets) / f"{name}.jpg")
    Path(args.out).write_text(json.dumps(result, indent=1))
    print(json.dumps({k: v for k, v in result.items() if not k.endswith("_rows")}, indent=1), flush=True)


if __name__ == "__main__":
    main()
