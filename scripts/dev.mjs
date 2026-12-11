import { watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "./build.mjs";
import { serve } from "./serve.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rebuild = () => build({ offline: false }).catch((error) => console.error(error.message));
let timer;
let queued = Promise.resolve();

await rebuild();
serve();
for (const folder of ["src", "public"]) watch(join(root, folder), { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => { queued = queued.then(rebuild); }, 150);
});
