import cv2
import numpy as np

SIZE = 640
CONTENT = 480
PAD_VALUE = 114
CLASSES = ("bromide", "cheki")
CANDIDATE_SCORE = 0.25
MIN_CONFIDENCE = 0.5
NMS_IOU = 0.5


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
    return detections


def detect(session, image, min_confidence=MIN_CONFIDENCE):
    feed = session.get_inputs()[0]
    dtype = np.float16 if "float16" in feed.type else np.float32
    canvas, scale, left, top = letterbox(image)
    x = (canvas[..., ::-1].transpose(2, 0, 1)[None] / 255.0).astype(dtype)
    output = session.run(None, {feed.name: x})[0].astype(np.float32)
    return [d | {"quad": (d["quad"] - [left, top]) / scale} for d in decode(output, min_confidence)]
