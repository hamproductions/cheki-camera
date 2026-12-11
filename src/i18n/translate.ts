import { MESSAGES, PHASES, TEMPLATES } from "./ja";

export type Language = "en" | "ja";

const SLOTS: Record<string, string> = {
  n: "(\\d+(?:\\.\\d+)?)",
  p: `(${Object.keys(PHASES).join("|")})`,
  x: "([\\s\\S]+?)"
};

const compiled = TEMPLATES.map(([source, target]) => {
  const slots: string[] = [];
  const pattern = source.split(/\{([npx])\}/).map((part, index) => {
    if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    slots.push(part);
    return SLOTS[part];
  }).join("");
  return { match: new RegExp(`^${pattern}$`, "i"), slots, target };
});

function japanese(text: string): string | null {
  if (Object.hasOwn(MESSAGES, text)) return MESSAGES[text];
  for (const { match, slots, target } of compiled) {
    const found = match.exec(text);
    if (!found) continue;
    return target.replace(/\$(\d)/g, (_, position) => {
      const value = found[Number(position)];
      const slot = slots[Number(position) - 1];
      if (slot === "p") return PHASES[value.toLowerCase()];
      return slot === "x" ? japanese(value) ?? value : value;
    });
  }
  return null;
}

export function translate(text: string, language: Language) {
  if (language === "en") return text;
  const core = text.replace(/\s+/g, " ").trim();
  const result = core && japanese(core);
  return result ? text.match(/^\s*/)![0] + result + text.match(/\s*$/)![0] : text;
}
