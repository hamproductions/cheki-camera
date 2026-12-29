import { errorText, notify } from "./dom";

export const explain = (message: string) =>
  /quota/i.test(message) ? "Storage is full. Delete some photos or free up space, then try again." : message;

const report = (reason: unknown) => {
  console.error(reason);
  notify(`Something went wrong. Try again. (${explain(errorText(reason))})`);
};

export function catchAll() {
  window.addEventListener("error", (event) => { if (event.error) report(event.error); });
  window.addEventListener("unhandledrejection", (event) => {
    event.preventDefault();
    report(event.reason);
  });
}
