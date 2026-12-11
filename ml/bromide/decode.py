import cv2
import numpy as np

SIZE = 640
CONTENT = 480
PAD_VALUE = 114
CLASSES = ("bromide", "cheki")
CANDIDATE_SCORE = 0.25
MIN_CONFIDENCE = 0.5
NMS_IOU = 0.5
NEST_TOLERANCE = 0.03
TIGHT_GAP = 0.16
TIGHT_AREA = 0.7


def letterbox(image):
    h, w = image.shape[:2]
    scale = CONTENT / max(w, h)
    rw, rh = max(1, round(w * scale)), max(1, round(h * scale))
    left, top = (SIZE - rw) >> 1, (SIZE - rh) >> 1
    canvas = np.full((SIZE, SIZE, 3), PAD_VALUE, np.uint8)
    canvas[top:top + rh, left:left + rw] = cv2.resize(image, (rw, rh), interpolation=cv2.INTER_AREA)
    return canvas, scale, left, top


def quad_iou(a, b):
    ha, hb = cv2.convexHull(np.float32(a)), cv2.convexHull(np.float32(b))
    inter = cv2.intersectConvexConvex(ha, hb)[0]
    return inter / (cv2.contourArea(ha) + cv2.contourArea(hb) - inter + 1e-9)


def nests(outer, inner):
    hull = np.float32(outer)
    area = cv2.contourArea(hull)
    tolerance = NEST_TOLERANCE * area ** 0.5
    return area > cv2.contourArea(np.float32(inner)) and all(cv2.pointPolygonTest(hull, (float(x), float(y)), True) >= -tolerance for x, y in inner)


def tight(quad, width, height):
    q = np.float32(np.clip(quad, 0, [width, height]))
    lo, hi = q.min(0) / [width, height], q.max(0) / [width, height]
    return cv2.contourArea(q) >= TIGHT_AREA * width * height and lo.max() <= TIGHT_GAP and hi.min() >= 1 - TIGHT_GAP


def whole_image(like, width, height):
    corners = np.float32([[0, 0], [width, 0], [width, height], [0, height]])
    return min((np.roll(corners, -turn, 0) for turn in range(4)), key=lambda q: np.linalg.norm(q - like, axis=1).sum())


def decode(output, min_confidence=MIN_CONFIDENCE):
    pred = output[0].T
    classes = len(CLASSES)
    scores = pred[:, 4:4 + classes]
    best = scores.max(1)
    keep = np.where(best > max(CANDIDATE_SCORE, min_confidence))[0]
    detections = []
    for i in keep[np.argsort(-best[keep])]:
        quad = pred[i, 4 + classes:].reshape(4, 3)[:, :2]
        if all(quad_iou(quad, d["quad"]) < NMS_IOU for d in detections):
            detections.append({"quad": quad, "score": float(best[i]), "cls": int(scores[i].argmax())})
    return [d for d in detections if not any(nests(other["quad"], d["quad"]) for other in detections)]


def detect(session, image, min_confidence=MIN_CONFIDENCE):
    feed = session.get_inputs()[0]
    dtype = np.float16 if "float16" in feed.type else np.float32
    canvas, scale, left, top = letterbox(image)
    x = (canvas[..., ::-1].transpose(2, 0, 1)[None] / 255.0).astype(dtype)
    output = session.run(None, {feed.name: x})[0].astype(np.float32)
    height, width = image.shape[:2]
    found = [d | {"quad": (d["quad"] - [left, top]) / scale} for d in decode(output, min_confidence)]
    for d in found:
        if tight(d["quad"], width, height):
            return [d | {"quad": whole_image(d["quad"], width, height)}]
    return found
