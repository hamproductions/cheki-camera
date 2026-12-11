import { Mode, MODES } from "./fixtures";

const STYLE = `
#qa { position: fixed; left: 0; top: 50%; z-index: 100; max-width: min(220px, 80vw); background: #d9dadd; color: #111; border-radius: 0 8px 8px 0; font: 12px/1.35 system-ui, sans-serif; }
#qa summary { padding: 6px 8px; cursor: pointer; }
#qa nav { display: flex; flex-wrap: wrap; gap: 2px; padding: 4px; }
#qa a { padding: 6px 8px; border-radius: 6px; color: inherit; text-decoration: none; }
#qa a[aria-current="true"] { background: #fff; font-weight: 700; }
#qa p { margin: 0; padding: 4px 8px 8px; }
`;

export function mountSwitcher(active: Mode, warning: string) {
  const style = document.createElement("style");
  const panel = document.createElement("details");
  const summary = document.createElement("summary");
  const nav = document.createElement("nav");
  const notice = document.createElement("p");
  style.textContent = STYLE;
  panel.id = "qa";
  panel.open = !!warning;
  summary.textContent = `QA: ${MODES[active]}`;
  for (const [mode, label] of Object.entries(MODES)) {
    const link = document.createElement("a");
    const url = new URL(location.href);
    url.searchParams.set("data", mode);
    link.href = url.href;
    link.textContent = label;
    link.setAttribute("aria-current", String(mode === active));
    nav.append(link);
  }
  notice.textContent = `Offline and install are excluded: service worker registration is blocked. Reload reseeds fixtures. ${warning}`;
  panel.append(summary, nav, notice);
  document.head.append(style);
  document.body.append(panel);
}
