import type { Size } from "../types";

type Point = { x: number; y: number };

const SENSOR_ASPECT = 4 / 3;

function sensorCrop({ width, height }: Size) {
  const sensor = width < height ? 1 / SENSOR_ASPECT : SENSOR_ASPECT;
  const aspect = width / height;
  const cropWidth = aspect >= sensor ? sensor : aspect;
  const cropHeight = aspect >= sensor ? sensor / aspect : 1;
  return { x: (sensor - cropWidth) / 2, y: (1 - cropHeight) / 2, width: cropWidth, height: cropHeight };
}

export function videoToStill(video: Size, still: Size) {
  const from = sensorCrop(video);
  const to = sensorCrop(still);
  return ({ x, y }: Point): Point => ({
    x: (from.x + x / video.width * from.width - to.x) / to.width * still.width,
    y: (from.y + y / video.height * from.height - to.y) / to.height * still.height
  });
}

export function sensorPoint({ x, y }: Point, rotation: number): Point {
  if (rotation === 90) return { x: y, y: 1 - x };
  if (rotation === 180) return { x: 1 - x, y: 1 - y };
  if (rotation === 270) return { x: 1 - y, y: x };
  return { x, y };
}
