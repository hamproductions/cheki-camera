export const SHOULDER = { knee: 230, ceiling: 252 };

export function shoulderScale(peak: number) {
  if (peak <= SHOULDER.knee) return 1;
  const range = SHOULDER.ceiling - SHOULDER.knee, over = (peak - SHOULDER.knee) / range;
  return (SHOULDER.knee + range * over / (1 + over)) / peak;
}

export function rollOff(rgb: Float32Array) {
  for (let i = 0; i < rgb.length; i += 3) {
    const peak = Math.max(rgb[i], rgb[i + 1], rgb[i + 2]);
    if (peak <= SHOULDER.knee) continue;
    const scale = shoulderScale(peak);
    rgb[i] *= scale;
    rgb[i + 1] *= scale;
    rgb[i + 2] *= scale;
  }
}
