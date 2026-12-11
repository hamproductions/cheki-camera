import cv2
import numpy as np

from surfaces import SIZE, fill_quad


def loose_bag(canvas, quad, rng):
    u, v = (quad[1] - quad[0]) / 2, (quad[3] - quad[0]) / 2
    center = quad.mean(0)
    left, right, top, bottom = 1 + rng.uniform(0.06, 0.32, 4)
    corners = np.stack([-u * left - v * top, u * right - v * top, u * right + v * bottom, -u * left + v * bottom])
    angle = np.deg2rad(rng.normal(0, 4))
    rot = np.float32([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    bag = (corners @ rot.T + center + rng.normal(0, 2, (4, 2))).astype(np.float32)
    canvas = fill_quad(canvas, bag, np.full(3, rng.uniform(180, 255)), rng.uniform(0.05, 0.22))
    cv2.polylines(canvas, [np.round(bag * 16).astype(np.int32)], True, [int(rng.uniform(165, 255))] * 3, 1, cv2.LINE_AA, 4)
    return canvas, bag


def crinkle(canvas, bag, rng):
    mask = np.zeros(canvas.shape[:2], np.uint8)
    cv2.fillConvexPoly(mask, bag.astype(np.int32), 255)
    light = np.zeros(canvas.shape[:2], np.float32)
    span = np.linalg.norm(bag[2] - bag[0])
    for _ in range(int(rng.integers(3, 12))):
        origin = bag[0] + (bag[1] - bag[0]) * rng.random() + (bag[3] - bag[0]) * rng.random()
        if rng.random() < 0.5:
            points = origin + rng.normal(0, span * rng.uniform(0.02, 0.1), (int(rng.integers(3, 6)), 2))
            cv2.fillPoly(light, [points.astype(np.int32)], float(rng.uniform(0.15, 0.7)))
        else:
            end = origin + rng.normal(0, span * 0.2, 2)
            cv2.line(light, tuple(int(p) for p in np.clip(origin, 0, SIZE)), tuple(int(p) for p in np.clip(end, 0, SIZE)), float(rng.uniform(0.2, 0.8)), int(rng.integers(1, 4)), cv2.LINE_AA)
    light = cv2.GaussianBlur(light, (0, 0), rng.uniform(0.6, 2.5)) * (mask > 0)
    return np.clip(canvas + light[..., None] * (255 - canvas.astype(np.float32)), 0, 255).astype(np.uint8)


def peeking(quad, rng):
    size = np.linalg.norm(quad[2] - quad[0])
    angle = np.deg2rad(rng.normal(0, 3))
    rot = np.float32([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    center = quad.mean(0)
    return ((quad - center) @ rot.T + center + rng.normal(0, 0.035 * size, 2)).astype(np.float32)
