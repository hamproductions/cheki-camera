import { firstEmoji } from "./emoji";
import type { CensorStyle } from "./types";

export type CensorPreferences = { style: CensorStyle | null; emoji: string; recents: string[] };

export const DEFAULT_EMOJIS = ["😀", "😊", "🥰", "😎", "🤫", "🙈", "⭐", "❤️", "🌸", "🐱"];
export const RECENT_LIMIT = 8;

const KEY = "cheki-camera.censor";
const STYLES: CensorStyle[] = ["blur", "pixelate", "mosaic", "emoji"];

export function loadCensorPreferences(): CensorPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const recents: string[] = Array.isArray(saved.recents) ? saved.recents.flatMap((item: unknown) => typeof item === "string" && firstEmoji(item) === item ? [item] : []) : [];
    return {
      style: STYLES.includes(saved.style) ? saved.style : null,
      emoji: typeof saved.emoji === "string" && firstEmoji(saved.emoji) === saved.emoji ? saved.emoji : DEFAULT_EMOJIS[0],
      recents: recents.slice(0, RECENT_LIMIT)
    };
  } catch {
    return { style: null, emoji: DEFAULT_EMOJIS[0], recents: [] };
  }
}

export function saveCensorPreferences(preferences: CensorPreferences) {
  try {
    localStorage.setItem(KEY, JSON.stringify(preferences));
  } catch (error) {
    console.warn("Could not save the censor preferences", error);
  }
}

export const withRecent = (recents: string[], emoji: string) => [emoji, ...recents.filter((item) => item !== emoji)].slice(0, RECENT_LIMIT);

export const emojiChoices = (recents: string[]) => Array.from(new Set([...recents, ...DEFAULT_EMOJIS]));
