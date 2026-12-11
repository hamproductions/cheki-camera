import cv2
import numpy as np

SIZE = 640


def wood(rng):
    base = np.array([[40, 80, 140], [60, 110, 170], [30, 55, 95], [90, 140, 190], [150, 190, 215]][rng.integers(0, 5)], np.float32)
    x = np.linspace(0, rng.uniform(8, 30), SIZE)
    grain = np.sin(x[None, :] + 3 * np.sin(np.linspace(0, rng.uniform(2, 6), SIZE))[:, None] + rng.normal(0, 0.3, (SIZE, 1)))
    return np.clip(base * (0.85 + 0.15 * grain[..., None]), 0, 255).astype(np.uint8)


def flat(rng):
    if rng.random() < 0.6:
        color = np.array([[235, 235, 235], [245, 242, 238], [220, 225, 230], [30, 30, 30], [200, 210, 220]][rng.integers(0, 5)], np.float32)
    else:
        color = rng.uniform(10, 245, 3)
    im = color + rng.normal(0, rng.uniform(1, 6), (SIZE, SIZE, 3))
    shade = np.linspace(rng.uniform(0.75, 1), rng.uniform(0.9, 1.15), SIZE)
    im *= shade[None, :, None] if rng.random() < 0.5 else shade[:, None, None]
    return np.clip(im, 0, 255).astype(np.uint8)


def fabric(rng):
    noise = cv2.resize(rng.random((SIZE // 16, SIZE // 16, 3)).astype(np.float32), (SIZE, SIZE))
    weave = (np.sin(np.arange(SIZE) * rng.uniform(0.5, 1.5))[:, None] * np.sin(np.arange(SIZE) * rng.uniform(0.5, 1.5))[None, :])[..., None]
    return np.clip(rng.uniform(40, 220, 3) * (0.8 + 0.3 * noise) + 10 * weave, 0, 255).astype(np.uint8)


def clutter(rng, textures):
    im = textures[rng.integers(0, len(textures))]
    h, w = im.shape[:2]
    s = int(min(h, w) * rng.uniform(0.25, 0.6))
    y, x = rng.integers(h // 5, h - h // 5 - s + 1), rng.integers(w // 5, max(w // 5, w - w // 5 - s) + 1)
    im = cv2.resize(im[y:y + s, x:x + s], (SIZE, SIZE))
    im = cv2.GaussianBlur(im, (0, 0), rng.uniform(3, 12))
    return np.clip(im * rng.uniform(0.5, 1.2), 0, 255).astype(np.uint8)


def public_photo(rng, photos):
    im = cv2.imread(str(photos[rng.integers(0, len(photos))]))
    h, w = im.shape[:2]
    s = int(min(h, w) * rng.uniform(0.65, 1))
    y, x = rng.integers(0, h - s + 1), rng.integers(0, w - s + 1)
    im = cv2.resize(im[y:y + s, x:x + s], (SIZE, SIZE))
    if rng.random() < 0.25:
        im = cv2.GaussianBlur(im, (0, 0), rng.uniform(0.8, 3))
    return im


def background(rng, textures, photos, public_share=0.7):
    if rng.random() < public_share:
        return public_photo(rng, photos)
    if rng.random() < 0.3:
        return clutter(rng, textures)
    return [flat, wood, fabric][rng.integers(0, 3)](rng)


def fill_quad(canvas, quad, color, alpha=1.0):
    mask = np.zeros(canvas.shape[:2], np.uint8)
    cv2.fillConvexPoly(mask, np.round(quad * 16).astype(np.int32), 255, cv2.LINE_AA, 4)
    m = mask[..., None] / 255.0 * alpha
    return (canvas * (1 - m) + np.float32(color) * m).astype(np.uint8)


def distractor(canvas, rng):
    center = rng.uniform(0, SIZE, 2)
    w, h = rng.uniform(30, 260, 2)
    quad = cv2.boxPoints(((float(center[0]), float(center[1])), (float(w), float(h)), float(rng.uniform(0, 180))))
    color = rng.uniform(0, 255, 3) if rng.random() < 0.5 else np.full(3, rng.uniform(200, 250))
    canvas = fill_quad(canvas, quad, color, rng.uniform(0.7, 1))
    if rng.random() < 0.5:
        for _ in range(int(rng.integers(3, 12))):
            u, v = rng.uniform(0.1, 0.9, 2)
            start = quad[0] + (quad[1] - quad[0]) * u + (quad[3] - quad[0]) * v
            end = start + (quad[1] - quad[0]) * rng.uniform(0.05, 0.4)
            cv2.line(canvas, tuple(int(p) for p in start), tuple(int(p) for p in end), [int(c) for c in rng.uniform(0, 120, 3)], int(rng.integers(1, 4)), cv2.LINE_AA)
    return canvas


def shadow(canvas, quad, rng):
    mask = np.zeros(canvas.shape[:2], np.float32)
    cv2.fillPoly(mask, [(quad + rng.normal(0, 6, 2)).astype(np.int32)], 1)
    k = int(rng.integers(5, 25)) | 1
    mask = cv2.GaussianBlur(mask, (k, k), 0) * rng.uniform(0, 0.5)
    return (canvas * (1 - mask[..., None])).astype(np.uint8)


def sleeve(canvas, quad, rng):
    center = quad.mean(0)
    margin = rng.uniform(0.02, 0.1, 2)
    u, v = (quad[1] - quad[0]) / 2, (quad[3] - quad[0]) / 2
    grow = np.stack([-u * margin[0] - v * margin[1], u * margin[0] - v * margin[1], u * margin[0] + v * margin[1], -u * margin[0] + v * margin[1]])
    outer = (quad + grow + (quad.mean(0) - center)).astype(np.float32)
    canvas = fill_quad(canvas, outer, np.full(3, rng.uniform(190, 255)), rng.uniform(0.08, 0.45))
    cv2.polylines(canvas, [np.round(outer * 16).astype(np.int32)], True, [int(rng.uniform(170, 255))] * 3, 1, cv2.LINE_AA, 4)
    return canvas, outer


def sleeve_sheen(canvas, outer, rng):
    mask = np.zeros(canvas.shape[:2], np.uint8)
    cv2.fillConvexPoly(mask, outer.astype(np.int32), 255)
    yy, xx = np.mgrid[0:SIZE, 0:SIZE].astype(np.float32)
    angle = rng.uniform(0, np.pi)
    center = outer.mean(0) + rng.normal(0, 30, 2)
    d = (xx - center[0]) * np.cos(angle) + (yy - center[1]) * np.sin(angle)
    band = np.exp(-(d / rng.uniform(6, 60)) ** 2) * rng.uniform(0.15, 0.6) * (mask > 0)
    return np.clip(canvas + band[..., None] * 255, 0, 255).astype(np.uint8)


def glare(card, rng):
    h, w = card.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    cx, cy = rng.uniform(0, w), rng.uniform(0, h)
    sx, sy = rng.uniform(0.1, 0.5) * w, rng.uniform(0.05, 0.3) * h
    g = np.exp(-(((xx - cx) / sx) ** 2 + ((yy - cy) / sy) ** 2)) * rng.uniform(0.3, 0.9)
    return np.clip(card + g[..., None] * 255, 0, 255).astype(np.uint8)


def finger(canvas, quad, rng):
    corner = quad[rng.integers(0, 4)]
    direction = corner - quad.mean(0)
    direction /= np.linalg.norm(direction) + 1e-6
    length, width = rng.uniform(60, 160), rng.uniform(30, 55)
    center = corner + direction * length * rng.uniform(0.1, 0.4)
    skin = np.array([rng.uniform(120, 170), rng.uniform(150, 190), rng.uniform(190, 235)])
    angle = float(np.degrees(np.arctan2(direction[1], direction[0])))
    mask = np.zeros(canvas.shape[:2], np.uint8)
    cv2.ellipse(mask, ((float(center[0]), float(center[1])), (float(length), float(width)), angle), 255, -1)
    mask = cv2.GaussianBlur(mask, (7, 7), 0)[..., None] / 255.0
    shade = cv2.GaussianBlur(rng.normal(0, 8, canvas.shape[:2]).astype(np.float32), (31, 31), 0)[..., None]
    return np.clip(canvas * (1 - mask) + (skin + shade) * mask, 0, 255).astype(np.uint8), mask[..., 0] > 0.5


def photometric(im, rng):
    im = im.astype(np.float32)
    im = im * rng.uniform(0.55, 1.25) + rng.uniform(-25, 25)
    im = im * rng.uniform(0.85, 1.15, 3)
    if rng.random() < 0.4:
        angle = rng.uniform(0, 2 * np.pi)
        ramp = np.linspace(-1, 1, SIZE)
        field = ramp[None, :] * np.cos(angle) + ramp[:, None] * np.sin(angle)
        im = im * (1 + rng.uniform(0.1, 0.35) * field[..., None])
    if rng.random() < 0.4:
        k = int(rng.integers(1, 3)) * 2 + 1
        im = cv2.GaussianBlur(im, (k, k), 0)
    if rng.random() < 0.25:
        length = int(rng.integers(3, 9))
        kernel = np.zeros((length, length), np.float32)
        kernel[length // 2] = 1 / length
        rot = cv2.getRotationMatrix2D((length / 2, length / 2), rng.uniform(0, 180), 1)
        im = cv2.filter2D(im, -1, cv2.warpAffine(kernel, rot, (length, length)))
    im += rng.normal(0, rng.uniform(0, 6), im.shape)
    im = np.clip(im, 0, 255).astype(np.uint8)
    _, enc = cv2.imencode(".jpg", im, [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(40, 95))])
    return cv2.imdecode(enc, cv2.IMREAD_COLOR)


def hand(canvas, point, size, rng):
    skin = np.array([rng.uniform(120, 170), rng.uniform(150, 190), rng.uniform(190, 235)])
    mask = np.zeros(canvas.shape[:2], np.uint8)
    palm = point + np.float32([rng.normal(0, 0.1) * size, rng.uniform(0.2, 0.4) * size])
    cv2.ellipse(mask, ((float(palm[0]), float(palm[1])), (float(size * rng.uniform(0.45, 0.7)), float(size * rng.uniform(0.35, 0.55))), float(rng.uniform(-40, 40))), 255, -1)
    side = rng.choice([-1, 1])
    thumb = point + np.float32([side * rng.uniform(0.05, 0.15) * size, rng.uniform(-0.05, 0.12) * size])
    cv2.ellipse(mask, ((float(thumb[0]), float(thumb[1])), (float(size * rng.uniform(0.3, 0.45)), float(size * rng.uniform(0.11, 0.17))), float(side * rng.uniform(15, 60))), 255, -1)
    mask = cv2.GaussianBlur(mask, (5, 5), 0)[..., None] / 255.0
    shade = cv2.GaussianBlur(rng.normal(0, 14, canvas.shape[:2]).astype(np.float32), (21, 21), 0)[..., None]
    return np.clip(canvas * (1 - mask) + (skin + shade) * mask, 0, 255).astype(np.uint8), mask[..., 0] > 0.5
