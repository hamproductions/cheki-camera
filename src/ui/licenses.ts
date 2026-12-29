import { $, errorText } from "./dom";
import { nav, Page } from "./nav";

export function setUpLicenses() {
  const text = $("licenses-text");
  const load = async () => {
    $("licenses-retry").hidden = true;
    text.textContent = "Loading licenses…";
    try {
      const response = await fetch("THIRD_PARTY_NOTICES.txt");
      if (!response.ok) throw new Error(`The server returned ${response.status}.`);
      text.textContent = await response.text();
    } catch (error) {
      text.textContent = `Couldn't load the licenses. Try again. (${errorText(error)})`;
      $("licenses-retry").hidden = false;
    }
  };
  const page: Page = { screen: "licenses-view", enter: load };
  $("licenses").addEventListener("click", () => nav.open(page, "licenses-back"));
  $("licenses-back").addEventListener("click", nav.back);
  $("licenses-retry").addEventListener("click", load);
}
