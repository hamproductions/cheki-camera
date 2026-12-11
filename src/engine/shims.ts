declare function importScripts(...urls: string[]): void;

type ScriptShim = { src: string; onload?: () => void; onerror?: () => void };

const scope = self as unknown as Record<string, unknown>;

scope.window = self;
scope.HTMLImageElement = class {};
scope.HTMLCanvasElement = OffscreenCanvas;
scope.document = {
  createElement: (tag: string) => tag === "canvas" ? new OffscreenCanvas(1, 1) : { src: "" },
  head: {
    appendChild: (script: ScriptShim) => {
      try {
        importScripts(script.src);
      } catch (error) {
        console.error(error);
        script.onerror?.();
        return;
      }
      script.onload?.();
    }
  }
};
