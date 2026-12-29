/** Safari doesn't say what holds its page up, so with --calls every call into the browser that takes long is noted, and every listener. */
(() => {
  const LONG_MS = 25, calls = [], now = () => performance.timeOrigin + performance.now();
  window.__calls = calls;
  const timed = (name, run) => function (...given) {
    const from = now();
    try {
      return run.apply(this, given);
    } finally {
      const ms = now() - from;
      if (ms > LONG_MS) calls.push([from, Math.round(ms), name, new Error().stack?.split("\n").slice(1, 6).map((line) => line.replace(/@.*app\.js/, "@app")).join(" < ")]);
    }
  };
  const targets = { IDBObjectStore: ["put", "get", "getAll", "openCursor", "delete"], IDBDatabase: ["transaction"], URL: [], CanvasRenderingContext2D: ["drawImage", "getImageData", "putImageData", "fillRect", "fill", "stroke"], HTMLCanvasElement: ["toDataURL", "toBlob", "getContext"], Worker: ["postMessage"], HTMLDialogElement: ["showModal", "close"], Element: ["getBoundingClientRect", "scrollIntoView", "replaceChildren", "append"], HTMLElement: ["focus", "showPopover"], Storage: ["setItem", "getItem"], Blob: ["slice", "arrayBuffer"], BroadcastChannel: ["postMessage"], History: ["pushState", "back"] };
  for (const [type, names] of Object.entries(targets)) for (const name of names) { const proto = window[type]?.prototype; if (proto?.[name]) proto[name] = timed(`${type}.${name}`, proto[name]); }
  for (const name of ["createObjectURL", "revokeObjectURL"]) URL[name] = timed(`URL.${name}`, URL[name]);
  window.createImageBitmap = timed("createImageBitmap", window.createImageBitmap);
  const add = EventTarget.prototype.addEventListener, wrapped = new WeakMap();
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (typeof listener !== "function") return add.call(this, type, listener, options);
    if (!wrapped.has(listener)) wrapped.set(listener, timed(`on ${type}`, listener));
    return add.call(this, type, wrapped.get(listener), options);
  };
  const remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.removeEventListener = function (type, listener, options) { return remove.call(this, type, wrapped.get(listener) ?? listener, options); };
  for (const name of ["setTimeout", "setInterval", "requestAnimationFrame"]) { const original = window[name]; window[name] = (task, ...given) => original.call(window, typeof task === "function" ? timed(name, task) : task, ...given); }
})();
