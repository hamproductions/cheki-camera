type Spot = { x: number; y: number };

const VISIBLE = 40;

/** The marked pixel closest to `at`, no further than `reach`. */
function nearestMark({ data, width, height }: ImageData, at: Spot, reach: number) {
  let best = -1, closest = reach * reach;
  for (let y = Math.max(0, Math.floor(at.y - reach)); y <= Math.min(height - 1, at.y + reach); y++) {
    for (let x = Math.max(0, Math.floor(at.x - reach)); x <= Math.min(width - 1, at.x + reach); x++) {
      const distance = (x - at.x) ** 2 + (y - at.y) ** 2;
      if (distance > closest || data[(y * width + x) * 4 + 3] < VISIBLE) continue;
      closest = distance;
      best = y * width + x;
    }
  }
  return best;
}

/** Clears the mark at `at` with everything it hangs together with, across gaps of up to `gap` pixels. False when there is none. */
export function removePatch(image: ImageData, at: Spot, reach: number, gap: number) {
  const { data, width, height } = image, start = nearestMark(image, at, reach);
  if (start < 0) return false;
  const seen = new Uint8Array(width * height), open = [start];
  const marked = (index: number) => seen[index] || data[index * 4 + 3] >= VISIBLE;
  const inside = (index: number, x: number, y: number) => x > 0 && y > 0 && x < width - 1 && y < height - 1 && marked(index - 1) && marked(index + 1) && marked(index - width) && marked(index + width);
  seen[start] = 1;
  for (let index = open.pop(); index !== undefined; index = open.pop()) {
    const x = index % width, y = (index - x) / width, wide = data[index * 4 + 3] < VISIBLE || inside(index, x, y) ? 1 : gap;
    data[index * 4 + 3] = 0;
    for (let ny = Math.max(0, y - wide); ny <= Math.min(height - 1, y + wide); ny++) {
      for (let nx = Math.max(0, x - wide); nx <= Math.min(width - 1, x + wide); nx++) {
        const next = ny * width + nx;
        if (seen[next] || !data[next * 4 + 3]) continue;
        seen[next] = 1;
        open.push(next);
      }
    }
  }
  return true;
}
