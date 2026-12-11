import cv2
import numpy as np

SIZE = 640
CONTENT = 480


def camera_window(rng):
    aspect = [3 / 4, 4 / 3, 1.0, 9 / 16, 16 / 9, 2 / 3, 3 / 2][rng.choice(7, p=[0.3, 0.3, 0.05, 0.125, 0.125, 0.05, 0.05])]
    w, h = (CONTENT, CONTENT / aspect) if aspect >= 1 else (CONTENT * aspect, CONTENT)
    x0, y0 = (SIZE - w) / 2, (SIZE - h) / 2
    return np.float32([x0, y0, x0 + w, y0 + h])


def rect(center, w, h, angle):
    t = np.deg2rad(angle)
    rot = np.float32([[np.cos(t), -np.sin(t)], [np.sin(t), np.cos(t)]])
    local = np.float32([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]])
    return local @ rot.T + np.float32(center)


def camera(rng, window):
    x0, y0, x1, y1 = window
    center = np.float32([(x0 + x1) / 2, (y0 + y1) / 2])
    focal = rng.uniform(0.8, 1.5) * max(x1 - x0, y1 - y0)
    tilt = rng.uniform(0, 45) if rng.random() < 0.4 else min(45, abs(rng.normal(0, 12)))
    axis = rng.uniform(0, 2 * np.pi)
    rotation, _ = cv2.Rodrigues(np.float64([np.cos(axis), np.sin(axis), 0]) * np.deg2rad(tilt))

    def project(points):
        plane = np.c_[points - center, np.zeros(len(points))] @ rotation.T
        depth = plane[:, 2] + focal
        return (focal * plane[:, :2] / depth[:, None] + center).astype(np.float32)

    return project


def base_angle(rng):
    if rng.random() < 0.65:
        return rng.normal(0, 8)
    return rng.choice([90, -90, 180]) + rng.normal(0, 8) if rng.random() < 0.5 else rng.uniform(-180, 180)


def size_for(aspect, long_side):
    return (long_side, long_side / aspect) if aspect >= 1 else (long_side * aspect, long_side)


def scatter(rng, window, aspects):
    x0, y0, x1, y1 = window
    side = max(x1 - x0, y1 - y0)
    count = len(aspects)
    top = 0.95 if count == 1 else 0.75 / np.sqrt(count) + 0.15
    quads = []
    for aspect in aspects:
        for _ in range(60):
            w, h = size_for(aspect, rng.uniform(0.18 if count > 2 else 0.25, top) * side)
            quad = rect((rng.uniform(x0, x1), rng.uniform(y0, y1)), w, h, base_angle(rng))
            quad += rng.normal(0, 0.008 * max(w, h), (4, 2)).astype(np.float32)
            if all(cv2.intersectConvexConvex(quad, other)[0] < 0.12 * cv2.contourArea(quad) for other in quads):
                quads.append(quad)
                break
    return quads


def grid(rng, window, aspect):
    x0, y0, x1, y1 = window
    rows, cols = [(1, 2), (2, 1), (1, 3), (3, 1), (2, 2), (2, 3), (3, 2), (3, 3)][rng.integers(0, 8)]
    cw, ch = size_for(aspect, 1.0)
    gap = rng.uniform(0, 0.12) if rng.random() < 0.8 else rng.uniform(0.12, 0.3)
    total_w, total_h = cols * cw + (cols - 1) * gap, rows * ch + (rows - 1) * gap
    scale = rng.uniform(0.65, 1.02) * min((x1 - x0) / total_w, (y1 - y0) / total_h)
    angle = base_angle(rng)
    center = np.float32([(x0 + x1) / 2, (y0 + y1) / 2]) + rng.normal(0, 15, 2).astype(np.float32)
    t = np.deg2rad(angle)
    rot = np.float32([[np.cos(t), -np.sin(t)], [np.sin(t), np.cos(t)]])
    quads = []
    for r in range(rows):
        for c in range(cols):
            if rows * cols > 3 and rng.random() < 0.08:
                continue
            offset = np.float32([c * (cw + gap) + cw / 2 - total_w / 2, r * (ch + gap) + ch / 2 - total_h / 2]) * scale
            jitter = rng.normal(0, 0.012 * scale, 2)
            quads.append(rect(center + offset @ rot.T + jitter, cw * scale, ch * scale, angle + rng.normal(0, 1.5)))
    return quads


def stack(rng, window, aspects):
    x0, y0, x1, y1 = window
    count = len(aspects)
    horizontal = x1 - x0 >= y1 - y0 if rng.random() < 0.8 else x1 - x0 < y1 - y0
    along, across = (x1 - x0, y1 - y0) if horizontal else (y1 - y0, x1 - x0)
    sizes = [size_for(aspect, 1.0) for aspect in aspects]
    extent = [s[0] if horizontal else s[1] for s in sizes]
    step = rng.uniform(0.4, 0.9) * float(np.mean(extent))
    breadth = max(s[1] if horizontal else s[0] for s in sizes)
    scale = rng.uniform(0.75, 1.0) * min(along / (max(extent) + step * (count - 1)), across / breadth, 0.75 * max(along, across))
    angle = rng.normal(0, 12)
    direction = np.deg2rad(angle + (0 if horizontal else 90))
    delta = np.float32([np.cos(direction), np.sin(direction)]) * step * scale
    start = np.float32([(x0 + x1) / 2, (y0 + y1) / 2]) - delta * (count - 1) / 2
    fan = rng.uniform(-8, 8)
    return [rect(start + delta * i + rng.normal(0, 4, 2), w * scale, h * scale, angle + fan * (i - (count - 1) / 2) + rng.normal(0, 2)) for i, (w, h) in enumerate(sizes)]


def tabletop(rng, window, aspect):
    x0, y0, x1, y1 = window
    single = rng.random() < 0.15
    rows, cols = (1, 1) if single else (int(rng.integers(1, 4)), int(rng.integers(2, 5)))
    cw, ch = size_for(aspect, 100.0)
    gap = rng.uniform(-0.12, 0.22) * min(cw, ch)
    cards = []
    for r in range(rows):
        for c in range(cols):
            if rows * cols > 3 and rng.random() < 0.1:
                continue
            center = np.float32([(c - (cols - 1) / 2) * (cw + gap), (r - (rows - 1) / 2) * (ch + gap)]) + rng.normal(0, 0.05 * ch, 2)
            cards.append(rect(center, cw, ch, rng.normal(0, 7)))
    yaw = np.deg2rad(rng.normal(0, 20))
    spin = np.float32([[np.cos(yaw), -np.sin(yaw)], [np.sin(yaw), np.cos(yaw)]])
    tilt = np.deg2rad(rng.uniform(10, 40) if single else rng.uniform(40, 70))
    rotation, _ = cv2.Rodrigues(np.float64([-tilt, 0, 0]))
    reach = max(np.abs(np.concatenate(cards)).max(), 1)
    focal = rng.uniform(2.2, 4.0) * reach
    projected = []
    for card in cards:
        plane = np.c_[card @ spin.T, np.zeros(4)] @ rotation.T
        projected.append(focal * plane[:, :2] / (plane[:, 2:] + focal))
    points = np.concatenate(projected)
    lo, hi = points.min(0), points.max(0)
    fill = rng.uniform(0.7, 0.98) if single else rng.uniform(0.65, 1.15)
    scale = fill * min((x1 - x0) / (hi[0] - lo[0]), (y1 - y0) / (hi[1] - lo[1]))
    target = np.float32([(x0 + x1) / 2 + rng.normal(0, 0.05) * (x1 - x0), y0 + (y1 - y0) * rng.uniform(0.4, 0.68)])
    return [((card - (lo + hi) / 2) * scale + target).astype(np.float32) for card in projected]


def fill(rng, window, aspect):
    x0, y0, x1, y1 = window
    w, h = size_for(aspect, 1.0)
    scale = rng.uniform(0.8, 1.08) * min((x1 - x0) / w, (y1 - y0) / h)
    center = np.float32([(x0 + x1) / 2, (y0 + y1) / 2]) + rng.normal(0, 0.02, 2).astype(np.float32) * (x1 - x0)
    quad = rect(center, w * scale, h * scale, rng.normal(0, 4))
    return [(quad + rng.normal(0, 0.012 * scale * max(w, h), (4, 2))).astype(np.float32)]


def fan(rng, window, aspect, count):
    x0, y0, x1, y1 = window
    w, h = size_for(aspect, rng.uniform(0.45, 0.62) * min(y1 - y0, x1 - x0))
    step = rng.uniform(11, 28)
    reach = h * rng.uniform(0.5, 0.75)
    base = rng.normal(0, 15)
    pivot = np.float32([(x0 + x1) / 2 + rng.normal(0, 0.1) * (x1 - x0), (y0 + y1) / 2 + reach * 0.75])
    quads = []
    for i in range(count):
        angle = base + step * (i - (count - 1) / 2) + rng.normal(0, 2)
        t = np.deg2rad(angle)
        center = pivot + np.float32([np.sin(t), -np.cos(t)]) * reach + rng.normal(0, 4, 2)
        quads.append(rect(center, w, h, angle))
    return quads
