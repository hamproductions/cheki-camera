const icon = (name: string) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const tool = (action: string, name: string, label: string) => `<button type="button" class="tool" data-action="${action}">${icon(name)}<span>${label}</span></button>`;
const choice = (group: string, value: string, label: string) => `<button type="button" data-${group}="${value}">${label}</button>`;
const segment = (label: string, buttons: string, variant = "") => `<div class="field"><span class="field-label">${label}</span><div class="segmented ${variant}" role="group" aria-label="${label}">${buttons}</div></div>`;
const slider = (name: string, label: string, range: string) => `<label class="slider-row" data-row="${name}"><span>${label}</span><input type="range" data-input="${name}" ${range}></label>`;

const TEMPLATE = `
<header class="appbar">
  <div class="appbar-start"><button type="button" class="btn btn-text" data-action="cancel">Cancel</button></div>
  <h2 class="appbar-title">Censor</h2>
  <div class="appbar-end">
    <button type="button" class="btn btn-icon btn-toggle" data-compare aria-label="Show before photo" aria-pressed="false">${icon("compare")}</button>
    <button type="button" class="btn btn-primary" data-action="save">Done</button>
  </div>
</header>
<div class="stage">
  <div class="zoom"><div><div class="fitbox"><canvas tabindex="0" aria-label="Hidden areas. Tap or press Enter to add a circle, drag or use arrow keys to move it, press Delete to remove it. Drag the corner handle to resize and rotate, or press [ or ] to rotate and comma or period to resize."></canvas></div></div></div>
</div>
<div class="panel">
  <div class="status status-reserved"><p role="status"></p></div>
  <button type="button" class="btn btn-tonal btn-block" data-action="remove-protection" hidden>Save without censoring</button>
  <div class="toolbar">
    ${tool("find", "face", "Find faces")}
    ${tool("remove", "remove", "Remove")}
    ${tool("undo", "undo", "Undo")}
    ${tool("clear", "clear", "Clear")}
  </div>
  ${segment("Tool", choice("tool", "circle", "Circle") + choice("tool", "brush", "Brush") + choice("tool", "erase", "Erase"))}
  ${slider("radius", "Size", 'min="1" max="100" step="0.5"')}
  ${segment("Effect", choice("style", "blur", "Blur") + choice("style", "pixelate", "Pixelate") + choice("style", "mosaic", "Mosaic") + choice("style", "emoji", "Emoji"), "segmented-secondary")}
  ${slider("strength", "Strength", 'min="0" max="100" step="1"')}
  <div class="field" data-row="emoji" hidden>
    <span class="field-label">Emoji</span>
    <div class="emoji-picker">
      <input type="text" class="emoji-input" data-input="emoji" aria-label="Type any emoji" placeholder="Other" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">
      <div class="emoji-list" role="group" aria-label="Emoji"></div>
    </div>
  </div>
</div>
`;

export function createView(host: HTMLElement) {
  const root = document.createElement("div");
  root.className = "editor";
  root.innerHTML = TEMPLATE;
  host.replaceChildren(root);
  const find = <T extends Element>(selector: string) => root.querySelector(selector) as T;
  return {
    root,
    canvas: find<HTMLCanvasElement>("canvas"),
    status: find<HTMLElement>('[role="status"]'),
    radius: find<HTMLInputElement>('[data-input="radius"]'),
    strength: find<HTMLInputElement>('[data-input="strength"]'),
    strengthRow: find<HTMLElement>('[data-row="strength"]'),
    emojiRow: find<HTMLElement>('[data-row="emoji"]'),
    emojiInput: find<HTMLInputElement>('[data-input="emoji"]'),
    emojiList: find<HTMLElement>(".emoji-list"),
    button: (action: string) => find<HTMLButtonElement>(`[data-action="${action}"]`),
    choices: (group: "tool" | "style") => Array.from(root.querySelectorAll<HTMLButtonElement>(`[data-${group}]`))
  };
}
