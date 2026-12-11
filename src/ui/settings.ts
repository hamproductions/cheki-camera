import { localizeDom } from "../i18n/dom";
import { loadPreference, Preference, resolveLanguage, savePreference } from "../i18n/preference";

export function setupSettings() {
  let preference = loadPreference();
  const choices = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-language]"));

  document.documentElement.lang = resolveLanguage(preference);
  const localize = localizeDom(document.body, resolveLanguage(preference));

  const apply = () => {
    const language = resolveLanguage(preference);
    document.documentElement.lang = language;
    localize(language);
    for (const choice of choices) choice.setAttribute("aria-pressed", String(choice.dataset.language === preference));
  };

  for (const choice of choices) choice.addEventListener("click", () => {
    preference = choice.dataset.language as Preference;
    savePreference(preference);
    apply();
  });
  window.addEventListener("languagechange", apply);
  apply();
}
