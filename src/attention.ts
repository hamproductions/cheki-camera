/** What the person looks at and when they last touched the screen. All work orders itself by it. */
let viewed = "";
let touched = -Infinity;
const listeners = new Set<() => void>();

for (const type of ["pointerdown", "pointermove", "keydown", "wheel"]) addEventListener(type, () => { touched = performance.now(); }, { capture: true, passive: true });

export const attention = {
  subscribe: (listener: () => void) => { listeners.add(listener); },
  /** The photo that is open, also while one of its editors is. */
  viewed: () => viewed,
  view: (id: string) => {
    if (viewed === id) return;
    viewed = id;
    listeners.forEach((listener) => listener());
  },
  resting: (ms: number) => performance.now() - touched >= ms
};
