/** Instax print geometries (mm). Photo area is the exposed image window. */
export type PrintKind = "mini" | "square" | "wide" | "unknown";

export type PrintProfile = {
  kind: Exclude<PrintKind, "unknown">;
  /** Upright orientation (thick margin at the bottom): print width / height in mm. */
  width: number;
  height: number;
  photo: { width: number; height: number };
};

export const PRINT_PROFILES: PrintProfile[] = [
  { kind: "mini", width: 54, height: 86, photo: { width: 46, height: 62 } },
  { kind: "square", width: 72, height: 86, photo: { width: 62, height: 62 } },
  { kind: "wide", width: 108, height: 86, photo: { width: 99, height: 62 } }
];

/** Closest profile for an observed long/short aspect, orientation-agnostic. */
export function matchProfile(longOverShort: number): { profile: PrintProfile; error: number } {
  let best = PRINT_PROFILES[0];
  let bestErr = Infinity;
  for (const p of PRINT_PROFILES) {
    const a = Math.max(p.width, p.height) / Math.min(p.width, p.height);
    const err = Math.abs(longOverShort - a) / a;
    if (err < bestErr) {
      bestErr = err;
      best = p;
    }
  }
  return { profile: best, error: bestErr };
}
