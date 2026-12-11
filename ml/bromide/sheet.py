import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps


def sheet(paths, titles, cell, cols, out):
    rows = -(-len(paths) // cols)
    canvas = Image.new("RGB", (cols * cell, rows * cell), (255, 0, 255))
    draw = ImageDraw.Draw(canvas)
    for i, (path, title) in enumerate(zip(paths, titles)):
        image = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
        image.thumbnail((cell - 8, cell - 8))
        x, y = (i % cols) * cell, (i // cols) * cell
        canvas.paste(image, (x + 4, y + 4))
        draw.rectangle((x + 4, y + 4, x + 90, y + 18), fill=(0, 0, 0))
        draw.text((x + 7, y + 5), title, fill=(255, 255, 0))
    canvas.save(out, quality=90)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--types", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--per", type=int, default=24)
    parser.add_argument("--cell", type=int, default=240)
    parser.add_argument("--cols", type=int, default=6)
    args = parser.parse_args()
    root = Path(args.types)
    rows = [r for r in json.loads((root / "manifest.json").read_text()) if r["type"] == "bromide"]
    rows.sort(key=lambda r: r["id"])
    for n in range(0, len(rows), args.per):
        part = rows[n:n + args.per]
        paths = [root / "images" / f"{r['id']}.jpg" for r in part]
        titles = [f"{n + i:02d} {r['id'][:8]}" for i, r in enumerate(part)]
        sheet(paths, titles, args.cell, args.cols, Path(args.out) / f"bromides_{n // args.per}.jpg")


if __name__ == "__main__":
    main()
