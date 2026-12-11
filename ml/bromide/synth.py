import argparse
import json
from multiprocessing import Pool
from pathlib import Path

import cv2
import numpy as np

import bags
import held
import layouts
import surfaces

SIZE = 640
PAD_VALUE = 114
CLASSES = ("bromide", "cheki")
MIN_VISIBLE = 0.2
MEASURED_ASPECT = (1.22, 1.6)
ARBITRARY_ASPECT = (1.0, 1.85)
CHEKI_SHARE = 0.25
MODES = {"scatter": 0.2, "grid": 0.13, "stack": 0.1, "tabletop": 0.09, "sleeved": 0.07, "fan": 0.07, "fill": 0.04, "held": 0.2, "negative": 0.1}
STICKER_SHARE = 0.12
CHEKI_ASPECT = 86 / 54


class Deck:
    def __init__(self, pack, split):
        rows = [r for r in json.loads((pack / "index.json").read_text()) if r["split"] == split]
        self.cards = {kind: [cv2.imread(str(pack / "textures" / f"{r['id']}.jpg")) for r in rows if r["kind"] == kind] for kind in CLASSES}
        self.every = [card for cards in self.cards.values() for card in cards]

    def draw(self, rng, kind):
        cards = self.cards[kind]
        return cards[rng.integers(0, len(cards))]


def reshape(card, rng):
    h, w = card.shape[:2]
    long_side = max(w, h) / min(w, h)
    target = rng.uniform(*(MEASURED_ASPECT if rng.random() < 0.5 else ARBITRARY_ASPECT))
    ratio = target / long_side * rng.uniform(0.94, 1.06)
    if ratio < 1:
        cut = int(max(w, h) * (1 - ratio) / 2)
        return card[cut:h - cut] if h >= w else card[:, cut:w - cut]
    cut = int(min(w, h) * (1 - 1 / ratio) / 2)
    return card[:, cut:w - cut] if h >= w else card[cut:h - cut]


def bromide(deck, rng):
    card = deck.draw(rng, "bromide")
    if rng.random() < 0.4:
        card = reshape(card, rng)
    if rng.random() < 0.18:
        border = int(min(card.shape[:2]) * rng.uniform(0.02, 0.08))
        h, w = card.shape[:2]
        card = cv2.copyMakeBorder(cv2.resize(card, (w - 2 * border, h - 2 * border), interpolation=cv2.INTER_AREA), border, border, border, border, cv2.BORDER_CONSTANT, value=[int(rng.uniform(225, 255))] * 3)
    if rng.random() < 0.15:
        card = cv2.rotate(card, cv2.ROTATE_90_CLOCKWISE)
    return card


def cheki(deck, rng):
    card = deck.draw(rng, "cheki")
    h, w = card.shape[:2]
    missing = max(0, round(w * CHEKI_ASPECT) - h) if h >= w else 0
    if rng.random() < 0.3:
        return card
    top = round(missing * rng.uniform(0, 0.3))
    side = round(w * rng.uniform(0, 0.012))
    return cv2.copyMakeBorder(card, top, missing - top, side, side, cv2.BORDER_REPLICATE)


def pick(deck, rng, kind):
    card = bromide(deck, rng) if kind == "bromide" else cheki(deck, rng)
    if kind == "bromide" and rng.random() < STICKER_SHARE:
        card = held.sticker(card, rng)
    if rng.random() < 0.25:
        card = surfaces.glare(card, rng)
    if kind == "bromide" and rng.random() < 0.12:
        card = held.hotspots(card, rng) if rng.random() < 0.5 else held.streaks(card, rng)
    return card


def aspect_of(card):
    return card.shape[1] / card.shape[0]


def large_print(deck, rng, size):
    card = deck.draw(rng, "bromide")
    border = int(min(size) * rng.uniform(0.03, 0.11))
    width, height = size[0] - 2 * border, size[1] - 2 * border
    h, w = card.shape[:2]
    if w / h > width / height:
        cut = int((w - h * width / height) / 2)
        card = card[:, cut:w - cut]
    else:
        cut = int((h - w * height / width) / 2)
        card = card[cut:h - cut]
    card = cv2.resize(card, (width, height), interpolation=cv2.INTER_AREA)
    return cv2.copyMakeBorder(card, border, border, border, border, cv2.BORDER_CONSTANT, value=[int(rng.uniform(215, 255))] * 3)


def plan(deck, rng, window, mode):
    if mode == "negative":
        return [], []
    kind = lambda: "cheki" if rng.random() < CHEKI_SHARE else "bromide"
    if mode == "tabletop":
        aspect = rng.uniform(1.25, 1.55)
        aspect = aspect if rng.random() < 0.75 else 1 / aspect
        quads = layouts.tabletop(rng, window, aspect)
        size = (600, round(600 / aspect)) if aspect >= 1 else (round(600 * aspect), 600)
        return [("bromide", large_print(deck, rng, size)) for _ in quads], quads
    if mode == "fill":
        shared = kind()
        if shared == "bromide" and rng.random() < 0.5:
            aspect = rng.uniform(1.25, 1.55)
            card = large_print(deck, rng, (900, round(900 / aspect)) if rng.random() < 0.5 else (round(900 / aspect), 900))
        else:
            card = pick(deck, rng, shared)
        return [(shared, card)], layouts.fill(rng, window, aspect_of(card))
    if mode == "held":
        card = held.borderless(deck.draw(rng, "bromide"), rng)
        return [("bromide", card)], [held.place(rng, window, aspect_of(card))]
    if mode == "fan":
        shared = kind() if rng.random() < 0.5 else "cheki"
        cards = [(shared, pick(deck, rng, shared)) for _ in range(int(rng.integers(2, 6)))]
        h, w = cards[0][1].shape[:2]
        cards = [(k, cv2.resize(c, (w, h), interpolation=cv2.INTER_AREA)) for k, c in cards]
        return cards, layouts.fan(rng, window, w / h, len(cards))
    if mode == "grid":
        shared = kind()
        first = pick(deck, rng, shared)
        quads = layouts.grid(rng, window, aspect_of(first))
        cards = []
        for _ in quads:
            card = pick(deck, rng, shared)
            h, w = first.shape[:2]
            cards.append((shared, cv2.resize(card, (w, h), interpolation=cv2.INTER_AREA)))
        return cards, quads
    if mode == "stack":
        count = int(rng.integers(2, 6))
    elif mode == "sleeved":
        count = int(rng.integers(1, 5))
    else:
        count = [1, 2, 3, 4, 5, 6][rng.choice(6, p=[0.3, 0.27, 0.19, 0.12, 0.07, 0.05])]
    kinds = [kind() for _ in range(count)]
    cards = [(k, pick(deck, rng, k)) for k in kinds]
    place = layouts.stack if mode == "stack" else layouts.scatter
    quads = place(rng, window, [aspect_of(c) for _, c in cards])
    return cards[:len(quads)], quads


def paste(canvas, card, quad):
    span = max(np.linalg.norm(quad[1] - quad[0]), np.linalg.norm(quad[3] - quad[0]))
    scale = min(1, 1.5 * span / max(card.shape[:2]))
    if scale < 1:
        card = cv2.resize(card, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    h, w = card.shape[:2]
    homography = cv2.getPerspectiveTransform(np.float32([[0, 0], [w, 0], [w, h], [0, h]]), quad)
    warped = cv2.warpPerspective(card, homography, (SIZE, SIZE), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    mask = np.zeros((SIZE, SIZE), np.uint8)
    cv2.fillConvexPoly(mask, np.round(quad * 16).astype(np.int32), 255, cv2.LINE_AA, 4)
    alpha = mask[..., None] / 255.0
    return (canvas * (1 - alpha) + warped * alpha).astype(np.uint8), mask > 127


def full_area(quad):
    shifted = quad - quad.min(0) + 2
    size = np.ceil(shifted.max(0)).astype(int) + 4
    mask = np.zeros((size[1], size[0]), np.uint8)
    cv2.fillConvexPoly(mask, shifted.astype(np.int32), 1)
    return max(1, int(mask.sum()))


def compose(rng, deck, photos):
    mode = list(MODES)[rng.choice(len(MODES), p=list(MODES.values()))]
    canvas = surfaces.background(rng, deck.every, photos, 0.95 if mode == "negative" else 0.7)
    window = held.window(rng) if mode == "held" else layouts.camera_window(rng)
    if mode != "negative":
        for _ in range(int(rng.integers(0, 3))):
            canvas = surfaces.distractor(canvas, rng)
    cards, quads = plan(deck, rng, window, mode)
    if mode not in ("tabletop", "fill", "held"):
        project = layouts.camera(rng, window)
        quads = [project(q) for q in quads]
    owner = np.full((SIZE, SIZE), -1, np.int16)
    tight = mode not in ("tabletop", "fill", "fan", "held") and rng.random() < 0.25
    sleeves, loose = [], []
    skin = held.skin(rng)
    for i, ((_, card), quad) in enumerate(zip(cards, quads)):
        canvas = surfaces.shadow(canvas, quad, rng)
        if mode == "held" and rng.random() < 0.85:
            canvas = held.behind(canvas, quad, rng, skin)
        outer = None
        if mode == "sleeved":
            for _ in range(int(rng.integers(0, 4))):
                under = bags.peeking(quad, rng)
                canvas, mask = paste(canvas, deck.draw(rng, "bromide"), under)
                owner[mask] = -3
            canvas, bag = bags.loose_bag(canvas, quad, rng)
            loose.append(bag)
        elif tight:
            canvas, outer = surfaces.sleeve(canvas, quad, rng)
        canvas, mask = paste(canvas, card, quad)
        owner[mask] = i
        if outer is not None:
            sleeves.append(outer)
    for bag in loose:
        canvas = bags.crinkle(canvas, bag, rng)
    for outer in sleeves:
        if rng.random() < 0.6:
            canvas = surfaces.sleeve_sheen(canvas, outer, rng)
    if mode == "fan":
        grip = np.mean([0.41 * (q[2] + q[3]) + 0.18 * q.mean(0) for q in quads], axis=0)
        canvas, covered = surfaces.hand(canvas, grip, np.linalg.norm(quads[0][3] - quads[0][0]), rng)
        owner[covered] = -2
    elif mode == "held":
        if rng.random() < 0.85:
            canvas, covered = held.front(canvas, quads[0], rng, skin)
            owner[covered] = -2
    elif quads and mode != "fill" and rng.random() < 0.22:
        for _ in range(int(rng.integers(1, 3))):
            canvas, covered = surfaces.finger(canvas, quads[rng.integers(0, len(quads))], rng)
            owner[covered] = -2
    canvas = surfaces.photometric(canvas, rng)
    x0, y0, x1, y1 = np.round(window).astype(int)
    framed = np.full_like(canvas, PAD_VALUE)
    framed[y0:y1, x0:x1] = canvas[y0:y1, x0:x1]
    inside = np.zeros((SIZE, SIZE), bool)
    inside[y0:y1, x0:x1] = True
    labels = []
    for i, ((kind, _), quad) in enumerate(zip(cards, quads)):
        if ((owner == i) & inside).sum() < MIN_VISIBLE * full_area(quad):
            continue
        labels.append((CLASSES.index(kind), quad, keypoint_states(quad, owner, i, window)))
    return framed, labels


def keypoint_states(quad, owner, index, window):
    x0, y0, x1, y1 = window
    center = quad.mean(0)
    states = []
    for point in quad:
        x, y = point
        if not (0 <= x < SIZE and 0 <= y < SIZE):
            states.append(0)
            continue
        probe = point + (center - point) * 0.04
        px, py = np.clip(probe.astype(int), 0, SIZE - 1)
        states.append(2 if x0 <= x < x1 and y0 <= y < y1 and owner[py, px] == index else 1)
    return states


def label_line(cls, quad, states):
    lo = np.clip(quad.min(0), 0, SIZE)
    hi = np.clip(quad.max(0), 0, SIZE)
    if (hi - lo).min() < 8:
        return None
    parts = [str(cls)] + [f"{v / SIZE:.6f}" for v in (*(lo + hi) / 2, *(hi - lo))]
    for (x, y), state in zip(quad, states):
        parts += [f"{x / SIZE:.6f}", f"{y / SIZE:.6f}", str(state)] if state else ["0", "0", "0"]
    return " ".join(parts)


DECK = None
PHOTOS = []


def init(pack, split, backgrounds):
    global DECK, PHOTOS
    cv2.setNumThreads(1)
    DECK = Deck(Path(pack), split)
    PHOTOS = sorted((Path(backgrounds) / ("train" if split == "train" else "eval")).glob("*.jpg"))


def render(job):
    out, split, seed, n = job
    rng = np.random.default_rng([seed, n])
    image, labels = compose(rng, DECK, PHOTOS)
    name = f"{split}_{n:05d}"
    cv2.imwrite(str(out / "images" / split / f"{name}.jpg"), image, [cv2.IMWRITE_JPEG_QUALITY, 92])
    lines = [line for line in (label_line(*label) for label in labels) if line]
    (out / "labels" / split / f"{name}.txt").write_text("".join(f"{line}\n" for line in lines))
    return len(lines)


def generate(pack, out, split, count, seed, workers, backgrounds):
    out = Path(out)
    (out / "images" / split).mkdir(parents=True, exist_ok=True)
    (out / "labels" / split).mkdir(parents=True, exist_ok=True)
    with Pool(workers, init, (str(pack), split, str(backgrounds))) as pool:
        instances = pool.map(render, [(out, split, seed, n) for n in range(count)], chunksize=8)
    print(f"synth {split}: {count} images, {sum(instances)} instances, {sum(i == 0 for i in instances)} negatives, {sum(i > 1 for i in instances)} multi", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pack", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--split", default="train")
    parser.add_argument("--count", type=int, default=100)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--backgrounds", default="data/backgrounds")
    args = parser.parse_args()
    generate(args.pack, args.out, args.split, args.count, args.seed, args.workers, args.backgrounds)


if __name__ == "__main__":
    main()
