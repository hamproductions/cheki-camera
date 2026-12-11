import type { Language } from "./translate";

export type Preference = "system" | Language;

const KEY = "cheki-camera.language";

export function loadPreference(): Preference {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "en" || saved === "ja" ? saved : "system";
  } catch {
    return "system";
  }
}

export function savePreference(preference: Preference) {
  try {
    localStorage.setItem(KEY, preference);
  } catch (error) {
    console.warn("Could not save the language preference", error);
  }
}

export const resolveLanguage = (preference: Preference): Language =>
  preference !== "system" ? preference : navigator.language.toLowerCase().startsWith("ja") ? "ja" : "en";
