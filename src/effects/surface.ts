import type { Rect } from "../imaging/innerPhoto";
import type { Format, Photo, Settings } from "../types";

export type FoilSurface = { format: Format; photoOnly?: boolean; photoWindow?: Rect | null };

export const WHOLE_PHOTO: Rect = { x: 0, y: 0, w: 1, h: 1 };

export async function findPhotoWindow(_imageUrl: string, surface?: FoilSurface): Promise<Rect | null> {
  if (!surface) return null;
  if (surface.format !== "cheki" || surface.photoOnly) return WHOLE_PHOTO;
  return surface.photoWindow ?? null;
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
  return { format, photoOnly, photoWindow: photo.photoWindow };
}
