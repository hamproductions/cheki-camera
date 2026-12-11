import cv2
import numpy as np

import layouts

SIZE = 640
LANDSCAPE_ASPECT = (1.25, 1.55)
AREA_SHARE = (0.35, 0.85)


def sticker(card, rng):
    card = card.copy()
    h, w = card.shape[:2]
    short = min(h, w)
    sw = int(short * rng.uniform(0.2, 0.42))
    sh = int(sw * rng.uniform(0.35, 0.75))
    margin = int(short * rng.uniform(0.02, 0.09))
    x = margin if rng.random() < 0.5 else w - sw - margin
    y = h - sh - margin if rng.random() < 0.75 else margin
    paper = [int(v) for v in (np.full(3, rng.uniform(200, 250)) if rng.random() < 0.75 else rng.uniform(40, 250, 3))]
    cv2.rectangle(card, (x, y), (x + sw, y + sh), paper, -1, cv2.LINE_AA)
    if rng.random() < 0.5:
        cv2.rectangle(card, (x, y), (x + sw, y + sh), [int(v) for v in rng.uniform(60, 255, 3)], max(1, sh // 25), cv2.LINE_AA)
    for row in range(int(rng.integers(1, 4))):
        text = "".join(chr(int(c)) for c in rng.integers(65, 91, int(rng.integers(4, 11))))
        size = sh / rng.uniform(60, 110)
        color = [int(v) for v in rng.uniform(0, 190, 3)]
        cv2.putText(card, text, (x + sw // 12, y + int(sh * (0.38 + 0.26 * row))), int(rng.integers(0, 5)), size, color, max(1, int(size * 2)), cv2.LINE_AA)
    return card


def streaks(card, rng):
    h, w = card.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    light = np.zeros((h, w), np.float32)
    angle = rng.uniform(-0.6, 0.6) + (np.pi / 2 if rng.random() < 0.5 else 0)
    for _ in range(int(rng.integers(1, 4))):
        cx, cy = rng.uniform(0, w), rng.uniform(0, h)
        across = (xx - cx) * -np.sin(angle) + (yy - cy) * np.cos(angle)
        along = (xx - cx) * np.cos(angle) + (yy - cy) * np.sin(angle)
        width = rng.uniform(0.008, 0.08) * min(h, w)
        length = rng.uniform(0.15, 0.9) * max(h, w)
        light += np.exp(-(across / width) ** 2 - (along / length) ** 4) * rng.uniform(0.15, 0.75)
    return np.clip(card + light[..., None] * 255, 0, 255).astype(np.uint8)


def hotspots(card, rng):
    h, w = card.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    light = np.zeros((h, w), np.float32)
    for _ in range(int(rng.integers(1, 4))):
        cx = rng.uniform(0, w) if rng.random() < 0.5 else rng.choice([rng.uniform(0, 0.12), rng.uniform(0.88, 1)]) * w
        cy = rng.uniform(0, h)
        angle = rng.uniform(0, np.pi)
        u = (xx - cx) * np.cos(angle) + (yy - cy) * np.sin(angle)
        v = -(xx - cx) * np.sin(angle) + (yy - cy) * np.cos(angle)
        a = rng.uniform(0.02, 0.16) * min(h, w)
        d = (u / (a * rng.uniform(1, 3.5))) ** 2 + (v / a) ** 2
        light += np.exp(-d ** rng.uniform(1, 3)) * rng.uniform(0.6, 1.4) + np.exp(-d / 9) * rng.uniform(0.05, 0.3)
    return np.clip(card + light[..., None] * 255, 0, 255).astype(np.uint8)


def writing(card, rng):
    card = card.copy()
    h, w = card.shape[:2]
    short = min(h, w)
    color = [int(v) for v in ([rng.uniform(10, 60), rng.uniform(10, 70), rng.uniform(130, 220)] if rng.random() < 0.5 else rng.uniform(0, 255, 3))]
    width = max(1, int(short * rng.uniform(0.006, 0.016)))
    for _ in range(int(rng.integers(2, 7))):
        point = rng.uniform([0, 0], [w * 0.85, h * 0.9])
        for _ in range(int(rng.integers(3, 12))):
            stroke = point + rng.normal(0, 0.03 * short, (int(rng.integers(3, 6)), 2)).cumsum(0)
            cv2.polylines(card, [stroke.astype(np.int32)], False, color, width, cv2.LINE_AA)
            point = point + np.array([rng.uniform(0.02, 0.07) * short, rng.normal(0, 0.012 * short)])
    return card


def white_edge(card, rng):
    card = card.copy()
    strip = max(2, int(min(card.shape[:2]) * rng.uniform(0.012, 0.07)))
    shade = int(rng.uniform(200, 250))
    sides = [(slice(None), slice(0, strip)), (slice(None), slice(-strip, None)), (slice(0, strip), slice(None)), (slice(-strip, None), slice(None))]
    card[sides[rng.integers(0, 4)]] = shade
    return card


def borderless(card, rng):
    landscape = rng.random() < 0.75
    aspect = rng.uniform(*LANDSCAPE_ASPECT)
    aspect = aspect if landscape else 1 / aspect
    h, w = card.shape[:2]
    if landscape != (w > h) and rng.random() < 0.4:
        card = cv2.rotate(card, cv2.ROTATE_90_CLOCKWISE)
        h, w = card.shape[:2]
    if w / h > aspect:
        cut = int((w - h * aspect) / 2)
        card = card[:, cut:w - cut]
    else:
        spare = h - int(w / aspect)
        top = int(spare * rng.uniform(0.2, 0.8))
        card = card[top:h - (spare - top)]
    for effect, share in ((writing, 0.4), (white_edge, 0.3), (sticker, 0.7), (streaks, 0.6), (hotspots, 0.5)):
        if rng.random() < share:
            card = effect(card, rng)
    return card


def window(rng):
    while True:
        frame = layouts.camera_window(rng)
        if frame[2] - frame[0] >= frame[3] - frame[1] or rng.random() < 0.3:
            return frame


def place(rng, frame, aspect):
    x0, y0, x1, y1 = frame
    area = rng.uniform(*AREA_SHARE) * (x1 - x0) * (y1 - y0)
    w = np.sqrt(area * aspect)
    h = w / aspect
    shrink = min(1, rng.uniform(0.82, 0.99) * min((x1 - x0) / w, (y1 - y0) / h))
    w, h = w * shrink, h * shrink
    free = np.float32([max(0, x1 - x0 - w), max(0, y1 - y0 - h)])
    center = np.float32([(x0 + x1) / 2, (y0 + y1) / 2]) + free * rng.uniform(-0.45, 0.45, 2).astype(np.float32)
    quad = layouts.rect(center, w, h, rng.normal(0, 7))
    return (quad + rng.normal(0, 0.022 * h, (4, 2))).astype(np.float32)


def skin(rng):
    tone = rng.uniform(0.55, 1.1)
    return np.clip(np.array([rng.uniform(115, 160), rng.uniform(140, 180), rng.uniform(185, 230)]) * tone, 0, 255)


def paint(canvas, mask, color, rng):
    soft = cv2.GaussianBlur(mask, (5, 5), 0)[..., None] / 255.0
    shade = cv2.GaussianBlur(rng.normal(0, 40, canvas.shape[:2]).astype(np.float32), (0, 0), 9)[..., None]
    edge = np.clip(cv2.distanceTransform(mask, cv2.DIST_L2, 3) / 14, 0, 1)[..., None]
    return np.clip(canvas * (1 - soft) + (color * (0.75 + 0.25 * edge) + shade) * soft, 0, 255).astype(np.uint8)


def digit(mask, start, end, width):
    a, b = (int(start[0]), int(start[1])), (int(end[0]), int(end[1]))
    cv2.line(mask, a, b, 255, max(2, int(width)), cv2.LINE_8)
    cv2.circle(mask, b, max(1, int(width / 2)), 255, -1)


def edge_point(quad, edge, t):
    a, b = quad[edge], quad[(edge + 1) % 4]
    along = (b - a) / (np.linalg.norm(b - a) + 1e-6)
    return a + (b - a) * t, np.float32([along[1], -along[0]])


def behind(canvas, quad, rng, color):
    height = np.linalg.norm(quad[3] - quad[0])
    width = height * rng.uniform(0.13, 0.2)
    mask = np.zeros(canvas.shape[:2], np.uint8)
    side = int(rng.choice([1, 3]))
    palm, outward = edge_point(quad, side, rng.uniform(0.35, 0.65))
    center = palm + outward * width * rng.uniform(0.2, 1.1)
    cv2.ellipse(mask, ((float(center[0]), float(center[1])), (float(width * rng.uniform(1.8, 3.2)), float(height * rng.uniform(0.7, 1.2))), float(rng.uniform(-20, 20))), 255, -1)
    digit(mask, center, center + np.float32([rng.normal(0, 0.1) * height, -height * rng.uniform(0.5, 0.85)]), width)
    digit(mask, center, center + np.float32([rng.normal(0, 0.2) * height, height * rng.uniform(0.5, 0.9)]), width * 1.8)
    for t in np.sort(rng.uniform(0.35, 0.95, int(rng.integers(1, 4)))):
        point, out = edge_point(quad, 0, t if side == 1 else 1 - t)
        digit(mask, point - out * height * 0.2, point + out * height * rng.uniform(0.04, 0.2), width)
    return paint(canvas, mask, color, rng)


def front(canvas, quad, rng, color):
    height = np.linalg.norm(quad[3] - quad[0])
    mask = np.zeros(canvas.shape[:2], np.uint8)
    edges = rng.choice(4, 1 if rng.random() < 0.5 else 2, replace=False, p=[0.12, 0.3, 0.4, 0.18])
    for edge in edges:
        t = rng.uniform(0.12, 0.88)
        point, out = edge_point(quad, int(edge), t)
        along = np.float32([-out[1], out[0]])
        reach = height * rng.uniform(0.03, 0.17)
        width = height * rng.uniform(0.12, 0.22)
        tip = point - out * reach + along * rng.uniform(-0.2, 0.2) * height
        root = point + out * height * rng.uniform(0.35, 0.8) + along * rng.uniform(-0.45, 0.45) * height
        digit(mask, root, tip, width)
        digit(mask, root + out * height * 0.3, root, width * rng.uniform(1.3, 2.0))
    return paint(canvas, mask, color, rng), mask > 127
