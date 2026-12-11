import type { Rect } from "../imaging/innerPhoto";
import type { Format, Photo, Settings } from "../types";

export type FoilSurface = { format: Format; photoOnly?: boolean; photoWindow?: Rect | null; bromide?: boolean };

export const WHOLE_PHOTO: Rect = { x: 0, y: 0, w: 1, h: 1 };

/**
 * The glossy part of a print: all of a bromide, which is photo paper edge to edge, but only the picture on a
 * cheki, whose frame is matte. A free crop is glossy only when the item was recognised as a bromide.
 */
export function glossArea(surface?: FoilSurface): Rect | null {
  if (!surface) return null;
  if (surface.format === "cheki") return surface.photoOnly ? WHOLE_PHOTO : surface.photoWindow ?? null;
  return surface.format === "bromide" || surface.bromide ? WHOLE_PHOTO : null;
}

function renderedSettings({ renderedKey, settings }: Photo): Omit<Settings, "foil"> {
  try {
    return JSON.parse(renderedKey);
  } catch {
    return settings;
  }
}

export function surfaceOf(photo: Photo): FoilSurface {
  const { format, photoOnly } = renderedSettings(photo);
  const bromide = Object.values(photo.analyses).some(({ itemType }) => itemType === "bromide");
  return { format, photoOnly, photoWindow: photo.photoWindow, bromide };
}
