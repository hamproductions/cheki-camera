/**
 * At a venue the next shot comes before everything: ten shots, one every second, on a slowed phone-sized page.
 *
 *   PLAYWRIGHT=<folder of playwright-core> node tools/taps/shots.mjs <url> [--shots 10] [--slow 4] [--every 1000]
 *
 * Fails when a tap on the shutter shows nothing within 100 ms, the page can't answer for more than 200 ms, or a shot is
 * missing. Chrome only, since only Chrome can be given a made-up camera.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pictures } from "./pictures.mjs";

const here = dirname(fileURLToPath(import.meta.url)), [url, ...rest] = process.argv.slice(2);
const option = (name, fallback) => { const at = rest.indexOf(`--${name}`); return at < 0 ? fallback : Number(rest[at + 1]); };
const shots = option("shots", 10), slow = option("slow", 4), every = option("every", 1000), ANSWER_MS = 100, BLOCK_MS = 200;
const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright-core");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The made-up camera shows one of the drawn photos. */
const folder = join(tmpdir(), "cheki-taps-photos"), film = join(folder, "camera.mjpeg");
mkdirSync(folder, { recursive: true });
const painter = await chromium.launch({ args: ["--no-sandbox"] });
const [photo] = await pictures(painter, folder, 1), page0 = await painter.newPage();
const still = Buffer.from(await page0.evaluate(async (data) => {
  const bitmap = await createImageBitmap(await (await fetch(data)).blob()), canvas = new OffscreenCanvas(1080, 1920);
  canvas.getContext("2d").drawImage(bitmap, -180, 0, 1440, 1920);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 })).arrayBuffer());
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}, `data:image/jpeg;base64,${readFileSync(photo).toString("base64")}`), "base64");
await painter.close();
writeFileSync(film, Buffer.concat(Array.from({ length: 60 }, () => still)));

const browser = await chromium.launch({ args: ["--no-sandbox", "--mute-audio", "--use-mock-keychain", "--password-store=basic", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${film}`] });
const context = await browser.newContext({ ...devices["Pixel 7"], locale: "en-US", permissions: ["camera"] }), page = await context.newPage(), errors = [];
page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
await page.addInitScript(readFileSync(join(here, "recorder.js"), "utf8"));
await page.goto(url);
/** It starts by itself unless it was turned off before. */
await page.locator("#camera-start").tap({ timeout: 1500 }).catch(() => {});
await page.waitForFunction(() => document.querySelector("#video").videoWidth && !document.querySelector("#shutter").disabled, null, { timeout: 60_000 });
await sleep(4000);
const box = await page.locator("#shutter").boundingBox(), shutter = [box.x + box.width / 2, box.y + box.height / 2];
const brake = slow > 1 ? spawn(process.execPath, [join(here, "slow.mjs"), String(slow)], { stdio: "inherit" }) : null;
await sleep(1500);
await page.evaluate(() => { const { blocks, seen, frames } = window.__taps; blocks.length = frames.length = 0; seen.splice(0, seen.length - 1); });
const profiler = rest.includes("--profile") ? await context.newCDPSession(page) : null;
await profiler?.send("Profiler.enable").then(() => profiler.send("Profiler.start"));
const taps = [];
for (let i = 0; i < shots; i++) {
  const at = Date.now();
  await page.touchscreen.tap(...shutter);
  taps.push(at);
  await sleep(Math.max(0, every - (Date.now() - at)));
}
const last = Date.now();
await page.waitForFunction((n) => document.querySelectorAll("#photos-grid .photo img[src]").length >= n && !document.querySelector("#review.capturing"), shots, { timeout: 120_000 }).catch(() => {});
const kept = Date.now() - last;
if (profiler) writeFileSync(join(folder, "shots.cpuprofile"), JSON.stringify((await profiler.send("Profiler.stop")).profile));
const { seen, blocks, frames } = await page.evaluate(() => window.__taps);
const sizes = await page.evaluate(async () => { const open = await new Promise((done) => { const request = indexedDB.open("cheki-camera", 1); request.onsuccess = () => done(request.result); }); const all = await new Promise((done) => { const request = open.transaction("photos").objectStore("photos").getAll(); request.onsuccess = () => done(request.result); }); open.close(); return Promise.all(all.map(async ({ original }) => { const bitmap = await createImageBitmap(original); return `${bitmap.width}×${bitmap.height}`; })); });
brake?.kill("SIGTERM");
await browser.close();

const answers = taps.map((at) => { const before = seen.filter(([time]) => time <= at).at(-1)?.[1] ?? seen[0][1], after = seen.find(([time, state]) => time > at && (state.badge !== before.badge || state.shutter !== before.shutter)); return after ? Math.round(after[0] - at) : null; });
const longest = Math.round(Math.max(0, ...blocks.map(([, ms]) => ms))), late = answers.filter((ms) => ms === null || ms > ANSWER_MS).length;
console.log(`${shots} shots, one every ${every} ms, ${slow} times slower: shown after ${answers.map((ms) => ms ?? "never").join(", ")} ms`);
console.log(`stored ${sizes.length} of ${shots} (${[...new Set(sizes)].join(", ")}), the last one ${(kept / 1000).toFixed(1)} s after the last tap; longest block ${longest} ms, ${blocks.filter(([, ms]) => ms > BLOCK_MS).length} over ${BLOCK_MS} ms`);
for (const [, ms, layout, scripts] of frames.sort((a, b) => b[1] - a[1]).slice(0, 6)) if (ms > ANSWER_MS) console.log(`  a frame of ${ms} ms, ${layout} of it layout: ${scripts.join("; ") || "no script"}`);
if (errors.length) console.log("errors", errors);
process.exit(late || longest > BLOCK_MS || sizes.length < shots || errors.length ? 1 : 0);
