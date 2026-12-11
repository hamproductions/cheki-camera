import argparse
import json
import random
import re
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np

HOST = "http://images.cocodataset.org"
CATEGORIES = {"tv", "laptop", "book", "dining table", "cell phone", "keyboard", "microwave", "oven", "refrigerator", "stop sign", "clock"}
WORDS = re.compile(r"\b(windows?|signs?|posters?|picture frames?|framed|paintings?|billboards?|monitors?|screens?|menus?|whiteboards?|shelf|shelves|desks?)\b", re.I)
RECTANGLE_SHARE = 0.8
SETS = (("train", "train2017", 4000), ("eval", "val2017", 600))


def annotations(root):
    archive = root / "annotations_trainval2017.zip"
    if not archive.exists():
        part = archive.with_suffix(".part")
        urllib.request.urlretrieve(f"{HOST}/annotations/{archive.name}", part)
        part.rename(archive)
    return zipfile.ZipFile(archive)


def select(archive, source, count, rng):
    instances = json.loads(archive.read(f"annotations/instances_{source}.json"))
    wanted = {c["id"] for c in instances["categories"] if c["name"] in CATEGORIES}
    rich = {a["image_id"] for a in instances["annotations"] if a["category_id"] in wanted}
    captions = json.loads(archive.read(f"annotations/captions_{source}.json"))
    rich |= {a["image_id"] for a in captions["annotations"] if WORDS.search(a["caption"])}
    names = {i["id"]: i["file_name"] for i in instances["images"]}
    plain = sorted(set(names) - rich)
    take = min(len(rich), round(count * RECTANGLE_SHARE))
    picked = rng.sample(sorted(rich), take) + rng.sample(plain, count - take)
    return [names[i] for i in picked], take


def fetch(job):
    url, target = job
    if target.exists():
        return True
    for _ in range(3):
        try:
            data = urllib.request.urlopen(url, timeout=30).read()
            image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
            cv2.imwrite(str(target), image, [cv2.IMWRITE_JPEG_QUALITY, 90])
            return True
        except (OSError, cv2.error):
            continue
    return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="data/backgrounds")
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    archive = annotations(out)
    manifest = {}
    for split, source, count in SETS:
        rng = random.Random(0)
        names, rich = select(archive, source, count, rng)
        (out / split).mkdir(exist_ok=True)
        with ThreadPoolExecutor(16) as pool:
            ok = list(pool.map(fetch, [(f"{HOST}/{source}/{n}", out / split / n) for n in names]))
        manifest[split] = {"source": source, "rectangle_rich": rich, "files": [n for n, good in zip(names, ok) if good]}
        print(f"{split}: {sum(ok)}/{count} from {source}, {rich} rectangle-rich", flush=True)
    (out / "manifest.json").write_text(json.dumps(manifest))


if __name__ == "__main__":
    main()
