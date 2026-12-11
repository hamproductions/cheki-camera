function averageCells(data: Uint8ClampedArray, cellOf: Int32Array, cells: number) {
  const sums = new Float64Array(cells * 4);
  for (let i = 0; i < cellOf.length; i++) {
    const c = cellOf[i] * 4, o = i * 4;
    sums[c] += data[o];
    sums[c + 1] += data[o + 1];
    sums[c + 2] += data[o + 2];
    sums[c + 3]++;
  }
  for (let i = 0; i < cellOf.length; i++) {
    const c = cellOf[i] * 4, o = i * 4;
    data[o] = sums[c] / sums[c + 3];
    data[o + 1] = sums[c + 1] / sums[c + 3];
    data[o + 2] = sums[c + 2] / sums[c + 3];
  }
}

export function pixelate(data: Uint8ClampedArray, width: number, height: number, size: number) {
  const block = Math.max(2, Math.round(size));
  const cols = Math.ceil(width / block);
  const cellOf = new Int32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) cellOf[y * width + x] = Math.floor(y / block) * cols + Math.floor(x / block);
  }
  averageCells(data, cellOf, cols * Math.ceil(height / block));
}

export function hexMosaic(data: Uint8ClampedArray, width: number, height: number, size: number) {
  const across = Math.max(3, size);
  const down = across * Math.sqrt(3);
  const cols = Math.ceil(width / across) + 2;
  const rows = Math.ceil(height / down) + 2;
  const cellOf = new Int32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const col = Math.round(x / across), row = Math.round(y / down);
      const offsetCol = Math.floor(x / across), offsetRow = Math.floor(y / down);
      const straight = (x - col * across) ** 2 + (y - row * down) ** 2;
      const shifted = (x - (offsetCol + 0.5) * across) ** 2 + (y - (offsetRow + 0.5) * down) ** 2;
      cellOf[y * width + x] = straight <= shifted ? (row * cols + col) * 2 : (offsetRow * cols + offsetCol) * 2 + 1;
    }
  }
  averageCells(data, cellOf, cols * rows * 2);
}

function blurLine(source: Uint8ClampedArray, target: Uint8ClampedArray, start: number, step: number, length: number, radius: number) {
  const at = (i: number) => start + Math.min(length - 1, Math.max(0, i)) * step;
  for (let channel = 0; channel < 4; channel++) {
    let sum = 0;
    for (let i = -radius; i <= radius; i++) sum += source[at(i) + channel];
    for (let i = 0; i < length; i++) {
      target[start + i * step + channel] = sum / (radius * 2 + 1);
      sum += source[at(i + radius + 1) + channel] - source[at(i - radius) + channel];
    }
  }
}

export function boxBlur(data: Uint8ClampedArray, width: number, height: number, radius: number, passes = 3) {
  const temp = new Uint8ClampedArray(data.length);
  for (let pass = 0; pass < passes; pass++) {
    for (let y = 0; y < height; y++) blurLine(data, temp, y * width * 4, 4, width, radius);
    for (let x = 0; x < width; x++) blurLine(temp, data, x * 4, width * 4, height, radius);
  }
}
