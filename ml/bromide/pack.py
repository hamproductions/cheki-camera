import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np

MAX_SIDE = 900
SAME_DESIGN_BITS = 40
SPLITS = (("test", 0.12), ("val", 0.12))


def dhash(image):
    h, w = image.shape[:2]
    center = image[h // 10:h - h // 10, w // 10:w - w // 10]
    gray = cv2.resize(cv2.cvtColor(center, cv2.COLOR_BGR2GRAY), (17, 16), interpolation=cv2.INTER_AREA)
    return (gray[:, 1:] > gray[:, :-1]).ravel()


def group(hashes):
    parent = list(range(len(hashes)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(len(hashes)):
        for j in range(i):
            if (hashes[i] != hashes[j]).sum() <= SAME_DESIGN_BITS:
                parent[root(i)] = root(j)
    groups = {}
    for i in range(len(hashes)):
        groups.setdefault(root(i), []).append(i)
    return list(groups.values())


def bromides(types_root):
    rows = json.loads((types_root / "manifest.json").read_text())
    ids = sorted(r["id"] for r in rows if r["type"] == "bromide")
    images = [cv2.imread(str(types_root / "images" / f"{i}.jpg")) for i in ids]
    groups = group([dhash(im) for im in images])
    groups.sort(key=lambda g: hashlib.sha256(ids[g[0]].encode()).hexdigest())
    split = {}
    for name, share in SPLITS:
        taken = 0
        while groups and taken < round(share * len(ids)):
            members = groups.pop()
            taken += len(members)
            split.update({i: name for i in members})
    for members in groups:
        split.update({i: "train" for i in members})
    return [(ids[i], "bromide", split[i], images[i]) for i in range(len(ids))]


def chekis(manifest_path, images_root):
    out = []
    for item in json.loads(manifest_path.read_text())["cheki"]:
        if item["role"] != "card":
            continue
        image = cv2.imread(str(images_root / f"{item['id']}.jpg"))
        if not item["portrait"]:
            image = cv2.rotate(image, cv2.ROTATE_90_CLOCKWISE)
        split = item["split"]
        if split == "val" and hashlib.sha256(item["id"].encode()).digest()[0] % 2:
            split = "test"
        out.append((item["id"], "cheki", split, image))
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--oshi-ml", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    data = Path(args.oshi_ml) / "data"
    out = Path(args.out)
    (out / "textures").mkdir(parents=True, exist_ok=True)
    index = []
    for item_id, kind, split, image in bromides(data / "types") + chekis(data / "manifest.json", data / "prod" / "images"):
        scale = min(1, MAX_SIDE / max(image.shape[:2]))
        image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        cv2.imwrite(str(out / "textures" / f"{item_id}.jpg"), image, [cv2.IMWRITE_JPEG_QUALITY, 90])
        index.append({"id": item_id, "kind": kind, "split": split, "width": image.shape[1], "height": image.shape[0]})
    (out / "index.json").write_text(json.dumps(index, indent=1))
    counts = {}
    for row in index:
        key = f"{row['kind']}/{row['split']}"
        counts[key] = counts.get(key, 0) + 1
    print(json.dumps(counts, sort_keys=True))


if __name__ == "__main__":
    main()
