import argparse
from pathlib import Path

import cv2
import numpy as np

COLORS = [(0, 255, 0), (255, 128, 0)]


def draw(image_path, label_path):
    image = cv2.imread(str(image_path))
    size = image.shape[0]
    for line in label_path.read_text().splitlines():
        values = [float(v) for v in line.split()]
        points = np.float32(values[5:]).reshape(4, 3)
        quad = (points[:, :2] * size).astype(int)
        for k in range(4):
            if points[k, 2] and points[(k + 1) % 4, 2]:
                cv2.line(image, tuple(int(v) for v in quad[k]), tuple(int(v) for v in quad[(k + 1) % 4]), COLORS[int(values[0])], 2, cv2.LINE_AA)
        for k, (p, state) in enumerate(zip(quad, points[:, 2])):
            if not state:
                continue
            cv2.circle(image, tuple(int(v) for v in p), 5, (0, 0, 255) if state == 2 else (0, 255, 255), -1)
            cv2.putText(image, str(k), tuple(int(v) for v in p + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
    return image


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True)
    parser.add_argument("--split", default="train")
    parser.add_argument("--count", type=int, default=16)
    parser.add_argument("--cols", type=int, default=4)
    parser.add_argument("--cell", type=int, default=360)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    root = Path(args.data)
    paths = sorted((root / "images" / args.split).glob("*.jpg"))[:args.count]
    tiles = [cv2.resize(draw(p, root / "labels" / args.split / f"{p.stem}.txt"), (args.cell, args.cell), interpolation=cv2.INTER_AREA) for p in paths]
    tiles += [np.zeros_like(tiles[0])] * (-len(tiles) % args.cols)
    cv2.imwrite(args.out, np.vstack([np.hstack(tiles[i:i + args.cols]) for i in range(0, len(tiles), args.cols)]))


if __name__ == "__main__":
    main()
